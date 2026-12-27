import {
  createExpenseRecordingResolvers,
  type ExpenseRecordingGraphQLUseCases,
} from '../../expense-recording/presentation/graphql/expense-recording-resolvers.js';
import {
  createGroupManagementResolvers,
  type GroupManagementGraphQLUseCases,
} from '../../group-management/presentation/graphql/group-management-resolvers.js';
import type { GraphQLContext } from './authenticated-operation.js';
import type { Resolvers } from './generated/resolvers.js';
import {
  createRecipientCodeResolvers,
  type RecipientCodeGraphQLPorts,
} from './recipient-code-resolvers.js';

/** Context Resolverへ渡す、Compositionが注入したUse Case。 */
export interface GraphQLResolverOptions {
  /** Group Management。未注入ならそのfieldを`SERVICE_UNAVAILABLE`で封鎖する。 */
  readonly groupManagement?: GroupManagementGraphQLUseCases;
  /** Expense Recording。未注入ならそのfieldを`SERVICE_UNAVAILABLE`で封鎖する。 */
  readonly expenseRecording?: ExpenseRecordingGraphQLUseCases;
  /** 共有認証の招待コード3操作。未注入ならそのfieldを`SERVICE_UNAVAILABLE`で封鎖する。 */
  readonly recipientCodes?: RecipientCodeGraphQLPorts;
}

/**
 * Transport共通のResolver、共有認証の招待コード3操作、Context Resolverを集約する。業務Ruleを持たない。
 * @param options Compositionが注入したUse Case。
 * @returns Schemaへ渡すResolver。
 */
export const createResolvers = (options: GraphQLResolverOptions = {}) => {
  const groupManagement = createGroupManagementResolvers(
    options.groupManagement,
  );
  const expenseRecording = createExpenseRecordingResolvers(
    options.expenseRecording,
  );
  const recipientCodes = createRecipientCodeResolvers(options.recipientCodes);
  return {
    Query: {
      apiStatus: () => ({ status: 'ok' }),
      ...groupManagement.Query,
      ...expenseRecording.Query,
      ...recipientCodes.Query,
    },
    Mutation: {
      ...groupManagement.Mutation,
      ...expenseRecording.Mutation,
      ...recipientCodes.Mutation,
    },
  } satisfies Resolvers<GraphQLContext>;
};
