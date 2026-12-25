import 'server-only';
import {
  sendServerGraphQL,
  type ServerGraphQLOptions,
} from '../../../shared/graphql/business-graphql-server';
import {
  parseGroupOverview,
  readGroupOverviewResponse,
  type GroupOverview,
  type GroupOverviewResult,
} from './group-overview-response';
import { GROUP_OVERVIEW_DOCUMENT } from './operations';

/**
 * Server Componentから`group`だけをAPIへServer間で送る（#304 §4）。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param groupId URLの値。形式はAPIが検査し、不正なら`invalid-input`になる。
 * @param options 実行Modeと通信境界。Testだけが差し替える。
 * @returns 検査済みの概要、または失敗の分類。Cookieなしは送信せず`authentication-required`、development以外・接続障害・契約外応答は`unavailable`。
 */
export const loadGroupOverview = (
  cookieHeader: string | null,
  groupId: string,
  options: ServerGraphQLOptions = {},
): Promise<GroupOverviewResult<GroupOverview>> =>
  sendServerGraphQL(
    cookieHeader,
    {
      document: GROUP_OVERVIEW_DOCUMENT,
      operationName: 'GroupOverview',
      variables: { groupId },
    },
    (response) => readGroupOverviewResponse(response, parseGroupOverview),
    options,
  );
