import { postBrowserGraphQL } from '../../../shared/graphql/business-graphql-browser';
import {
  isRecord,
  isUuidV4,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  CancelExpenseInput,
  CancelExpenseMutation,
} from '../../../shared/graphql/generated';
import { CANCEL_EXPENSE_DOCUMENT } from './operations';

/** 取り消した支出。 */
export type CancelledExpense = CancelExpenseMutation['cancelExpense'];

/**
 * 取消の失敗の分類（ADR `manual-expense-correction-and-cancellation` §6）。
 * - `authentication-required`: 未認証。
 * - `not-found`: 見られない、活動中でない、または取り消せない。APIは理由を区別しない。
 * - `conflict`: 画面が見ていた版から先に変わっている。取消済みを含む。
 * - `rejected`: 本人性・Origin・CSRF・入力の条件・操作IDの不一致で、実行されなかった。利用者にできることは同じなので分けない。
 */
export type CancelExpenseFailure =
  'authentication-required' | 'not-found' | 'conflict' | 'rejected';

/** 取消の操作がBrowserから送る能力。Cookieには触れない。 */
export interface ExpenseCancellationClient {
  /**
   * 支出を取り消すMutationを1回送る。
   * @param input 取消の入力。結果不明の再送では、全項目を最初と同じ値にする。Log・例外へ出さない。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。表示・保存しない。
   * @returns 取り消した支出、または失敗の分類。通信断と契約外の応答は、結果不明の`unavailable`。
   */
  cancel(
    input: CancelExpenseInput,
    csrfToken: string,
  ): Promise<BusinessGraphQLResult<CancelledExpense, CancelExpenseFailure>>;
}

const codes: Readonly<Record<string, CancelExpenseFailure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  NOT_FOUND: 'not-found',
  CONFLICT: 'conflict',
  REQUEST_REJECTED: 'rejected',
  INVALID_REQUEST: 'rejected',
  INVALID_INPUT: 'rejected',
  OPERATION_MISMATCH: 'rejected',
};

/** 別の支出が取り消されたという応答は、この支出の成功にしない。 */
const parseCancelled = (
  data: unknown,
  input: CancelExpenseInput,
): CancelledExpense | undefined => {
  if (!isRecord(data) || !isRecord(data.cancelExpense)) return undefined;
  const { expenseId } = data.cancelExpense;
  return isUuidV4(expenseId) && expenseId === input.expenseId
    ? { expenseId }
    : undefined;
};

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 入力値と例外の診断を外へ出さない取消のClient。
 */
export const createExpenseCancellationClient = (
  fetcher: typeof fetch = fetch,
): ExpenseCancellationClient => ({
  cancel: async (input, csrfToken) => {
    try {
      const response = await postBrowserGraphQL(
        fetcher,
        {
          document: CANCEL_EXPENSE_DOCUMENT,
          operationName: 'CancelExpense',
          variables: { input },
        },
        csrfToken,
      );
      return await readBusinessGraphQLResponse(
        response,
        (data) => parseCancelled(data, input),
        codes,
      );
    } catch {
      return { status: 'unavailable' };
    }
  },
});
