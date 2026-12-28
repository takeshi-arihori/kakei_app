import { postBrowserGraphQL } from '../../../shared/graphql/business-graphql-browser';
import {
  isRecord,
  isUuidV4,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  RegisterExpenseInput,
  RegisterExpenseMutation,
} from '../../../shared/graphql/generated';
import {
  parseExpenseGroup,
  type ExpenseGroup,
} from './group-expenses-response';
import {
  EXPENSE_GROUP_DOCUMENT,
  REGISTER_EXPENSE_DOCUMENT,
} from './operations';

/** 登録した支出。 */
export type RegisteredExpense = RegisterExpenseMutation['registerExpense'];

/**
 * 登録の失敗の分類（ADR `manual-expense-public-contract` §5）。
 * - `authentication-required`・`rejected`: 本人性、Origin・CSRF、Request形式で実行されなかった。
 * - `invalid-input`: 入力の条件の違反。APIは項目を示さない。
 * - `not-found`: 不在・非在籍・Active以外のGroup。APIは理由を区別しない。
 * - `conflict`: 割合の対象が、現在の参加者の全員と違う。
 * - `operation-mismatch`: 同じ操作IDが、違う内容で使われている。
 */
export type RegisterExpenseFailure =
  | 'authentication-required'
  | 'rejected'
  | 'invalid-input'
  | 'not-found'
  | 'conflict'
  | 'operation-mismatch';

/** 登録画面がBrowserから送る能力。Cookieには触れない。 */
export interface ExpenseRegistrationClient {
  /**
   * 参加者を取り直す（Query。CSRF Tokenは不要）。
   * @param groupId 表示中のGroup。
   * @returns 検査済みの状態と参加者、または失敗の分類。
   */
  loadGroup(
    groupId: string,
  ): Promise<
    BusinessGraphQLResult<ExpenseGroup, 'authentication-required' | 'not-found'>
  >;
  /**
   * 支出を登録するMutationを1回送る。
   * @param input 登録の入力。結果不明の再送では、全項目を最初と同じ値にする。Log・例外へ出さない。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。表示・保存しない。
   * @returns 登録した支出、または失敗の分類。通信断と契約外の応答は、結果不明の`unavailable`。
   */
  register(
    input: RegisterExpenseInput,
    csrfToken: string,
  ): Promise<BusinessGraphQLResult<RegisteredExpense, RegisterExpenseFailure>>;
}

const groupCodes = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  NOT_FOUND: 'not-found',
  INVALID_INPUT: 'not-found',
} as const;
const registerCodes: Readonly<Record<string, RegisterExpenseFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  INVALID_INPUT: 'invalid-input',
  NOT_FOUND: 'not-found',
  CONFLICT: 'conflict',
  OPERATION_MISMATCH: 'operation-mismatch',
};

const parseRegistered = (data: unknown): RegisteredExpense | undefined => {
  if (!isRecord(data) || !isRecord(data.registerExpense)) return undefined;
  const { expenseId } = data.registerExpense;
  return isUuidV4(expenseId) ? { expenseId } : undefined;
};

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 入力値と例外の診断を外へ出さない登録画面のClient。
 */
export const createExpenseRegistrationClient = (
  fetcher: typeof fetch = fetch,
): ExpenseRegistrationClient => ({
  loadGroup: async (groupId) => {
    try {
      const response = await postBrowserGraphQL(fetcher, {
        document: EXPENSE_GROUP_DOCUMENT,
        operationName: 'ExpenseGroup',
        variables: { groupId },
      });
      return await readBusinessGraphQLResponse(
        response,
        parseExpenseGroup,
        groupCodes,
      );
    } catch {
      return { status: 'unavailable' };
    }
  },
  register: async (input, csrfToken) => {
    try {
      const response = await postBrowserGraphQL(
        fetcher,
        {
          document: REGISTER_EXPENSE_DOCUMENT,
          operationName: 'RegisterExpense',
          variables: { input },
        },
        csrfToken,
      );
      return await readBusinessGraphQLResponse(
        response,
        parseRegistered,
        registerCodes,
      );
    } catch {
      return { status: 'unavailable' };
    }
  },
});
