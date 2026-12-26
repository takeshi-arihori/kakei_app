import 'server-only';
import {
  sendServerGraphQL,
  type ServerGraphQLOptions,
} from '../../../shared/graphql/business-graphql-server';
import { MY_PENDING_INVITATIONS_DOCUMENT } from './operations';
import {
  parseMyPendingInvitations,
  readPendingInvitationResponse,
  type MyPendingInvitationList,
  type PendingInvitationResult,
} from './pending-invitation-response';

/**
 * Server Componentから`myPendingInvitations`だけをAPIへServer間で送り、画面の初期状態にする（#304 §4）。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param options 実行Modeと通信境界。Testだけが差し替える。
 * @returns 検査済みの一覧、または失敗の分類。Cookieなしは送信せず`authentication-required`、Production・接続障害・契約外応答は`unavailable`。
 */
export const loadMyPendingInvitations = (
  cookieHeader: string | null,
  options: ServerGraphQLOptions = {},
): Promise<PendingInvitationResult<MyPendingInvitationList>> =>
  sendServerGraphQL(
    cookieHeader,
    {
      document: MY_PENDING_INVITATIONS_DOCUMENT,
      operationName: 'MyPendingInvitations',
    },
    (response) =>
      readPendingInvitationResponse(response, parseMyPendingInvitations),
    options,
  );
