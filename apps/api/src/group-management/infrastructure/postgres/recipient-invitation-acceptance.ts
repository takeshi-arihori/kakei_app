import type {
  ProtectedRecordCodec,
  ProtectedRecordHeader,
} from '../../../shared/infrastructure/protected-record/index.js';
import type { Pool } from 'pg';

import {
  invitationRecipientIndexDigestInput,
  type GroupInvitationRecipientIndexKeyPort,
  type GroupOperationLocatorKeyPort,
  type GroupPolicyDigestPort,
} from '../../application/group-access-policy.js';
import type { FindOperationResult } from '../../application/group-repository.js';
import type {
  RecipientInvitationAcceptanceOutcome,
  RecipientInvitationAcceptancePort,
  RecipientInvitationAcceptanceRejection,
} from '../../application/recipient-invitation-acceptance-port.js';
import { contextIndexPredicate } from './context-index-candidate-read.js';
import type { PostgresGroupStateWriter } from './group-state-writer.js';
import {
  PostgresPreauthorizedGroupCommand,
  type PreauthorizationIndexCheck,
} from './preauthorized-group-command.js';

type AcceptInput = Parameters<
  RecipientInvitationAcceptancePort['acceptAsRecipient']
>[0];

/**
 * 公開経路の受諾を宛先索引で事前認可し、1 Transactionで保存するAdapter（#353、ADR
 * `recipient-invitation-public-contract` §5 受諾の事前認可）。
 *
 * 宛先索引の全候補digest（現行＋Retired）を接続の取得前に作り、索引の照会文を用意する。
 * Transactionの所有、成功再送の照合、`FOR UPDATE`とLock後の再照合、復号と固定版の確認、
 * 判断、共通kernelでの保存、COMMIT不明・rollback失敗・locator競合の扱いは、取消（#359）と
 * 共通の[`PostgresPreauthorizedGroupCommand`](preauthorized-group-command.ts)が行う。
 * 宛先索引のhitは認可の根拠にしない。期待版とDomainの判断は`decide`が行う。受諾の後は
 * 自分の宛先索引行が消えるので、成功再送は索引を見ずに返す。
 */
export class PostgresRecipientInvitationAcceptance implements RecipientInvitationAcceptancePort {
  private readonly command: PostgresPreauthorizedGroupCommand;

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
   * @param input 宛先本人、operation、fingerprint、Group、Lock後に同期で呼ぶ判断。
   * @returns 保存・成功再送・非宛先・拒否・Mismatch・障害。障害は元例外を含めない。
   */
  async acceptAsRecipient(
    input: AcceptInput,
  ): Promise<RecipientInvitationAcceptanceOutcome> {
    const outcome =
      await this.command.run<RecipientInvitationAcceptanceRejection>({
        actorSubject: input.actorSubject,
        operationId: input.operationId,
        fingerprint: input.fingerprint,
        groupId: input.groupId,
        resultKind: 'InvitationAccepted',
        prepareIndexCheck: () => this.recipientIndexCheck(input),
        decide: (locked) => {
          const decision = input.decide(locked);
          return decision.kind === 'Accept'
            ? { kind: 'Commit', request: decision.request }
            : decision;
        },
      });
    return outcome.kind === 'NotIndexed' ? { kind: 'NotRecipient' } : outcome;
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
    return this.command.findOperation(actorSubject, operationId);
  }

  /**
   * 接続の前に、宛先本人の全候補digest（現行＋Retired）で(Group, 自分)の宛先索引の照会を作る。
   * @throws Error 鍵Portの失敗、不正な候補。
   */
  private async recipientIndexCheck(
    input: AcceptInput,
  ): Promise<PreauthorizationIndexCheck> {
    const predicate = contextIndexPredicate(
      await this.options.recipientIndexKeys.candidateDigests(
        invitationRecipientIndexDigestInput(input.actorSubject),
      ),
    );
    return async (query) =>
      (
        await query.query(
          `SELECT 1
             FROM group_invitation_recipient_index i
            WHERE i.group_id = $1 AND ${predicate.sql}`,
          [input.groupId.value, ...predicate.values],
        )
      ).rows.length > 0;
  }
}
