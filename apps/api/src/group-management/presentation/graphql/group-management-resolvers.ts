import type { GraphQLContext } from '../../../presentation/graphql/authenticated-operation.js';
import type {
  CancelInvitationInput,
  MutationResolvers,
  QueryResolvers,
} from '../../../presentation/graphql/generated/resolvers.js';
import { PublicGraphQLError } from '../../../presentation/graphql/public-graphql-error.js';
import type { GroupCommandService } from '../../application/group-command-service.js';
import {
  acceptRecipientInvitationCommandFrom,
  cancelOwnerInvitationCommandFrom,
  createGroupCommandFrom,
  createInvitationFromRecipientCodeCommandFrom,
  getGroupOverviewQueryFrom,
  listMyGroupsQueryFrom,
  listMyPendingInvitationsQueryFrom,
  recipientCodeEntryFrom,
} from '../../application/use-case-inputs.js';
import type { RecipientInvitationAcceptanceService } from '../../application/use-cases/accept-recipient-invitation.js';
import type { OwnerInvitationCancellationService } from '../../application/use-cases/cancel-owner-invitation.js';
import type { GroupOverviewQueryService } from '../../application/use-cases/get-group-overview.js';
import type { MyGroupQueryService } from '../../application/use-cases/list-my-groups.js';
import type { MyPendingInvitationQueryService } from '../../application/use-cases/list-my-pending-invitations.js';
import {
  readRecipientInvitationCreated,
  type RegisteredRecipientInvitationService,
} from '../../application/use-cases/registered-recipient-invitation-service.js';
import {
  isAcceptableExpectedVersion,
  isCanonicalEntityId,
  isCanonicalOperationId,
  toAcceptInvitationOutput,
  toCancelInvitationOutput,
  toCreateGroupOutput,
  toCreateInvitationFromRecipientCodeOutput,
  toGroupOverviewOutput,
  toMyGroupListOutput,
  toMyPendingInvitationListOutput,
} from './group-graphql-mapping.js';
import {
  toPublicAcceptanceError,
  toPublicCancellationError,
  toPublicCodeEntryRejection,
  toPublicGroupError,
  toPublicOverviewError,
  toPublicUnavailableError,
} from './group-public-error.js';

/**
 * 招待の公開経路（ADR recipient-invitation-public-contract §2）のUse Case。3つを1組で注入する。
 * 使い捨て開発Compositionだけが注入する（#338）。通常mainは未注入で封鎖する。
 */
export interface RecipientInvitationGraphQLUseCases {
  /** コード入力。専用leaseで本人性・CSRF・予約を確かめ、業務拒否を型付きで返す（#332、#333）。 */
  readonly codeEntries: Pick<RegisteredRecipientInvitationService, 'create'>;
  /** 本人Pending一覧（#352）。宛先索引で事前認可する。 */
  readonly pendingInvitations: Pick<
    MyPendingInvitationQueryService,
    'listMyPendingInvitations'
  >;
  /** 受諾（#353）。宛先索引で事前認可し、再送の収束はUse Caseが行う。 */
  readonly acceptances: Pick<RecipientInvitationAcceptanceService, 'accept'>;
}

/**
 * Group概要とOwnerの招待取消（ADR group-overview-and-owner-invitation-cancel-contract §8）のUse Case。
 * 2つを1組で注入する。使い捨て開発Compositionだけが注入する（#361）。通常mainは未注入で封鎖する。
 */
export interface OwnerInvitationGraphQLUseCases {
  /** Group概要とOwner向けPending招待一覧（#358）。access索引で事前認可する。 */
  readonly overviews: Pick<GroupOverviewQueryService, 'getGroupOverview'>;
  /**
   * 公開経路専用の取消（#359）。内部Commandの`GroupCommandService.cancelInvitation`は事前認可を
   * しないので、ここへ接続しない。
   */
  readonly cancellations: Pick<OwnerInvitationCancellationService, 'cancel'>;
}

/** Compositionが注入する、GraphQLで公開するGroup ManagementのUse Case。 */
export interface GroupManagementGraphQLUseCases {
  /** Group作成（#305 §1）。再送の収束はUse Caseが行う。 */
  readonly commands: Pick<GroupCommandService, 'createGroup'>;
  /** 自分のGroup一覧（#305 §2〜§4、#308）。 */
  readonly queries: Pick<MyGroupQueryService, 'listMyGroups'>;
  /** 招待の公開経路。未注入なら3 fieldをどのleaseも開かずに`SERVICE_UNAVAILABLE`で封鎖する。 */
  readonly recipientInvitations?: RecipientInvitationGraphQLUseCases;
  /** Group概要と招待取消。未注入なら2 fieldを認証leaseも開かずに`SERVICE_UNAVAILABLE`で封鎖する。 */
  readonly ownerInvitations?: OwnerInvitationGraphQLUseCases;
}

/** Group Managementが公開するroot fieldのResolver。 */
export interface GroupManagementResolvers {
  /**
   * `myGroups`（認証lease、予約なし）と`myPendingInvitations`（認証leaseで本人性を確かめた後に
   * `pending-invitation-list`を1回予約してから読む）、`group`（認証lease内で入力を検査する。予約なし）。
   */
  readonly Query: Required<
    Pick<
      QueryResolvers<GraphQLContext>,
      'myGroups' | 'myPendingInvitations' | 'group'
    >
  >;
  /**
   * `createGroup`（認証lease内でCSRF照合、予約なし）、`acceptInvitation`（認証lease内でCSRF照合の後に
   * `invitation-accept`を1回予約してから入力を検査する）、`createInvitationFromRecipientCode`
   * （入力を検査してから`SessionBoundOperation`の専用leaseへ渡す。CSRF照合と1回の予約は専用leaseが行う）、
   * `cancelInvitation`（認証lease内でCSRF照合の後に入力を検査する。予約なし）。
   */
  readonly Mutation: Required<
    Pick<
      MutationResolvers<GraphQLContext>,
      | 'createGroup'
      | 'createInvitationFromRecipientCode'
      | 'acceptInvitation'
      | 'cancelInvitation'
    >
  >;
}

/**
 * Use Caseを認証lease内で呼ぶ。業務Errorと写像の失敗は公開Errorへ写像し、
 * 認証側へは公開Errorだけを返す（認証はcommitし、業務の結果は返さない）。
 * @param work Use Caseの呼出しと結果の写像。
 * @param toPublic 操作ごとの公開Errorの写像。省略時はGroup作成・一覧と同じ写像。
 */
const guarded = async <T>(
  work: () => Promise<T>,
  toPublic: (error: unknown) => PublicGraphQLError = toPublicGroupError,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw toPublic(error);
  }
};

/** 任意の組が未注入なら、どのleaseも開かずに封鎖する。 */
const injected = <T>(capability: T | undefined): T => {
  if (capability === undefined)
    throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
  return capability;
};

/**
 * 既存の招待を指す変更系の入力（受諾と取消で同じ4項目）の形式を検査する。
 * @throws PublicGraphQLError 1つでも形式不正なら`INVALID_INPUT`。どの項目かは返さない。
 */
const assertInvitationCommandInput = (
  input: Readonly<CancelInvitationInput>,
): void => {
  if (
    !isCanonicalEntityId(input.groupId) ||
    !isCanonicalEntityId(input.invitationId) ||
    !isCanonicalOperationId(input.operationId) ||
    !isAcceptableExpectedVersion(input.expectedVersion)
  )
    throw new PublicGraphQLError('INVALID_INPUT');
};

/**
 * Group ManagementのContext Resolverを作る。本人性・Origin・CSRF・招待Rateの予約は共通GraphQLの
 * `AuthenticatedOperation`（コード入力は`SessionBoundOperation`の専用lease）に委ね、ここでは入力検査・
 * Command／Query変換・結果と公開Errorの写像だけを行う。Actorはleaseの`actorSubject`だけから得て、
 * Client値を使わない。
 * @param useCases Compositionが注入するUse Case。未注入なら全fieldを、任意の組
 *   （`recipientInvitations`・`ownerInvitations`）が未注入ならその組のfieldを、どのleaseも開かずに
 *   `SERVICE_UNAVAILABLE`で封鎖する。
 * @returns Group Managementが公開するQueryとMutationのResolver。
 */
export const createGroupManagementResolvers = (
  useCases: GroupManagementGraphQLUseCases | undefined,
): GroupManagementResolvers => ({
  Query: {
    myGroups: (_parent, _args, context, info) => {
      if (useCases === undefined)
        throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
      return context.authenticated.run(info, ({ actorSubject }) =>
        guarded(async () =>
          toMyGroupListOutput(
            await useCases.queries.listMyGroups(
              listMyGroupsQueryFrom({ actorSubject }),
            ),
          ),
        ),
      );
    },
    myPendingInvitations: (_parent, _args, context, info) => {
      const invitations = injected(useCases?.recipientInvitations);
      // CSRFを照合しないQueryでも、本人性を確立した後に1回予約してから読む（ADR §7）。
      return context.authenticated.run(
        info,
        ({ actorSubject }) =>
          guarded(
            async () =>
              toMyPendingInvitationListOutput(
                await invitations.pendingInvitations.listMyPendingInvitations(
                  listMyPendingInvitationsQueryFrom({ actorSubject }),
                ),
              ),
            toPublicUnavailableError,
          ),
        'pending-invitation-list',
      );
    },
    group: (_parent, { groupId }, context, info) => {
      const { overviews } = injected(useCases?.ownerInvitations);
      // ADR group-overview-and-owner-invitation-cancel-contract 5Aにより予約しない。
      // 本人性を確かめた後に入力を検査し、違反ではUse Caseを呼ばない。
      return context.authenticated.run(info, async ({ actorSubject }) => {
        if (!isCanonicalEntityId(groupId))
          throw new PublicGraphQLError('INVALID_INPUT');
        return guarded(
          async () =>
            toGroupOverviewOutput(
              await overviews.getGroupOverview(
                getGroupOverviewQueryFrom({ actorSubject, groupId }),
              ),
            ),
          toPublicOverviewError,
        );
      });
    },
  },
  Mutation: {
    createGroup: (_parent, { input }, context, info) => {
      if (useCases === undefined)
        throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
      return context.authenticated.run(info, async ({ actorSubject }) => {
        // 本人性とCSRFを確かめた後に入力を検査し、違反ではUse Caseを呼ばない。
        if (!isCanonicalOperationId(input.operationId))
          throw new PublicGraphQLError('INVALID_INPUT');
        return guarded(async () =>
          toCreateGroupOutput(
            await useCases.commands.createGroup(
              createGroupCommandFrom({
                actorSubject,
                operationId: input.operationId,
              }),
            ),
          ),
        );
      });
    },
    createInvitationFromRecipientCode: async (
      _parent,
      { input },
      context,
      info,
    ) => {
      const invitations = injected(useCases?.recipientInvitations);
      // 形式は公開情報なので、未認証でも専用leaseより前に拒否する（ADR §2）。
      if (
        !isCanonicalEntityId(input.groupId) ||
        !isCanonicalOperationId(input.operationId) ||
        !isAcceptableExpectedVersion(input.expectedVersion)
      )
        throw new PublicGraphQLError('INVALID_INPUT');
      // コードの形式の正本は共有認証の`RecipientCodeSecret`（Applicationの組立が使う）。
      const entry = recipientCodeEntryFrom(input);
      if (entry === null) throw new PublicGraphQLError('INVALID_INPUT');
      // CSRFの照合・1回の予約・本人性・業務は専用leaseが行い、共通の結果は入口が写像する。
      const result = await context.sessionBound.run(info, (credential) =>
        invitations.codeEntries.create(
          createInvitationFromRecipientCodeCommandFrom(entry, credential),
        ),
      );
      if (result.status !== 'authenticated')
        throw toPublicCodeEntryRejection(result.status);
      const created = readRecipientInvitationCreated(result.value);
      // 確定本文が読めない、または入力と別のGroupなら、結果を返さず障害にする。
      if (created === null || !created.groupId.equals(entry.groupId))
        throw toPublicUnavailableError();
      return toCreateInvitationFromRecipientCodeOutput(created);
    },
    acceptInvitation: (_parent, { input }, context, info) => {
      const invitations = injected(useCases?.recipientInvitations);
      return context.authenticated.run(
        info,
        async ({ actorSubject }) => {
          // 本人性・CSRF・予約の後に入力を検査する（形式不正も予算を消費する、ADR §2・§7）。
          assertInvitationCommandInput(input);
          return guarded(
            async () =>
              toAcceptInvitationOutput(
                await invitations.acceptances.accept(
                  acceptRecipientInvitationCommandFrom({
                    actorSubject,
                    operationId: input.operationId,
                    groupId: input.groupId,
                    invitationId: input.invitationId,
                    expectedVersion: input.expectedVersion,
                  }),
                ),
              ),
            toPublicAcceptanceError,
          );
        },
        'invitation-accept',
      );
    },
    cancelInvitation: (_parent, { input }, context, info) => {
      const { cancellations } = injected(useCases?.ownerInvitations);
      // ADR group-overview-and-owner-invitation-cancel-contract 5Aにより予約しない。
      // 本人性とCSRFを確かめた後に入力を検査し、違反ではUse Caseを呼ばない（§4）。
      return context.authenticated.run(info, async ({ actorSubject }) => {
        assertInvitationCommandInput(input);
        return guarded(
          async () =>
            toCancelInvitationOutput(
              await cancellations.cancel(
                cancelOwnerInvitationCommandFrom({
                  actorSubject,
                  operationId: input.operationId,
                  groupId: input.groupId,
                  invitationId: input.invitationId,
                  expectedVersion: input.expectedVersion,
                }),
              ),
            ),
          toPublicCancellationError,
        );
      });
    },
  },
});
