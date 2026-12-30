import {
  PublicGraphQLError,
  type PublicGraphQLErrorCode,
} from '../../../presentation/graphql/public-graphql-error.js';
import {
  ChangeManualExpenseApplicationError,
  type ChangeManualExpenseApplicationErrorCode,
} from '../../application/use-cases/change-manual-expense.js';
import {
  GetGroupExpenseApplicationError,
  type GetGroupExpenseApplicationErrorCode,
} from '../../application/use-cases/get-group-expense.js';
import {
  ListGroupExpensesApplicationError,
  type ListGroupExpensesApplicationErrorCode,
} from '../../application/use-cases/list-group-expenses.js';
import {
  RegisterManualExpenseApplicationError,
  type RegisterManualExpenseApplicationErrorCode,
} from '../../application/use-cases/register-manual-expense.js';

const publicCodes: Readonly<
  Record<
    | RegisterManualExpenseApplicationErrorCode
    | ListGroupExpensesApplicationErrorCode
    | GetGroupExpenseApplicationErrorCode
    | ChangeManualExpenseApplicationErrorCode,
    PublicGraphQLErrorCode
  >
> = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  // 不在、非在籍、退出済み、対象外の状態のGroup、そのGroupにない支出、変更の権限がない人。
  // Use Caseの時点で区別がない。
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  OPERATION_MISMATCH: 'OPERATION_MISMATCH',
  UNAVAILABLE: 'SERVICE_UNAVAILABLE',
});

/**
 * 支出のApplication Errorを公開Errorへ写像する唯一のModule（ADR manual-expense-public-contract §5、
 * ADR manual-expense-correction-and-cancellation §6）。原因例外・入力値・支出の値・IDは引き継がない。
 * @param error Use Caseまたは結果の写像から届いた未検証の例外。
 * @returns 許可Listのcodeだけを持つ公開Error。Application Error以外は`SERVICE_UNAVAILABLE`。
 */
export const toPublicExpenseError = (error: unknown): PublicGraphQLError =>
  new PublicGraphQLError(
    (error instanceof RegisterManualExpenseApplicationError ||
      error instanceof ListGroupExpensesApplicationError ||
      error instanceof GetGroupExpenseApplicationError ||
      error instanceof ChangeManualExpenseApplicationError) &&
      Object.hasOwn(publicCodes, error.code)
      ? publicCodes[error.code]
      : 'SERVICE_UNAVAILABLE',
  );
