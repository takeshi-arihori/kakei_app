import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

import {
  invitationRecipientIndexDigestInput,
  type GroupInvitationRecipientIndexKeyPort,
  type GroupOperationLocatorKeyPort,
  type GroupPolicyDigestPort,
} from '../../application/group-access-policy.js';
import {
  CommandFingerprint,
  type FindOperationResult,
  type LoadedGroup,
} from '../../application/group-repository.js';
import type {
  RecipientInvitationAcceptanceDecision,
  RecipientInvitationAcceptanceOutcome,
  RecipientInvitationAcceptancePort,
} from '../../application/recipient-invitation-acceptance-port.js';
import {
  contextIndexPredicate,
  type ContextIndexPredicate,
} from './context-index-candidate-read.js';
import { PostgresGroupCommitKernel } from './group-commit-kernel.js';
import {
  GroupReadUnavailable,
  PostgresGroupReadRepository,
} from './group-read-repository.js';
import type { PostgresGroupStateWriter } from './group-state-writer.js';

type AcceptInput = Parameters<
  RecipientInvitationAcceptancePort['acceptAsRecipient']
>[0];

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
    readonly outcome: RecipientInvitationAcceptanceOutcome,
    readonly locatorRace = false,
  ) {
    super('Recipient invitation acceptance aborted');
    this.name = 'RecipientInvitationAcceptanceAbort';
  }
}

const storedVersion = (value: string): number => {
  if (!/^[1-9][0-9]*$/.test(value)) throw new GroupReadUnavailable();
  const version = Number(value);
  if (!Number.isSafeInteger(version)) throw new GroupReadUnavailable();
  return version;
};

/**
 * 公開経路の受諾を宛先索引で事前認可し、1 Transactionで保存するAdapter（#353、ADR
 * `recipient-invitation-public-contract` §5 受諾の事前認可）。
 *
 * 鍵Providerの待機中に業務接続を占有しないよう、宛先索引の全候補digest（現行＋Retired）を
 * 接続の取得前に作る。その後、業務Poolの1 Transactionで次の順に処理する。
 *
 * 1. operation locatorの鍵世代を`FOR SHARE`で固定し、同じoperationの保存成功を照合する
 *    （成功再送は宛先索引の行が消えた後も返す）
 * 2. 宛先索引で(Group, 自分)を照会する。missならGroupをLockも復号もせず`NotRecipient`
 * 3. Groupを`FOR UPDATE`で固定し、宛先索引を再照会する。missなら保存成功を再照合し
 *    （並行した同じoperationの成功へ収束させる）、無ければ復号せず`NotRecipient`
 * 4. Groupを復号し、固定した版・Policy版との一致を確かめて`decide`へ渡す
 * 5. `decide`の受諾計画が事前認可した宛先・operation・Groupと一致することを確かめ、
 *    既存の共通kernelで状態・履歴・索引・operation・locatorを保存してCOMMITする
 *
 * COMMIT送信後の障害は結果不明として接続を破棄し、`Unavailable`を返す（Applicationが
 * `findOperation`で照合する）。rollbackに失敗した接続もPoolへ戻さない。Lock timeout等の
 * Transaction設定はPoolを作るCompositionが持つ。
 */
export class PostgresRecipientInvitationAcceptance implements RecipientInvitationAcceptancePort {
  private readonly kernel: PostgresGroupCommitKernel;

  /**
   * @param options 業務Poolと、既存の共通kernelの依存、宛先索引の鍵。認証Poolを渡さない。
   */
  constructor(
    private readonly options: Readonly<{
      /** 業務Pool。受諾のTransactionと、結果不明の照合の読取をこのAdapterが所有する。 */
      pool: Pick<Pool, 'connect' | 'query'>;
      /** 既存のCAS・現在行・履歴・索引のWriter。宛先索引もここで置き換える。 */
      stateWriter: Pick<PostgresGroupStateWriter, 'persist'>;
      /** 既存GM Envelopeの保護と復号。 */
      codec: Pick<ProtectedRecordCodec, 'seal' | 'open'>;
      /** 保存形式を変更しないcanonical AAD。 */
      encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
      /** Actor内・全Command共通のoperation locatorの鍵。 */
      locatorKeys: GroupOperationLocatorKeyPort;
      /** 用途別の索引とfingerprintのdigest。 */
      accessIndexDigests: GroupPolicyDigestPort;
      /** 事前認可は現行＋Retiredの全候補で照会する。書込用の`currentDigest`は使わない。 */
      recipientIndexKeys: Pick<
        GroupInvitationRecipientIndexKeyPort,
        'candidateDigests'
      >;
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
   * @param input 宛先本人、operation、fingerprint、Group、Lock後に同期で呼ぶ判断。
   * @returns 保存・成功再送・非宛先・拒否・Mismatch・障害。障害は元例外を含めない。
   */
  async acceptAsRecipient(
    input: AcceptInput,
  ): Promise<RecipientInvitationAcceptanceOutcome> {
    let predicate: ContextIndexPredicate;
    try {
      // 鍵Providerの待機中に業務接続を占有しない。
      predicate = contextIndexPredicate(
        await this.options.recipientIndexKeys.candidateDigests(
          invitationRecipientIndexDigestInput(input.actorSubject),
        ),
      );
    } catch {
      return this.unavailable();
    }

    let client: PoolClient | undefined;
    let transactionOpen = false;
    let discardConnection = false;
    try {
      client = await this.options.pool.connect();
      await client.query('BEGIN');
      transactionOpen = true;
      const committed = await this.acceptWithin(client, input, predicate);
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
        return error.outcome;
      }
      return this.unavailable();
    } finally {
      client?.release(discardConnection);
    }
  }

  /**
   * @param actorSubject 共通namespaceのActor。
   * @param operationId 全Command・全Group共通のID。
   * @returns 内部Commandの保存成功、不在、または別actionのMismatch。
   * @throws GroupReadUnavailable 保存・復号の障害。
   */
  async findOperation(
    actorSubject: Parameters<
      RecipientInvitationAcceptancePort['findOperation']
    >[0],
    operationId: Parameters<
      RecipientInvitationAcceptancePort['findOperation']
    >[1],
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
  private async acceptWithin(
    client: PoolClient,
    input: AcceptInput,
    predicate: ContextIndexPredicate,
  ): Promise<RecipientInvitationAcceptanceOutcome> {
    const locatorVersion = await this.kernel.prepare(client);
    const reader = this.kernel.reader(client);
    const replay =
      async (): Promise<RecipientInvitationAcceptanceOutcome | null> => {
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
    const indexed = async (): Promise<boolean> =>
      (
        await client.query(
          `SELECT 1
             FROM group_invitation_recipient_index i
            WHERE i.group_id = $1 AND ${predicate.sql}`,
          [input.groupId.value, ...predicate.values],
        )
      ).rows.length > 0;

    // 1. 成功再送の照合を先に行う。受諾後は自分の索引行が消えている。
    const replayed = await replay();
    if (replayed !== null) throw new Abort(replayed);

    // 2. 非宛先にはGroupをLockも復号もしない（ADR §5）。
    if (!(await indexed())) throw new Abort({ kind: 'NotRecipient' });

    // 3. Lock後に再照会し、待つ間に取消・受諾・Close・削除等で索引行が消えた者に復号能力を与えない。
    const locked = await client.query<LockedGroupRow>(
      `SELECT aggregate_version, access_policy_version
         FROM group_aggregate_record
        WHERE group_id = $1
        FOR UPDATE`,
      [input.groupId.value],
    );
    const fixed = locked.rows[0];
    if (locked.rows.length > 1) throw new GroupReadUnavailable();
    if (fixed === undefined || !(await indexed())) {
      // 並行した同じoperationの保存成功には、その結果へ収束させる。
      throw new Abort((await replay()) ?? { kind: 'NotRecipient' });
    }

    // 4. 宛先索引でhitした者にだけGroupを復号し、固定版と一致させてから判断へ渡す。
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

    // 5. 事前認可した宛先・operation・Groupの受諾計画だけを既存の共通kernelで保存する。
    //    計画の期待版はLock中のGroupに対するCASが、結果のGroupは保存するGroupとの一致を
    //    State Writerが強制する。
    const { request } = decision;
    if (
      !request.group.id.equals(input.groupId) ||
      !request.operation.actorSubject.equals(input.actorSubject) ||
      !request.operation.operationId.equals(input.operationId) ||
      !request.operation.fingerprint.equals(input.fingerprint) ||
      request.result.kind !== 'InvitationAccepted'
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

  /** Portの契約どおり、判断の例外は保存せず`Unavailable`にする。 */
  private decide(
    input: AcceptInput,
    loaded: LoadedGroup,
  ): RecipientInvitationAcceptanceDecision {
    try {
      return input.decide(
        Object.freeze({ group: loaded.group, version: loaded.version }),
      );
    } catch {
      throw new Abort({ kind: 'Unavailable' });
    }
  }

  /**
   * locatorの競合で保存しなかった受諾を、勝者の保存成功へ収束させる。新規処理は再実行しない。
   * @returns 同じ内容の成功なら`Replayed`、別内容・別actionなら`OperationMismatch`、
   *   見つからない・読めないなら`Unavailable`。
   */
  private async resolveLocatorRace(
    input: AcceptInput,
  ): Promise<RecipientInvitationAcceptanceOutcome> {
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

  private unavailable(): RecipientInvitationAcceptanceOutcome {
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
