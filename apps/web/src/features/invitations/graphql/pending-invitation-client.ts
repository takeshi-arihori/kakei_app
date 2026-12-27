import { postBrowserGraphQL } from '../../../shared/graphql/business-graphql-browser';
import type { AcceptInvitationInput } from '../../../shared/graphql/generated';
import {
  ACCEPT_INVITATION_DOCUMENT,
  MY_PENDING_INVITATIONS_DOCUMENT,
} from './operations';
import {
  parseAcceptInvitation,
  parseMyPendingInvitations,
  readPendingInvitationResponse,
  type AcceptedInvitation,
  type MyPendingInvitationList,
  type PendingInvitationResult,
} from './pending-invitation-response';

/** 受諾の入力。結果不明の再送では、全項目を最初と同じ値にする（#246 §9）。 */
export type AcceptInvitationRequest = Readonly<
  Record<'groupId' | 'invitationId' | 'operationId', string> &
    Pick<AcceptInvitationInput, 'expectedVersion'>
>;

/** Browserから本人Pending一覧と受諾を送る能力。Cookieには触れない。 */
export interface PendingInvitationClient {
  /**
   * 自分宛ての招待を取り直す（Query。CSRF Tokenは不要）。
   * @returns 検査済みの一覧、または失敗の分類。
   */
  load(): Promise<PendingInvitationResult<MyPendingInvitationList>>;
  /**
   * 招待を受諾するMutationを1回送る。
   * @param request 受諾の入力。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。表示・保存しない。
   * @returns 参加したGroup、または失敗の分類。通信断・契約外・要求と違うGroupの応答は`unavailable`。
   */
  accept(
    request: AcceptInvitationRequest,
    csrfToken: string,
  ): Promise<PendingInvitationResult<AcceptedInvitation>>;
}

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 例外の診断を外へ出さない一覧・受諾のClient。
 */
export const createPendingInvitationClient = (
  fetcher: typeof fetch = fetch,
): PendingInvitationClient => ({
  load: async () => {
    try {
      const response = await postBrowserGraphQL(fetcher, {
        document: MY_PENDING_INVITATIONS_DOCUMENT,
        operationName: 'MyPendingInvitations',
      });
      return await readPendingInvitationResponse(
        response,
        parseMyPendingInvitations,
      );
    } catch {
      return { status: 'unavailable' };
    }
  },
  accept: async (request, csrfToken) => {
    try {
      const response = await postBrowserGraphQL(
        fetcher,
        {
          document: ACCEPT_INVITATION_DOCUMENT,
          operationName: 'AcceptInvitation',
          variables: { input: request },
        },
        csrfToken,
      );
      return await readPendingInvitationResponse(response, (data) => {
        const accepted = parseAcceptInvitation(data);
        return accepted?.groupId === request.groupId ? accepted : undefined;
      });
    } catch {
      return { status: 'unavailable' };
    }
  },
});
