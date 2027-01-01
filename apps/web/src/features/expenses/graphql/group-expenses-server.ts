import 'server-only';
import {
  isUuidV4,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import {
  sendServerGraphQL,
  type ServerGraphQLOptions,
} from '../../../shared/graphql/business-graphql-server';
import {
  parseExpenseGroup,
  parseGroupExpense,
  parseGroupExpenses,
  type ExpenseGroup,
  type GroupExpenseDetail,
  type GroupExpenseList,
} from './group-expenses-response';
import {
  EXPENSE_GROUP_DOCUMENT,
  GROUP_EXPENSE_DOCUMENT,
  GROUP_EXPENSES_DOCUMENT,
} from './operations';

/** 支出一覧の画面に出す値。 */
export type GroupExpensesPageData = Readonly<{
  /** 1ページの支出。 */ list: GroupExpenseList;
  /** 支出を読んだ後に確かめた、Groupの状態と参加者。 */ group: ExpenseGroup;
}>;

/** 支出の詳細の画面に出す値。 */
export type GroupExpensePageData = Readonly<{
  /** 現在の内容と変更の履歴。 */ detail: GroupExpenseDetail;
  /** 支出を読んだ後に確かめた、Groupの状態と参加者。 */ group: ExpenseGroup;
}>;

/**
 * 画面が扱い方を変える失敗の分類。
 * - `authentication-required`: ログイン導線へ移す。
 * - `not-found`: 見られないGroup、またはそのGroupにない支出。不在・権限外・ID形式不正を区別しない。
 * - `invalid-position`: `after`が形式違反か、見られるGroupの支出でない。形式はGroupより先に検査されるので、Groupを見られる証拠にはならない。
 */
export type GroupExpensesFailure =
  'authentication-required' | 'not-found' | 'invalid-position';

/** 公開Error codeの対応表。`INVALID_INPUT`はAPIが違反の項目を示さないので、送った値から決めて渡す。 */
const codesFor = (
  invalidInput: GroupExpensesFailure,
): Readonly<Record<string, GroupExpensesFailure>> => ({
  AUTHENTICATION_REQUIRED: 'authentication-required',
  NOT_FOUND: 'not-found',
  INVALID_INPUT: invalidInput,
});

/**
 * Server Componentから、支出の画面が使うGroupの状態と参加者を読む（#304 §4）。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param groupId URLの値。形式の検査と認可はAPIが行う。
 * @param options 実行Modeと通信境界。Testだけが差し替える。
 * @returns 検査済みの値、または失敗の分類。ID形式の違反は`not-found`と区別しない。
 */
export const loadExpenseGroup = (
  cookieHeader: string | null,
  groupId: string,
  options: ServerGraphQLOptions = {},
): Promise<BusinessGraphQLResult<ExpenseGroup, GroupExpensesFailure>> =>
  sendServerGraphQL(
    cookieHeader,
    {
      document: EXPENSE_GROUP_DOCUMENT,
      operationName: 'ExpenseGroup',
      variables: { groupId },
    },
    (response) =>
      readBusinessGraphQLResponse(
        response,
        parseExpenseGroup,
        codesFor('not-found'),
      ),
    options,
  );

/**
 * Server Componentから、支出の1ページと、参加者を見分けるためのGroupの情報を読む（#304 §4）。
 * 支出を先に読む。逆の順や同時では、間に参加した人の支出を「退出済み」と誤って示しうる。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param groupId URLの値。形式の検査と認可はAPIが行う。
 * @param after 前のページの最後の支出ID。先頭から読むときはundefined。
 * @param options 実行Modeと通信境界。Testだけが差し替える。
 * @returns 両方の検査済みの値、または失敗の分類。片方だけでは返さない。障害・契約外の応答は`unavailable`。
 */
export const loadGroupExpenses = async (
  cookieHeader: string | null,
  groupId: string,
  after: string | undefined,
  options: ServerGraphQLOptions = {},
): Promise<
  BusinessGraphQLResult<GroupExpensesPageData, GroupExpensesFailure>
> => {
  const list = await sendServerGraphQL(
    cookieHeader,
    {
      document: GROUP_EXPENSES_DOCUMENT,
      operationName: 'GroupExpenses',
      variables: { groupId, after },
    },
    (response) =>
      readBusinessGraphQLResponse(
        response,
        parseGroupExpenses,
        // Group IDの形式違反を、位置の誤りと案内しない。
        codesFor(
          after !== undefined && isUuidV4(groupId)
            ? 'invalid-position'
            : 'not-found',
        ),
      ),
    options,
  );
  if (list.status !== 'ok') return list;
  const group = await loadExpenseGroup(cookieHeader, groupId, options);
  return group.status === 'ok'
    ? { status: 'ok', value: { list: list.value, group: group.value } }
    : group;
};

/**
 * Server Componentから、支出1件の内容と履歴、参加者を見分けるためのGroupの情報を読む（#304 §4）。
 * 支出を先に読む理由は`loadGroupExpenses`と同じ。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param groupId URLの値。形式の検査と認可はAPIが行う。
 * @param expenseId URLの値。形式と、そのGroupの支出かの検査はAPIが行う。
 * @param options 実行Modeと通信境界。Testだけが差し替える。
 * @returns 両方の検査済みの値、または失敗の分類。片方だけでは返さない。見られないGroup、そのGroupにない支出、IDの形式違反は`not-found`で区別しない。別の支出が返った場合を含む契約外の応答と障害は`unavailable`。
 */
export const loadGroupExpense = async (
  cookieHeader: string | null,
  groupId: string,
  expenseId: string,
  options: ServerGraphQLOptions = {},
): Promise<
  BusinessGraphQLResult<GroupExpensePageData, GroupExpensesFailure>
> => {
  const detail = await sendServerGraphQL(
    cookieHeader,
    {
      document: GROUP_EXPENSE_DOCUMENT,
      operationName: 'GroupExpense',
      variables: { groupId, expenseId },
    },
    (response) =>
      readBusinessGraphQLResponse(
        response,
        (data) => {
          const parsed = parseGroupExpense(data);
          return parsed?.expense.expenseId === expenseId ? parsed : undefined;
        },
        codesFor('not-found'),
      ),
    options,
  );
  if (detail.status !== 'ok') return detail;
  const group = await loadExpenseGroup(cookieHeader, groupId, options);
  return group.status === 'ok'
    ? { status: 'ok', value: { detail: detail.value, group: group.value } }
    : group;
};
