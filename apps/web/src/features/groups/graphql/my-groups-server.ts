import 'server-only';
import {
  sendServerGraphQL,
  type ServerGraphQLOptions,
} from '../../../shared/graphql/business-graphql-server';
import { MY_GROUPS_DOCUMENT } from './operations';
import {
  parseMyGroups,
  readGroupGraphQLResponse,
  type GroupGraphQLResult,
  type MyGroupList,
} from './group-graphql-response';

/** 一覧取得の実行条件。Testだけが差し替える。 */
export type LoadMyGroupsOptions = ServerGraphQLOptions;

/**
 * Server Componentから`myGroups`だけをAPIへServer間で送る（#304 §4）。Cookieの選別と送信は共通のServer間送信が行う。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param options 実行Modeと通信境界。
 * @returns 検査済みの一覧。Cookieなしは送信せず`authentication-required`、Cookie重複・形式不正・development以外・接続障害・契約外応答は`unavailable`。
 */
export const loadMyGroups = (
  cookieHeader: string | null,
  options: LoadMyGroupsOptions = {},
): Promise<GroupGraphQLResult<MyGroupList>> =>
  sendServerGraphQL(
    cookieHeader,
    { document: MY_GROUPS_DOCUMENT, operationName: 'MyGroups' },
    (response) => readGroupGraphQLResponse(response, parseMyGroups),
    options,
  );
