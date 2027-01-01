import { postBrowserGraphQL } from '../../../shared/graphql/business-graphql-browser';
import {
  isRecord,
  isUuidV4,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  CorrectExpenseInput,
  CorrectExpenseMutation,
} from '../../../shared/graphql/generated';
import {
  parseExpenseGroup,
  parseRequestedExpense,
  type GroupExpensePageData,
} from './group-expenses-response';
import {
  CORRECT_EXPENSE_DOCUMENT,
  EXPENSE_GROUP_DOCUMENT,
  GROUP_EXPENSE_DOCUMENT,
} from './operations';

/** 訂正した支出。 */
export type CorrectedExpense = CorrectExpenseMutation['correctExpense'];

/**
 * 訂正の失敗の分類（ADR `manual-expense-correction-and-cancellation` §6）。
 * - `authentication-required`: 未認証。
 * - `not-found`: 見られない、活動中でない、または訂正できない。APIは理由を区別しない。
 * - `conflict`: 画面が見ていた版から先に変わっている。取消済みと訂正の上限を含む。
 * - `invalid-input`: 入力の条件の違反。APIは項目を示さない。
 * - `rejected`: 本人性・Origin・CSRF・Request形式・操作IDの不一致で、実行されなかった。
 */
export type CorrectExpenseFailure =
  | 'authentication-required'
  | 'not-found'
  | 'conflict'
  | 'invalid-input'
  | 'rejected';

type LoadFailure = 'authentication-required' | 'not-found';

/** 訂正画面がBrowserから送る能力。Cookieには触れない。 */
export interface ExpenseCorrectionClient {
  /**
   * 最新の支出と参加者を読み直す（Query。CSRF Tokenは不要）。入力を画面に残したまま失敗を扱えるよう、Browserから送る。
   * @param groupId 表示中のGroup。
   * @param expenseId 表示中の支出。
   * @returns 両方の検査済みの値、または失敗の分類。片方だけでは返さない。
   */
  loadLatest(
    groupId: string,
    expenseId: string,
  ): Promise<BusinessGraphQLResult<GroupExpensePageData, LoadFailure>>;
  /**
   * 支出を訂正するMutationを1回送る。
   * @param input 訂正の入力。結果不明の再送では、全項目を最初と同じ値にする。Log・例外へ出さない。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。表示・保存しない。
   * @returns 訂正した支出、または失敗の分類。通信断と契約外の応答は、結果不明の`unavailable`。
   */
  correct(
    input: CorrectExpenseInput,
    csrfToken: string,
  ): Promise<BusinessGraphQLResult<CorrectedExpense, CorrectExpenseFailure>>;
}

const loadCodes: Readonly<Record<string, LoadFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  NOT_FOUND: 'not-found',
  INVALID_INPUT: 'not-found',
};
const correctCodes: Readonly<Record<string, CorrectExpenseFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  NOT_FOUND: 'not-found',
  CONFLICT: 'conflict',
  INVALID_INPUT: 'invalid-input',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  OPERATION_MISMATCH: 'rejected',
};

/** 別の支出が訂正されたという応答は、この支出の成功にしない。 */
const parseCorrected = (
  data: unknown,
  input: CorrectExpenseInput,
): CorrectedExpense | undefined => {
  if (!isRecord(data) || !isRecord(data.correctExpense)) return undefined;
  const { expenseId } = data.correctExpense;
  return isUuidV4(expenseId) && expenseId === input.expenseId
    ? { expenseId }
    : undefined;
};

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 入力値と例外の診断を外へ出さない訂正画面のClient。
 */
export const createExpenseCorrectionClient = (
  fetcher: typeof fetch = fetch,
): ExpenseCorrectionClient => ({
  loadLatest: async (groupId, expenseId) => {
    try {
      // 支出を先に読む。逆の順や同時では、間に参加した人を「退出済み」と誤って示しうる。
      const detail = await readBusinessGraphQLResponse(
        await postBrowserGraphQL(fetcher, {
          document: GROUP_EXPENSE_DOCUMENT,
          operationName: 'GroupExpense',
          variables: { groupId, expenseId },
        }),
        (data) => parseRequestedExpense(data, expenseId),
        loadCodes,
      );
      if (detail.status !== 'ok') return detail;
      const group = await readBusinessGraphQLResponse(
        await postBrowserGraphQL(fetcher, {
          document: EXPENSE_GROUP_DOCUMENT,
          operationName: 'ExpenseGroup',
          variables: { groupId },
        }),
        parseExpenseGroup,
        loadCodes,
      );
      return group.status === 'ok'
        ? { status: 'ok', value: { detail: detail.value, group: group.value } }
        : group;
    } catch {
      return { status: 'unavailable' };
    }
  },
  correct: async (input, csrfToken) => {
    try {
      const response = await postBrowserGraphQL(
        fetcher,
        {
          document: CORRECT_EXPENSE_DOCUMENT,
          operationName: 'CorrectExpense',
          variables: { input },
        },
        csrfToken,
      );
      return await readBusinessGraphQLResponse(
        response,
        (data) => parseCorrected(data, input),
        correctCodes,
      );
    } catch {
      return { status: 'unavailable' };
    }
  },
});
