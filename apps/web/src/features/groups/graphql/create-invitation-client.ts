import { postBrowserGraphQL } from '../../../shared/graphql/business-graphql-browser';
import {
  isRecord,
  readBusinessGraphQLResponse,
  type BusinessGraphQLResult,
} from '../../../shared/graphql/business-graphql-response';
import type {
  CreateInvitationFromRecipientCodeInput,
  CreateInvitationFromRecipientCodeMutation,
} from '../../../shared/graphql/generated';
import {
  groupOverviewCodes,
  parseInvitationReference,
  type GroupOverviewFailure,
} from './group-overview-response';
import { CREATE_INVITATION_DOCUMENT } from './operations';

/** コード入力の入力。結果不明の再送では、全項目を最初と同じ値にする（#331 §9）。 */
export type CreateInvitationRequest = Readonly<
  Record<'code' | 'groupId' | 'operationId', string> &
    Pick<CreateInvitationFromRecipientCodeInput, 'expectedVersion'>
>;
/** 作成した招待。宛先と`version`は返らない（#246 §2）。 */
export type CreatedInvitation =
  CreateInvitationFromRecipientCodeMutation['createInvitationFromRecipientCode'];
/**
 * コード入力の失敗の分類（#246 §3）。概要・取消の分類に、予約の超過を加える。
 * - `not-found`: コード・相手・Groupのどれが理由でも同じ。APIは区別しない。
 * - `conflict`: 概要を読んだ後にGroupの版が進んだ。コードは消費していない。
 * - `rate-limited`: 実行していない。自動で再試行せず、60秒ほど待つよう案内する（#246 §7）。
 */
export type CreateInvitationFailure = GroupOverviewFailure | 'rate-limited';

/** BrowserからOwnerのコード入力を送る能力。Cookieには触れない。 */
export interface CreateInvitationClient {
  /**
   * コードの相手を招待するMutationを1回送る。コードはPOST本文にだけ入れる。
   * @param request コード入力の入力。Log・例外へ出さない。
   * @param csrfToken `/auth/session`が返したSession束縛のCSRF Token。表示・保存しない。
   * @returns 作成した招待のID、または失敗の分類。通信断・契約外・要求と違うGroupの応答は`unavailable`。
   */
  createInvitation(
    request: CreateInvitationRequest,
    csrfToken: string,
  ): Promise<BusinessGraphQLResult<CreatedInvitation, CreateInvitationFailure>>;
}

const codes: Readonly<Record<string, CreateInvitationFailure>> = {
  ...groupOverviewCodes,
  RATE_LIMITED: 'rate-limited',
};

/**
 * Browserが付けるOrigin・Cookieをそのまま使う、同一Origin`/graphql`のClientを作る（#304 §4）。
 * @param fetcher 通信境界。既定はBrowserの`fetch`、Testだけが差し替える。
 * @returns 入力値と例外の診断を外へ出さないコード入力Client。
 */
export const createInvitationClient = (
  fetcher: typeof fetch = fetch,
): CreateInvitationClient => ({
  createInvitation: async (request, csrfToken) => {
    try {
      const response = await postBrowserGraphQL(
        fetcher,
        {
          document: CREATE_INVITATION_DOCUMENT,
          operationName: 'CreateInvitationFromRecipientCode',
          variables: { input: request },
        },
        csrfToken,
      );
      return await readBusinessGraphQLResponse(
        response,
        (data) => {
          const created = isRecord(data)
            ? parseInvitationReference(data.createInvitationFromRecipientCode)
            : undefined;
          return created?.groupId === request.groupId ? created : undefined;
        },
        codes,
      );
    } catch {
      return { status: 'unavailable' };
    }
  },
});
