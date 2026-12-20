import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool } from 'pg';

import type {
  GroupOperationLocatorKeyPort,
  GroupPolicyDigestPort,
} from '../../application/group-access-policy.js';
import type { FindOperationResult } from '../../application/group-repository.js';
import type {
  OwnerInvitationCancellationOutcome,
  OwnerInvitationCancellationPort,
  OwnerInvitationCancellationRejection,
} from '../../application/owner-invitation-cancellation-port.js';
import {
  isGroupActorAccessIndexed,
  prepareGroupActorAccessIndexLookup,
} from './group-actor-access-index.js';
import type { PostgresGroupStateWriter } from './group-state-writer.js';
import {
  PostgresPreauthorizedGroupCommand,
  type PreauthorizationIndexCheck,
} from './preauthorized-group-command.js';

type CancelInput = Parameters<
  OwnerInvitationCancellationPort['cancelAsOwner']
>[0];

/**
 * 公開経路のOwnerによる招待取消を`group_actor_access_index`で事前認可し、1 Transactionで保存する
 * Adapter（#359、ADR `group-overview-and-owner-invitation-cancel-contract` §4・契約OC）。
 *
 * Group単位の用途鍵による自分の現行版digestを接続の取得前に求め、access索引の照会を用意する
 * （照会値の準備と照会は概要（#358）と共通の[`group-actor-access-index.ts`](group-actor-access-index.ts)）。
 * Transactionの所有、成功再送の照合、`FOR UPDATE`とLock後の成功再送・索引の再照合、復号と
 * 固定版の確認、判断、共通kernelでの保存（宛先索引の置き換えを含む）、COMMIT不明・rollback
 * 失敗・locator競合の扱いは、受諾（#353）と共通の
 * [`PostgresPreauthorizedGroupCommand`](preauthorized-group-command.ts)が行う。
 * access索引のhitは認可の根拠にしない。期待版とDomainの判断（現在Owner等）は`decide`が行う。
 * 取消の成功後も自分の索引行は残るので、並行した同じoperationの取消はLock後の再送照合で
 * 先行した保存へ収束する。
 */
export class PostgresOwnerInvitationCancellation implements OwnerInvitationCancellationPort {
  private readonly command: PostgresPreauthorizedGroupCommand;

  /**
   * @param options 業務Poolと、既存の共通kernelの依存。認証Poolを渡さない。
   */
  constructor(
    private readonly options: Readonly<{
      /** 業務Pool。取消のTransactionと、結果不明の照合の読取をこのAdapterが所有する。 */
      pool: Pick<Pool, 'connect' | 'query'>;
      /** 既存のCAS・現在行・履歴・索引のWriter。宛先索引もここで置き換える。 */
      stateWriter: Pick<PostgresGroupStateWriter, 'persist'>;
      /** 既存GM Envelopeの保護と復号。 */
      codec: Pick<ProtectedRecordCodec, 'seal' | 'open'>;
      /** 保存形式を変更しないcanonical AAD。 */
      encodeAad: (header: ProtectedRecordHeader) => Uint8Array;
      /** Actor内・全Command共通のoperation locatorの鍵。 */
      locatorKeys: GroupOperationLocatorKeyPort;
      /** 用途別の索引とfingerprintのdigest。access索引の事前認可も書込と同じ鍵で照会する。 */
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
      pool,
      stateWriter,
      codec,
      encodeAad,
      locatorKeys,
      accessIndexDigests,
      onUnavailable,
      nextRecordId,
      now,
    } = options;
    this.command = new PostgresPreauthorizedGroupCommand({
      pool,
      stateWriter,
      codec,
      encodeAad,
      locatorKeys,
      accessIndexDigests,
      onUnavailable,
      nextRecordId,
      now,
    });
  }

  /**
   * @param input 操作者、operation、fingerprint、Group、Lock後に同期で呼ぶ判断。
   * @returns 保存・成功再送・索引にない・拒否・Mismatch・障害。障害は元例外を含めない。
   */
  async cancelAsOwner(
    input: CancelInput,
  ): Promise<OwnerInvitationCancellationOutcome> {
    return this.command.run<OwnerInvitationCancellationRejection>({
      actorSubject: input.actorSubject,
      operationId: input.operationId,
      fingerprint: input.fingerprint,
      groupId: input.groupId,
      resultKind: 'InvitationCancelled',
      prepareIndexCheck: () => this.accessIndexCheck(input),
      decide: (locked) => {
        const decision = input.decide(locked);
        return decision.kind === 'Cancel'
          ? { kind: 'Commit', request: decision.request }
          : decision;
      },
    });
  }

  /**
   * @param actorSubject 共通namespaceのActor。
   * @param operationId 全Command・全Group共通のID。
   * @returns 内部Commandの保存成功、不在、または別actionのMismatch。
   * @throws GroupReadUnavailable 保存・復号の障害。
   */
  async findOperation(
    actorSubject: Parameters<
      OwnerInvitationCancellationPort['findOperation']
    >[0],
    operationId: Parameters<
      OwnerInvitationCancellationPort['findOperation']
    >[1],
  ): Promise<FindOperationResult> {
    return this.command.findOperation(actorSubject, operationId);
  }

  /**
   * 接続の前に、Group単位の用途鍵による自分の現行版digestで(Group, 自分)のaccess索引の照会を作る。
   * @throws Error 鍵Portの失敗、不正なdigest・鍵版。
   */
  private async accessIndexCheck(
    input: CancelInput,
  ): Promise<PreauthorizationIndexCheck> {
    const lookup = await prepareGroupActorAccessIndexLookup(
      this.options.accessIndexDigests,
      input.groupId,
      input.actorSubject,
    );
    return (query) => isGroupActorAccessIndexed(query, lookup);
  }
}
