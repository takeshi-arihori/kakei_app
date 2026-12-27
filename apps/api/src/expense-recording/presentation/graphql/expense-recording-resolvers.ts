import type { GraphQLContext } from '../../../presentation/graphql/authenticated-operation.js';
import type {
  GroupExpenseItem,
  MutationResolvers,
  QueryResolvers,
} from '../../../presentation/graphql/generated/resolvers.js';
import { PublicGraphQLError } from '../../../presentation/graphql/public-graphql-error.js';
import type {
  GroupExpenseListItem,
  ListGroupExpensesService,
} from '../../application/use-cases/list-group-expenses.js';
import type { RegisterManualExpenseService } from '../../application/use-cases/register-manual-expense.js';
import { toPublicExpenseError } from './expense-public-error.js';

/**
 * Compositionが1組で注入する、GraphQLで公開する支出のUse Case
 * （ADR manual-expense-public-contract §4）。
 */
export interface ExpenseRecordingGraphQLUseCases {
  /** 手入力支出の登録。入力検査、在籍確認、再送の収束はUse Caseが行う。 */
  readonly registrations: Pick<
    RegisterManualExpenseService<unknown>,
    'register'
  >;
  /** Groupの支出一覧。閲覧の可否を`after`の照合より先に確かめる。 */
  readonly lists: Pick<ListGroupExpensesService<unknown>, 'list'>;
}

/** Expense Recordingが公開するroot fieldのResolver。 */
export interface ExpenseRecordingResolvers {
  /** `groupExpenses`（認証lease、予約なし）。 */
  readonly Query: Required<
    Pick<QueryResolvers<GraphQLContext>, 'groupExpenses'>
  >;
  /** `registerExpense`（認証lease内でCSRF照合、予約なし）。 */
  readonly Mutation: Required<
    Pick<MutationResolvers<GraphQLContext>, 'registerExpense'>
  >;
}

/**
 * 公開する項目だけを写す。金額の範囲は検査しない。GraphQLの`Int`を超える値は直列化で失敗し、
 * 一覧全体が固定文の`SERVICE_UNAVAILABLE`になる。
 */
const toItemOutput = (item: GroupExpenseListItem): GroupExpenseItem => ({
  expenseId: item.expenseId,
  occurredOn: item.occurredOn,
  registeredAt: item.registeredAt,
  amount: item.amount,
  description: item.description,
  payer: item.payer,
  allocations: [...item.allocations],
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
const injected = (
  useCases: ExpenseRecordingGraphQLUseCases | undefined,
): ExpenseRecordingGraphQLUseCases => {
  if (useCases === undefined)
    throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
  return useCases;
};

/**
 * 支出の登録と一覧のResolverを作る。本人性・Origin・CSRFは共通GraphQLの`AuthenticatedOperation`、
 * 入力検査と認可はUse Caseに委ね、ここでは変換と公開Errorの写像だけを行う。
 * Actorはleaseの`actorSubject`だけから得て、Client値を使わない。
 * @param useCases Compositionが注入するUse Case。未注入なら両fieldを`SERVICE_UNAVAILABLE`で封鎖する。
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
  },
});
