import { SessionCredential } from '../../shared/application/authentication/session-credential.js';
import {
  isCanonicalCsrfToken,
  type ExecutingOperation,
} from './authenticated-operation.js';
import {
  PublicGraphQLError,
  type PublicGraphQLErrorCode,
} from './public-graphql-error.js';

/** 専用leaseが返す、操作に共通の型付き結果。入口が公開Errorへ写像する。 */
export type SessionBoundRejection =
  | {
      /** 有効なSessionがない（失効、期限切れ、Actor無効等）。`AUTHENTICATION_REQUIRED`にする。 */
      readonly status: 'unauthenticated';
    }
  | {
      /** lease障害・commit結果不明・予約障害。原因を区別せず`SERVICE_UNAVAILABLE`にする。 */
      readonly status: 'unavailable';
    }
  | {
      /** 専用lease内でSession束縛CSRFと一致しなかった。業務を実行していない。 */
      readonly status: 'csrf-rejected';
    }
  | {
      /** 招待Rateの予算超過。業務を実行しておらず、待ち時間を返さない。 */
      readonly status: 'rate-limited';
    };

const rejections: Readonly<
  Record<SessionBoundRejection['status'], PublicGraphQLErrorCode>
> = Object.freeze({
  unauthenticated: 'AUTHENTICATION_REQUIRED',
  // 障害・結果不明・lease内の想定外を区別しない。
  unavailable: 'SERVICE_UNAVAILABLE',
  // 専用lease内のSession束縛CSRFとの不一致（実行前の403とは別、HTTP 200）。
  'csrf-rejected': 'REQUEST_REJECTED',
  // 待ち時間を返さない（ADR recipient-invitation-public-contract §7）。
  'rate-limited': 'RATE_LIMITED',
});

/**
 * 招待コードの専用lease（共有認証の`RecipientCodeSessionPort`等）を使う操作の入口（ADR §1）。
 * `AuthenticatedOperation`の入れ子にしない。
 */
export interface SessionBoundOperation {
  /**
   * Session CookieとCSRF Tokenからcredential handleを作り、専用leaseを呼ぶ処理へ渡す。
   * handleの中身は開かない（開けるのは専用lease Adapterだけ）。CSRFの照合・予約・本人性の確認は専用leaseが行う。
   * @param info 実行中Operationの種別を持つResolver info。MutationだけCSRF Tokenをhandleへ入れる。
   * @param work handleを受け取り、専用leaseの型付き結果を返す処理。
   * @returns 操作固有の結果。共通の結果（`SessionBoundRejection`）は返さない。
   * @throws PublicGraphQLError（能力未注入、Cookieなし・形式不正、共通の結果、想定外の例外）。
   */
  run<R extends { readonly status: string }>(
    info: ExecutingOperation,
    work: (credential: SessionCredential) => Promise<R>,
  ): Promise<Exclude<R, SessionBoundRejection>>;
}

/**
 * Request単位の専用lease入口を作る。秘密値はclosureに閉じ込め、Contextのfieldにしない。
 * @param options GraphQLの本人性能力が注入されているかと、Requestから選択した未検証値。
 * @returns Resolverが使う入口。能力未注入なら常にSERVICE_UNAVAILABLE。
 */
export const createSessionBoundOperation = (
  options: Readonly<{
    /** GraphQLの本人性能力が注入されているか。falseなら専用leaseを呼ばず封鎖する。 */
    enabled: boolean;
    /** 固定名Cookieから選んだ未検証のSession秘密値。形式はhandleの作成時に検査する。 */
    sessionSecret: string | undefined;
    /** `X-CSRF-Token`の未検証値。Mutationのときだけhandleへ入れる。 */
    csrfToken: string | null;
  }>,
): SessionBoundOperation => ({
  async run<R extends { readonly status: string }>(
    info: ExecutingOperation,
    work: (credential: SessionCredential) => Promise<R>,
  ): Promise<Exclude<R, SessionBoundRejection>> {
    const { enabled, sessionSecret, csrfToken } = options;
    const kind = info.operation.operation;
    if (!enabled || (kind !== 'query' && kind !== 'mutation'))
      throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
    const mutation = kind === 'mutation';
    // 入口で実行前に拒否済みだが、Tokenの形式不正をCookieの不正と取り違えないよう先に見る。
    if (mutation && !isCanonicalCsrfToken(csrfToken))
      throw new PublicGraphQLError('REQUEST_REJECTED');
    // Query（状態確認）はCSRFを照合しないので、Headerがあってもhandleへ入れない。
    const credential = mutation
      ? SessionCredential.parse(sessionSecret, csrfToken)
      : SessionCredential.parse(sessionSecret);
    if (credential === null)
      throw new PublicGraphQLError('AUTHENTICATION_REQUIRED');
    let result: R;
    try {
      result = await work(credential);
    } catch (error) {
      // 予期しない例外は原因を外へ出さない。
      if (error instanceof PublicGraphQLError) throw error;
      throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
    }
    if (
      typeof result !== 'object' ||
      result === null ||
      typeof result.status !== 'string'
    )
      throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
    if (Object.hasOwn(rejections, result.status))
      throw new PublicGraphQLError(
        rejections[result.status as SessionBoundRejection['status']],
      );
    return result as Exclude<R, SessionBoundRejection>;
  },
});
