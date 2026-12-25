import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { GroupCommandService } from '../src/group-management/application/group-command-service.js';
import { RecipientInvitationAcceptanceService } from '../src/group-management/application/use-cases/accept-recipient-invitation.js';
import { OwnerInvitationCancellationService } from '../src/group-management/application/use-cases/cancel-owner-invitation.js';
import { GroupOverviewQueryService } from '../src/group-management/application/use-cases/get-group-overview.js';
import { MyGroupQueryService } from '../src/group-management/application/use-cases/list-my-groups.js';
import { MyPendingInvitationQueryService } from '../src/group-management/application/use-cases/list-my-pending-invitations.js';
import {
  CloseIntentId,
  GroupId,
  InvitationId,
  ParticipantId,
  UtcInstant,
} from '../src/group-management/domain/group.js';
import {
  createGroupOverviewIntegrityAlert,
  type GroupOverviewIntegritySignal,
} from '../src/group-management/infrastructure/group-overview-integrity-alert.js';
import {
  createMyGroupListIntegrityAlert,
  type MyGroupListIntegritySignal,
} from '../src/group-management/infrastructure/my-group-list-integrity-alert.js';
import {
  createMyPendingInvitationListIntegrityAlert,
  type MyPendingInvitationListIntegritySignal,
} from '../src/group-management/infrastructure/my-pending-invitation-list-integrity-alert.js';
import { PostgresGroupOverviewReader } from '../src/group-management/infrastructure/postgres/group-overview-reader.js';
import { PostgresGroupRepository } from '../src/group-management/infrastructure/postgres/group-repository.js';
import { PostgresGroupStateWriter } from '../src/group-management/infrastructure/postgres/group-state-writer.js';
import { PostgresMyGroupListReader } from '../src/group-management/infrastructure/postgres/my-group-list-reader.js';
import { PostgresMyPendingInvitationListReader } from '../src/group-management/infrastructure/postgres/my-pending-invitation-list-reader.js';
import { PostgresOwnerInvitationCancellation } from '../src/group-management/infrastructure/postgres/owner-invitation-cancellation.js';
import { PostgresRecipientInvitationAcceptance } from '../src/group-management/infrastructure/postgres/recipient-invitation-acceptance.js';
import type {
  GroupManagementGraphQLUseCases,
  RecipientInvitationGraphQLUseCases,
} from '../src/group-management/presentation/graphql/group-management-resolvers.js';
import {
  createProtectedRecordCodec,
  encodeCanonicalAad,
} from '../src/shared/infrastructure/protected-record/index.js';
import type { GroupManagementDevelopmentKeys } from './group-management-development-keys.js';

/**
 * 使い捨てGroup鍵へ接続したGM Recordの保護・保存部品。業務Poolのコマンドと、認証接続の借用queryで
 * 保存するコード入力（#338）が同じ鍵・同じ索引を使うよう、一か所で組み立てる。
 * @param keys 使い捨てGroup鍵。
 * @returns Poolを持たないCodec・State Writer・索引鍵。
 */
export const createGroupManagementDevelopmentRecords = (
  keys: GroupManagementDevelopmentKeys,
) => {
  const codec = createProtectedRecordCodec({ keyPort: keys.recordKeys });
  return Object.freeze({
    codec,
    encodeAad: encodeCanonicalAad,
    stateWriter: new PostgresGroupStateWriter({
      codec,
      accessIndexDigests: keys.policyDigests,
      membershipIndexKeys: keys.membershipIndexKeys,
      recipientIndexKeys: keys.recipientIndexKeys,
    }),
    accessIndexDigests: keys.policyDigests,
    locatorKeys: keys.locatorKeys,
  });
};

/**
 * 開発用Compositionが`createApp`へ注入するGroup ManagementのUse Caseを組み立てる
 * （#307 Decision 1〜3、ADR development-composition-recipient-invitation）。概要と取消（#361）は同ADRの
 * Decision 6の範囲で、既存の用途鍵とPoolだけを使う。保存・読取とも業務Poolだけを使い、
 * 認証Poolを渡さない。コード入力だけは認証の専用leaseが所有するので、組立済みの`codeEntries`を受け取る。
 * @param options 業務Pool、使い捨てGroup鍵、一覧と概要の索引不整合の通知先、招待の公開経路（#338）。
 * @returns `createGroup`・`listMyGroups`、概要と取消の組（`ownerInvitations`）と、`invitations`を渡した場合だけ招待の3操作を公開するUse Case。
 */
export const createGroupManagementDevelopmentUseCases = (
  options: Readonly<{
    pool: Pool;
    keys: GroupManagementDevelopmentKeys;
    onIntegrityAlert: (signal: MyGroupListIntegritySignal) => void;
    /** Group概要で、access索引にhitしたが再認可で否となったGroupの通知先（#361）。 */
    onOverviewIntegrityAlert: (signal: GroupOverviewIntegritySignal) => void;
    invitations?: Readonly<{
      /** 認証の専用lease上で組み立てたコード入力。業務Poolを使わない。 */
      codeEntries: RecipientInvitationGraphQLUseCases['codeEntries'];
      /** 本人Pending一覧で、宛先索引にhitしたが再認可で否となったGroupの通知先。 */
      onIntegrityAlert: (
        signal: MyPendingInvitationListIntegritySignal,
      ) => void;
    }>;
  }>,
): GroupManagementGraphQLUseCases => {
  const { pool, keys } = options;
  const records = createGroupManagementDevelopmentRecords(keys);
  const { codec, encodeAad, stateWriter, accessIndexDigests, locatorKeys } =
    records;
  const repository = new PostgresGroupRepository({
    pool,
    stateWriter,
    codec,
    encodeAad,
    locatorKeys,
    accessIndexDigests,
  });
  // IDはServerがCSPRNGのUUIDv4で生成し、Clientに選ばせない。
  const commands = new GroupCommandService(repository, {
    nextGroupId: () => GroupId.from(randomUUID()),
    nextParticipantId: () => ParticipantId.from(randomUUID()),
    nextInvitationId: () => InvitationId.from(randomUUID()),
    nextCloseIntentId: () => CloseIntentId.from(randomUUID()),
    now: () => UtcInstant.from(new Date()),
  });
  const queries = new MyGroupQueryService(
    new PostgresMyGroupListReader({
      pool,
      codec,
      encodeAad,
      membershipIndexKeys: keys.membershipIndexKeys,
    }),
    createMyGroupListIntegrityAlert(options.onIntegrityAlert),
  );
  const overviews = new GroupOverviewQueryService(
    new PostgresGroupOverviewReader({
      pool,
      codec,
      encodeAad,
      accessIndexDigests,
    }),
    createGroupOverviewIntegrityAlert(options.onOverviewIntegrityAlert),
    { now: () => UtcInstant.from(new Date()) },
  );
  // 公開経路専用の取消。事前認可をしない内部Commandの`commands.cancelInvitation`は接続しない。
  const cancellations = new OwnerInvitationCancellationService(
    new PostgresOwnerInvitationCancellation({
      pool,
      stateWriter,
      codec,
      encodeAad,
      locatorKeys,
      accessIndexDigests,
    }),
    { now: () => UtcInstant.from(new Date()) },
  );
  const useCases = {
    commands: Object.freeze({
      createGroup: commands.createGroup.bind(commands),
    }),
    queries: Object.freeze({
      listMyGroups: queries.listMyGroups.bind(queries),
    }),
    ownerInvitations: Object.freeze({
      overviews: Object.freeze({
        getGroupOverview: overviews.getGroupOverview.bind(overviews),
      }),
      cancellations: Object.freeze({
        cancel: cancellations.cancel.bind(cancellations),
      }),
    }),
  };
  const invitations = options.invitations;
  if (invitations === undefined) return Object.freeze(useCases);
  const pendingInvitations = new MyPendingInvitationQueryService(
    new PostgresMyPendingInvitationListReader({
      pool,
      codec,
      encodeAad,
      recipientIndexKeys: keys.recipientIndexKeys,
    }),
    createMyPendingInvitationListIntegrityAlert(invitations.onIntegrityAlert),
    { now: () => UtcInstant.from(new Date()) },
  );
  const acceptances = new RecipientInvitationAcceptanceService(
    new PostgresRecipientInvitationAcceptance({
      pool,
      stateWriter,
      codec,
      encodeAad,
      locatorKeys,
      accessIndexDigests,
      recipientIndexKeys: keys.recipientIndexKeys,
    }),
    {
      nextParticipantId: () => ParticipantId.from(randomUUID()),
      now: () => UtcInstant.from(new Date()),
    },
  );
  return Object.freeze({
    ...useCases,
    recipientInvitations: Object.freeze({
      codeEntries: Object.freeze({
        create: invitations.codeEntries.create.bind(invitations.codeEntries),
      }),
      pendingInvitations: Object.freeze({
        listMyPendingInvitations:
          pendingInvitations.listMyPendingInvitations.bind(pendingInvitations),
      }),
      acceptances: Object.freeze({
        accept: acceptances.accept.bind(acceptances),
      }),
    }),
  });
};
