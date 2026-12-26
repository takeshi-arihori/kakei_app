import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';

/** 送る前に止まった理由。Mutationは送っていない。 */
export type NotSentReason = 'session-unavailable' | 'rate-limited';

/** 送る前に止まったMutationの結果。 */
export type NotSent =
  | Readonly<{
      /** 未認証。ログイン画面へ移す。 */ status: 'authentication-required';
    }>
  | Readonly<{
      /** CSRF Tokenを得られず、送っていない。 */ status: 'not-sent';
      /** 止まった理由。 */ reason: NotSentReason;
    }>;

/**
 * 現在SessionのCSRF Tokenを確かめてから、Mutationを1回だけ送る（#304 §3・§4）。招待取消とコード入力で共有する。
 * @param inspectSession `/auth/session`の非延長inspect。
 * @param send CSRF Tokenを受け取って送る処理。Tokenは表示・保存しない。
 * @returns 送った結果、または送る前に止まった理由。
 */
export const sendWithSession = async <Result>(
  inspectSession: () => Promise<AuthenticationResult<AuthenticationSession>>,
  send: (csrfToken: string) => Promise<Result>,
): Promise<Result | NotSent> => {
  const session = await inspectSession();
  if (session.status === 'ok') return send(session.value.csrfToken);
  if (session.status === 'required')
    return { status: 'authentication-required' };
  return {
    status: 'not-sent',
    reason:
      session.status === 'limited' ? 'rate-limited' : 'session-unavailable',
  };
};
