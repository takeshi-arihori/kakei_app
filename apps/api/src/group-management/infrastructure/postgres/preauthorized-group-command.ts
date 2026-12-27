import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import type {
  GroupOperationLocatorKeyPort,
  GroupPolicyDigestPort,
} from '../../application/group-access-policy.js';
import {
  CommandFingerprint,
  type CommitGroupRequest,
  type FindOperationResult,
  type GroupCommandResult,
  type LoadedGroup,
  type OperationId,
} from '../../application/group-repository.js';
import type { ActorSubject, GroupId } from '../../domain/group.js';
import { borrowConnection, returnConnection } from './borrowed-connection.js';
import { PostgresGroupCommitKernel } from './group-commit-kernel.js';
import {
  GroupReadUnavailable,
  PostgresGroupReadRepository,
} from './group-read-repository.js';
import type { PostgresGroupStateWriter } from './group-state-writer.js';
import type { GroupSqlQuery } from './group-storage-contracts.js';

/**
 * 呼出し側のTransactionで、操作者の索引行があるかを確かめる照会。Lockの前と後で同じものを
 * 2回呼ぶ。索引のhitは認可の根拠ではなく、Groupを復号してよい候補であることだけを示す。
 * @throws Error 照会の障害。全体を`Unavailable`にしてrollbackする。
 */
export type PreauthorizationIndexCheck = (
  query: GroupSqlQuery,
) => Promise<boolean>;

/** Lock後に固定版のGroupを見て、呼出し側が決める保存の可否。 */
export type PreauthorizedGroupCommandDecision<Rejection extends string> =
  | Readonly<{
      /** 保存する。 */
      kind: 'Commit';
      /**
       * 保存計画。Groupは固定したGroupと同じID、operationは渡したActor・operationId・
       * fingerprintと一致し、結果は`resultKind`でなければならない。一致しなければ保存せず
       * `Unavailable`にする。期待版はLock中のGroupに対するCASが、結果のGroupは保存する
       * Groupとの一致をState Writerが強制する。
       */
      request: CommitGroupRequest;
    }>
  | Readonly<{
      /** 保存せず、業務状態を変えない。 */
      kind: 'Reject';
      /** 拒否の理由。解釈せず`Rejected`で返す。 */
      rejection: Rejection;
    }>;

/** 事前認可付きCommandの結果。障害は一部だけ保存せず`Unavailable`にまとめる。 */
export type PreauthorizedGroupCommandOutcome<Rejection extends string> =
  | Readonly<{
      /** このTransactionで保存し、commitできた。 */
      kind: 'Committed';
      /** 保存した版を含む結果。 */
      result: GroupCommandResult;
    }>
  | Readonly<{
      /**
       * 同じActor・operationIdの保存成功があり、fingerprintが一致した。索引もGroupも照合せずに
       * 返す（現在の権限を問わない。#36）。
       */
      kind: 'Replayed';
      /** 元の保存結果。 */
      result: GroupCommandResult;
    }>
  | Readonly<{
      /**
       * 操作者の索引行が、Lock前またはLock後の再照合でなかった（Lock待ちの間にGroup行が
       * 消えた場合を含む）。Groupを復号していない。
       */
      kind: 'NotIndexed';
    }>
  | Readonly<{
      /** 呼出し側の判断で保存しなかった。業務状態は変わらない。 */
      kind: 'Rejected';
      /** 呼出し側が返した拒否の理由。 */
      rejection: Rejection;
    }>
  | Readonly<{
      /** 同じoperationIdを別の内容・別Commandで使用済み。業務状態は変わらない。 */
      kind: 'OperationMismatch';
    }>
  | Readonly<{
      /**
       * 鍵・接続・SQL・Lock・復号・版の不一致・保存の障害、または保存計画の契約違反。
       * COMMIT送信後の障害では保存されたかが不明なので、呼出し側は同じoperationで照合する。
       */
      kind: 'Unavailable';
    }>;

/** 事前認可付きCommandの1回分の入力。 */
export type PreauthorizedGroupCommandInput<Rejection extends string> =
  Readonly<{
    /** 認証で確立した操作者。Clientの申告から作らない。 */
    actorSubject: ActorSubject;
    /** Actor内・全Command共通namespaceのoperationId。 */
    operationId: OperationId;
    /** 再送照合に使う、内部Commandと同じfingerprint。 */
    fingerprint: CommandFingerprint;
    /** 対象のGroup。 */
    groupId: GroupId;
    /** 保存計画の結果として受け付ける種類。 */
    resultKind: GroupCommandResult['kind'];
    /**
     * 業務接続を取る前に1回だけ呼び、鍵Portでdigestを求めて索引の照会を用意する。鍵Providerの
     * 待機中に業務接続を占有しないため。失敗は接続を取らずに`Unavailable`にする。
     */
    prepareIndexCheck: () => Promise<PreauthorizationIndexCheck>;
    /**
     * Lock後の索引の再照合と復号の後に1回だけ呼ぶ同期の判断。Lockを持ったまま呼ぶので
     * I/Oをしない。例外を投げた場合は保存せず`Unavailable`にする。
     */
    decide: (
      locked: LoadedGroup,
    ) => PreauthorizedGroupCommandDecision<Rejection>;
  }>;

type LockedGroupRow = QueryResultRow & {
  aggregate_version: string;
  access_policy_version: string;
};

/** Transactionの途中で処理をやめ、全体をrollbackして返す結果。外へは投げない。 */
class Abort extends Error {
  /**
   * @param outcome rollback後に返す結果。
   * @param locatorRace 同じoperationの並行保存にlocatorで先を越された。rollback後に勝者を照合する。
   */
  constructor(
    readonly outcome: PreauthorizedGroupCommandOutcome<string>,
    readonly locatorRace = false,
  ) {
    super('Preauthorized Group command aborted');
    this.name = 'PreauthorizedGroupCommandAbort';
  }
}

const storedVersion = (value: string): number => {
  if (!/^[1-9][0-9]*$/.test(value)) throw new GroupReadUnavailable();
  const version = Number(value);
  if (!Number.isSafeInteger(version)) throw new GroupReadUnavailable();
  return version;
};

/**
 * 公開経路のGroup Commandを、操作者の索引で事前認可してから1 Transactionで保存する共通部品
 * （#353の受諾から#359で切り出した。ADR `recipient-invitation-public-contract` §5、ADR
 * `group-overview-and-owner-invitation-cancel-contract` §4）。どの索引で事前認可するかだけを
 * 呼出し側のAdapterが決める。業務Poolの1 Transactionで次の順に処理する。
 *
 * 1. operation locatorの鍵世代を`FOR SHARE`で固定し、同じoperationの保存成功を照合する
 *    （成功再送は索引の行が消えた後も、現在の権限を問わず返す）
 * 2. 索引を照会する。missならGroupをLockも復号もせず`NotIndexed`
 * 3. Groupを`FOR UPDATE`で固定し、同じTransactionで保存成功を再照合してから索引を再照会する。
 *    並行した同じoperationの成功へ収束させ（成功後も索引行が残る操作でも、`CONFLICT`にしない）、
 *    Lock待ちの間にGroup行や索引行が消えていれば復号せず`NotIndexed`
 * 4. Groupを復号し、固定した版・Policy版との一致を確かめて`decide`へ渡す
 * 5. `decide`の保存計画が事前認可した操作者・operation・Groupと一致することを確かめ、
 *    既存の共通kernelで状態・履歴・索引・operation・locatorを保存してCOMMITする
 *
 * COMMIT送信後の障害は結果不明として接続を破棄し、`Unavailable`を返す（Applicationが
 * `findOperation`で照合する）。rollbackに失敗した接続もPoolへ戻さない。Lock timeout等の
 * Transaction設定はPoolを作るCompositionが持つ。
 */
export class PostgresPreauthorizedGroupCommand {
  private readonly kernel: PostgresGroupCommitKernel;

  /**
   * @param options 業務Poolと、既存の共通kernelの依存。認証Poolを渡さない。
   */
  constructor(
    private readonly options: Readonly<{
      /** 業務Pool。Commandのtransactionと、結果不明の照合の読取をこの部品が所有する。 */
      pool: Pick<Pool, 'connect' | 'query'>;
      /** 既存のCAS・現在行・履歴・索引のWriter。access索引と宛先索引もここで置き換える。 */
      stateWriter: Pick<PostgresGroupStateWriter, 'persist'>;
      /** 既存GM Envelopeの保護と復号。 */
      codec: Pick<ProtectedRecordCodec, 'seal' | 'open'>;
      /** 保存形式を変更しないcanonical AAD。 */
      encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
      /** Actor内・全Command共通のoperation locatorの鍵。 */
      locatorKeys: GroupOperationLocatorKeyPort;
      /** 用途別の索引とfingerprintのdigest。 */
      accessIndexDigests: GroupPolicyDigestPort;
      /** 入力・元例外を含まない障害通知。 */
      onUnavailable?: () => void;
      /** Server生成UUIDの注入。 */
      nextRecordId?: () => string;
      /** UTC保存時刻の注入。 */
      now?: () => Date;
    }>,
  ) {
    const {
      stateWriter,
      codec,
      encodeAad,
      locatorKeys,
      accessIndexDigests,
      nextRecordId,
      now,
    } = options;
    this.kernel = new PostgresGroupCommitKernel({
      stateWriter,
      codec,
      encodeAad,
      locatorKeys,
      accessIndexDigests,
      nextRecordId,
      now,
    });
  }

  /**
   * @param input 操作者、operation、fingerprint、Group、索引の照会、Lock後に同期で呼ぶ判断。
   * @returns 保存・成功再送・索引にない・拒否・Mismatch・障害。障害は元例外を含めない。
   */
  async run<Rejection extends string>(
    input: PreauthorizedGroupCommandInput<Rejection>,
  ): Promise<PreauthorizedGroupCommandOutcome<Rejection>> {
    let indexed: PreauthorizationIndexCheck;
    try {
      // 鍵Providerの待機中に業務接続を占有しない。
      indexed = await input.prepareIndexCheck();
    } catch {
      return this.unavailable();
    }

    let client: PoolClient | undefined;
    let transactionOpen = false;
    let discardConnection = false;
    try {
      client = await borrowConnection(this.options.pool);
      await client.query('BEGIN');
      transactionOpen = true;
      const committed = await this.runWithin(client, input, indexed);
      // COMMIT送信後の障害は結果不明。rollbackで確定失敗と扱わず接続を破棄する。
      discardConnection = true;
      await client.query('COMMIT');
      transactionOpen = false;
      discardConnection = false;
      return committed;
    } catch (error) {
      if (client !== undefined && transactionOpen && !discardConnection) {
        discardConnection = !(await this.rollback(client));
      }
      if (error instanceof Abort) {
        if (error.locatorRace) return this.resolveLocatorRace(input);
        if (error.outcome.kind === 'Unavailable') this.reportUnavailable();
        return error.outcome as PreauthorizedGroupCommandOutcome<Rejection>;
      }
      return this.unavailable();
    } finally {
      if (client !== undefined) returnConnection(client, discardConnection);
    }
  }

  /**
   * @param actorSubject 共通namespaceのActor。
   * @param operationId 全Command・全Group共通のID。
   * @returns 内部Commandの保存成功、不在、または別actionのMismatch。
   * @throws GroupReadUnavailable 保存・復号の障害。
   */
  async findOperation(
    actorSubject: ActorSubject,
    operationId: OperationId,
  ): Promise<FindOperationResult> {
    return new PostgresGroupReadRepository({
      database: this.options.pool,
      codec: this.options.codec,
      encodeAad: this.options.encodeAad,
      locatorKeys: this.options.locatorKeys,
      onUnavailable: () => {
        this.reportUnavailable();
      },
    }).findOperation(actorSubject, operationId);
  }

  /**
   * BEGIN済みの接続で事前認可・判断・保存を行う。COMMITできる結果を返し、それ以外は
   * `Abort`で全rollbackを求める。
   * @throws Abort rollbackして返す結果。
   * @throws Error SQL・鍵・復号の障害。
   */
  private async runWithin<Rejection extends string>(
    client: PoolClient,
    input: PreauthorizedGroupCommandInput<Rejection>,
    indexed: PreauthorizationIndexCheck,
  ): Promise<PreauthorizedGroupCommandOutcome<Rejection>> {
    const locatorVersion = await this.kernel.prepare(client);
    const reader = this.kernel.reader(client);
    const replay =
      async (): Promise<PreauthorizedGroupCommandOutcome<Rejection> | null> => {
        const saved = await reader.findStoredOperation(
          input.actorSubject,
          input.operationId,
        );
        if (saved === null) return null;
        return saved.fingerprint instanceof CommandFingerprint &&
          saved.fingerprint.equals(input.fingerprint)
          ? { kind: 'Replayed', result: saved.result }
          : { kind: 'OperationMismatch' };
      };

    // 1. 成功再送の照合を先に行う。成功の後に索引行が消えていても、権限を失っていても返す。
    const replayed = await replay();
    if (replayed !== null) throw new Abort(replayed);

    // 2. 索引にない者にはGroupをLockも復号もしない。
    if (!(await indexed(client))) throw new Abort({ kind: 'NotIndexed' });

    // 3. Lock後に、並行した同じoperationの成功へ収束させてから、索引を再照会する。待つ間に
    //    退出・取消・受諾・Close・削除等で索引行が消えた者に復号能力を与えない。
    const locked = await client.query<LockedGroupRow>(
      `SELECT aggregate_version, access_policy_version
         FROM group_aggregate_record
        WHERE group_id = $1
        FOR UPDATE`,
      [input.groupId.value],
    );
    const fixed = locked.rows[0];
    if (locked.rows.length > 1) throw new GroupReadUnavailable();
    const replayedAfterLock = await replay();
    if (replayedAfterLock !== null) throw new Abort(replayedAfterLock);
    if (fixed === undefined || !(await indexed(client))) {
      throw new Abort({ kind: 'NotIndexed' });
    }

    // 4. 索引でhitした者にだけGroupを復号し、固定版と一致させてから判断へ渡す。
    const loaded = await reader.load(input.groupId);
    if (
      loaded === null ||
      !loaded.group.id.equals(input.groupId) ||
      loaded.version !== storedVersion(fixed.aggregate_version) ||
      loaded.group.accessPolicyVersion !==
        storedVersion(fixed.access_policy_version)
    ) {
      throw new GroupReadUnavailable();
    }
    const decision = this.decide(input, loaded);
    if (decision.kind === 'Reject') {
      throw new Abort({ kind: 'Rejected', rejection: decision.rejection });
    }

    // 5. 事前認可した操作者・operation・Groupの計画だけを既存の共通kernelで保存する。
    //    計画の期待版はLock中のGroupに対するCASが、結果のGroupは保存するGroupとの一致を
    //    State Writerが強制する。
    const { request } = decision;
    if (
      !request.group.id.equals(input.groupId) ||
      !request.operation.actorSubject.equals(input.actorSubject) ||
      !request.operation.operationId.equals(input.operationId) ||
      !request.operation.fingerprint.equals(input.fingerprint) ||
      request.result.kind !== input.resultKind
    ) {
      throw new Abort({ kind: 'Unavailable' });
    }
    const staged = await this.kernel.stage(client, request, locatorVersion);
    switch (staged.kind) {
      case 'Staged':
        return { kind: 'Committed', result: staged.result };
      case 'Replayed':
      case 'OperationMismatch':
        throw new Abort(staged);
      case 'LocatorConflict':
        // 同じoperationを別Groupで並行保存した者に先を越された。rollback後に勝者を照合する。
        throw new Abort({ kind: 'Unavailable' }, true);
      default:
        // FOR UPDATE後のCAS競合・Close意図の重複は起こらない想定。保存せず障害にする。
        throw new Abort({ kind: 'Unavailable' });
    }
  }

  /** 判断の例外と、契約外の判断は保存せず`Unavailable`にする。 */
  private decide<Rejection extends string>(
    input: PreauthorizedGroupCommandInput<Rejection>,
    loaded: LoadedGroup,
  ): PreauthorizedGroupCommandDecision<Rejection> {
    let decision: PreauthorizedGroupCommandDecision<Rejection>;
    try {
      decision = input.decide(
        Object.freeze({ group: loaded.group, version: loaded.version }),
      );
    } catch {
      throw new Abort({ kind: 'Unavailable' });
    }
    if (decision.kind !== 'Commit' && decision.kind !== 'Reject') {
      throw new Abort({ kind: 'Unavailable' });
    }
    return decision;
  }

  /**
   * locatorの競合で保存しなかったCommandを、勝者の保存成功へ収束させる。新規処理は再実行しない。
   * @returns 同じ内容の成功なら`Replayed`、別内容・別actionなら`OperationMismatch`、
   *   見つからない・読めないなら`Unavailable`。
   */
  private async resolveLocatorRace<Rejection extends string>(
    input: PreauthorizedGroupCommandInput<Rejection>,
  ): Promise<PreauthorizedGroupCommandOutcome<Rejection>> {
    try {
      const found = await this.findOperation(
        input.actorSubject,
        input.operationId,
      );
      if (found.kind === 'OperationMismatch') {
        return { kind: 'OperationMismatch' };
      }
      if (found.kind === 'Found') {
        return found.operation.fingerprint.equals(input.fingerprint)
          ? { kind: 'Replayed', result: found.operation.result }
          : { kind: 'OperationMismatch' };
      }
    } catch {
      // 照合の障害はReaderが通知済みなので、通知を重ねずに汎用障害にする。
      return { kind: 'Unavailable' };
    }
    return this.unavailable();
  }

  private async rollback(client: PoolClient): Promise<boolean> {
    try {
      await client.query('ROLLBACK');
      return true;
    } catch {
      // 接続喪失でRollback不能でも、汎用の失敗結果を置き換えない。
      return false;
    }
  }

  private unavailable(): Readonly<{ kind: 'Unavailable' }> {
    this.reportUnavailable();
    return { kind: 'Unavailable' };
  }

  private reportUnavailable(): void {
    try {
      this.options.onUnavailable?.();
    } catch {
      // 通知の失敗で汎用の結果を置き換えない。
    }
  }
}
