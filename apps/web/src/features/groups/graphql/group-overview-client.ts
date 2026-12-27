import type { CancelInvitationInput } from '../../../shared/graphql/generated';
import { postBrowserGraphQL } from '../../../shared/graphql/business-graphql-browser';
import {
  parseCancelInvitation,
  parseGroupOverview,
  readGroupOverviewResponse,
  type CanceledInvitation,
  type GroupOverview,
  type GroupOverviewResult,
} from './group-overview-response';
import {
  CANCEL_INVITATION_DOCUMENT,
  GROUP_OVERVIEW_DOCUMENT,
} from './operations';

/** 取消の入力。結果不明の再送では、`expectedVersion`を含む全項目を最初と同じ値にする（#331 §9）。 */
export type CancelInvitationRequest = Readonly<
  Record<'groupId' | 'invitationId' | 'operationId', string> &
    Pick<CancelInvitationInput, 'expectedVersion'>
>;

/** BrowserからGroup概要の取り直しと招待取消を送る能力。Cookieには触れない。 */
export interface GroupOverviewClient {
  /**
   * 概要を取り直す（Query。CSRF Tokenは不要）。
   * @param groupId 表示中のGroup。
   * @returns 検査済みの概要、または失敗の分類。
   */
  load(groupId: string): Promise<GroupOverviewResult<GroupOverview>>;
  /**
   * 招待を取り消すMutationを1回送る。
   * @param request 取消の入力。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。表示・保存しない。
   * @returns 取り消したID、または失敗の分類。通信断・契約外・要求と違うIDの応答は`unavailable`。
   */
  cancelInvitation(
    request: CancelInvitationRequest,
    csrfToken: string,
  ): Promise<GroupOverviewResult<CanceledInvitation>>;
}

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 例外の診断を外へ出さないGroup概要Client。
 */
export const createGroupOverviewClient = (
  fetcher: typeof fetch = fetch,
): GroupOverviewClient => ({
  load: async (groupId) => {
    try {
      const response = await postBrowserGraphQL(fetcher, {
        document: GROUP_OVERVIEW_DOCUMENT,
        operationName: 'GroupOverview',
        variables: { groupId },
      });
      return await readGroupOverviewResponse(response, parseGroupOverview);
    } catch {
      return { status: 'unavailable' };
    }
  },
  cancelInvitation: async (request, csrfToken) => {
    try {
      const response = await postBrowserGraphQL(
        fetcher,
        {
          document: CANCEL_INVITATION_DOCUMENT,
          operationName: 'CancelInvitation',
          variables: { input: request },
        },
        csrfToken,
      );
      return await readGroupOverviewResponse(response, (data) => {
        const canceled = parseCancelInvitation(data);
        return canceled?.groupId === request.groupId &&
          canceled.invitationId === request.invitationId
          ? canceled
          : undefined;
      });
    } catch {
      return { status: 'unavailable' };
    }
  },
});
