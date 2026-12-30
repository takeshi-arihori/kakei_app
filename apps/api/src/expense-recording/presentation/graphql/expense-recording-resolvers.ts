import type { GraphQLContext } from '../../../presentation/graphql/authenticated-operation.js';
import {
  ExpenseRevisionKind,
  ExpenseStatus,
  type ExpenseParticipant,
  type ExpenseRevision,
  type GroupExpenseDetail as GroupExpenseDetailOutput,
  type GroupExpenseItem,
  type MutationResolvers,
  type QueryResolvers,
} from '../../../presentation/graphql/generated/resolvers.js';
import { PublicGraphQLError } from '../../../presentation/graphql/public-graphql-error.js';
import type { ChangeManualExpenseService } from '../../application/use-cases/change-manual-expense.js';
import type {
  GetGroupExpenseService,
  GroupExpenseDetail,
  GroupExpenseRevision,
} from '../../application/use-cases/get-group-expense.js';
import type {
  GroupExpenseContent,
  GroupExpenseListItem,
  GroupExpenseParticipant,
  ListGroupExpensesService,
} from '../../application/use-cases/list-group-expenses.js';
import type { RegisterManualExpenseService } from '../../application/use-cases/register-manual-expense.js';
import { toPublicExpenseError } from './expense-public-error.js';

/**
 * 精算前の訂正・取消と、その履歴を読む詳細のUse Case（ADR
 * manual-expense-correction-and-cancellation §6）。訂正・取消に要る版は詳細だけが返すので、
 * 1組で注入する。開発Compositionへの接続は#433で、それまではどのCompositionも注入しない。
 */
export interface ExpenseRevisionGraphQLUseCases {
  /** 支出1件の内訳と履歴。閲覧の可否を支出の照合より先に確かめる。 */
  readonly details: Pick<GetGroupExpenseService<unknown>, 'get'>;
  /** 訂正と取消。入力検査、在籍と権限の確認、版の照合、再送の収束はUse Caseが行う。 */
  readonly changes: Pick<
    ChangeManualExpenseService<unknown>,
    'correct' | 'cancel'
  >;
}

/** Compositionが注入する、GraphQLで公開する支出のUse Case。 */
export interface ExpenseRecordingGraphQLUseCases {
  /** 手入力支出の登録。入力検査、在籍確認、再送の収束はUse Caseが行う。 */
  readonly registrations: Pick<
    RegisterManualExpenseService<unknown>,
    'register'
  >;
  /** Groupの支出一覧。閲覧の可否を`after`の照合より先に確かめる。 */
  readonly lists: Pick<ListGroupExpensesService<unknown>, 'list'>;
  /** 訂正・取消と詳細の組。未注入なら、その3 fieldだけを認証leaseを開かずに封鎖する。 */
  readonly revisions?: ExpenseRevisionGraphQLUseCases;
}

/** Expense Recordingが公開するroot fieldのResolver。 */
export interface ExpenseRecordingResolvers {
  /** `groupExpenses`と`groupExpense`（どちらも認証lease、予約なし）。 */
  readonly Query: Required<
    Pick<QueryResolvers<GraphQLContext>, 'groupExpenses' | 'groupExpense'>
  >;
  /** `registerExpense`・`correctExpense`・`cancelExpense`（認証lease内でCSRF照合、予約なし）。 */
  readonly Mutation: Required<
    Pick<
      MutationResolvers<GraphQLContext>,
      'registerExpense' | 'correctExpense' | 'cancelExpense'
    >
  >;
}

const statuses: Readonly<
  Record<GroupExpenseListItem['status'], ExpenseStatus>
> = {
  Registered: ExpenseStatus.Registered,
  Cancelled: ExpenseStatus.Cancelled,
};

const revisionKinds: Readonly<
  Record<GroupExpenseRevision['kind'], ExpenseRevisionKind>
> = {
  Registered: ExpenseRevisionKind.Registered,
  Corrected: ExpenseRevisionKind.Corrected,
  Cancelled: ExpenseRevisionKind.Cancelled,
};

const toParticipantOutput = ({
  participantId,
  joinOrder,
}: GroupExpenseParticipant): ExpenseParticipant => ({
  participantId,
  joinOrder,
});

/**
 * 公開する項目だけを写す。金額の範囲は検査しない。GraphQLの`Int`を超える値は直列化で失敗し、
 * 応答全体が固定文の`SERVICE_UNAVAILABLE`になる。
 */
const toContentOutput = (content: GroupExpenseContent) => ({
  occurredOn: content.occurredOn,
  amount: content.amount,
  description: content.description,
  payer: toParticipantOutput(content.payer),
  allocations: content.allocations.map(
    ({ participant, percentage, burden }) => ({
      participant: toParticipantOutput(participant),
      percentage,
      burden,
    }),
  ),
});

const toItemOutput = (item: GroupExpenseListItem): GroupExpenseItem => ({
  ...toContentOutput(item),
  expenseId: item.expenseId,
  registeredAt: item.registeredAt,
  status: statuses[item.status],
  isCorrected: item.isCorrected,
});

const toRevisionOutput = (revision: GroupExpenseRevision): ExpenseRevision => ({
  ...toContentOutput(revision),
  version: revision.version,
  kind: revisionKinds[revision.kind],
  at: revision.at,
  actor: revision.actor && toParticipantOutput(revision.actor),
  reason: revision.reason,
});

const toDetailOutput = (
  detail: GroupExpenseDetail,
): GroupExpenseDetailOutput => ({
  expense: toItemOutput(detail.expense),
  version: detail.version,
  viewerCanCorrect: detail.viewerCanCorrect,
  viewerCanCancel: detail.viewerCanCancel,
  revisions: detail.revisions.map(toRevisionOutput),
});

/** Use Caseの失敗を公開Errorにして、認証側へ公開Errorだけを返す。 */
const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw toPublicExpenseError(error);
  }
};

/** 未注入なら、認証leaseを開かずに封鎖する。 */
const injected = <T>(useCases: T | undefined): T => {
  if (useCases === undefined)
    throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
  return useCases;
};

/**
 * 支出のResolverを作る。本人性・Origin・CSRFは共通GraphQLの`AuthenticatedOperation`、
 * 入力検査と認可はUse Caseに委ね、ここでは変換と公開Errorの写像だけを行う。
 * Actorはleaseの`actorSubject`だけから得て、Client値を使わない。
 * @param useCases Compositionが注入するUse Case。未注入なら全fieldを`SERVICE_UNAVAILABLE`で封鎖する。
 * @returns Expense Recordingが公開するQueryとMutationのResolver。
 */
export const createExpenseRecordingResolvers = (
  useCases: ExpenseRecordingGraphQLUseCases | undefined,
): ExpenseRecordingResolvers => ({
  Query: {
    groupExpenses: (_parent, { groupId, after }, context, info) => {
      const { lists } = injected(useCases);
      return context.authenticated.run(info, ({ actorSubject }) =>
        guarded(async () => {
          const { items, hasMore } = await lists.list({
            actorSubject,
            groupId,
            after,
          });
          return { items: items.map(toItemOutput), hasMore };
        }),
      );
    },
    groupExpense: (_parent, { groupId, expenseId }, context, info) => {
      const { details } = injected(useCases?.revisions);
      return context.authenticated.run(info, ({ actorSubject }) =>
        guarded(async () =>
          toDetailOutput(
            await details.get({ actorSubject, groupId, expenseId }),
          ),
        ),
      );
    },
  },
  Mutation: {
    registerExpense: (_parent, { input }, context, info) => {
      const { registrations } = injected(useCases);
      return context.authenticated.run(info, ({ actorSubject }) =>
        guarded(async () => {
          const { expenseId } = await registrations.register({
            actorSubject,
            groupId: input.groupId,
            operationId: input.operationId,
            occurredOn: input.occurredOn,
            amount: input.amount,
            description: input.description,
            payerParticipantId: input.payerParticipantId,
            allocations: input.allocations,
          });
          return { expenseId };
        }),
      );
    },
    correctExpense: (_parent, { input }, context, info) => {
      const { changes } = injected(useCases?.revisions);
      return context.authenticated.run(info, ({ actorSubject }) =>
        guarded(async () => {
          const { expenseId } = await changes.correct({
            actorSubject,
            groupId: input.groupId,
            expenseId: input.expenseId,
            operationId: input.operationId,
            expectedVersion: input.expectedVersion,
            occurredOn: input.occurredOn,
            amount: input.amount,
            description: input.description,
            payerParticipantId: input.payerParticipantId,
            allocations: input.allocations,
            reason: input.reason,
          });
          return { expenseId };
        }),
      );
    },
    cancelExpense: (_parent, { input }, context, info) => {
      const { changes } = injected(useCases?.revisions);
      return context.authenticated.run(info, ({ actorSubject }) =>
        guarded(async () => {
          const { expenseId } = await changes.cancel({
            actorSubject,
            groupId: input.groupId,
            expenseId: input.expenseId,
            operationId: input.operationId,
            expectedVersion: input.expectedVersion,
            reason: input.reason,
          });
          return { expenseId };
        }),
      );
    },
  },
});
