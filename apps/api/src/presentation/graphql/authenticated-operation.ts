import type { AuthenticationHttpSecurity } from '../../shared/application/authentication/authentication-http-ports.js';
import type { GoogleAuthenticationService } from '../../shared/application/authentication/google-authentication-service.js';
import type {
  InvitationRate,
  InvitationRateDecision,
  InvitationRateOperation,
} from '../../shared/application/authentication/invitation-rate-ports.js';
import {
  PublicGraphQLError,
  type PublicGraphQLErrorCode,
} from './public-graphql-error.js';
import type { SessionBoundOperation } from './session-bound-operation.js';

/** 業務GraphQLが使う認証能力。lease取得だけに限定する。 */
export type GraphQLAuthenticationService = Pick<
  GoogleAuthenticationService,
  'withAuthenticatedActor'
>;

/** Context Resolverへ渡す本人性。秘密値・CSRF・期限を含めない。 */
export interface AuthenticatedActorReference {
  /** Server保存Sessionから導出したActor。Client値ではない。 */
  readonly actorSubject: string;
}

/** 実行中のOperation種別だけを読む、GraphQLResolveInfoの部分型。 */
export interface ExecutingOperation {
  /** graphql-jsが実行中のOperation。 */
  readonly operation: { readonly operation: string };
}

/**
 * `AuthenticatedOperation`で予約できる招待操作（ADR recipient-invitation-public-contract §7）。
 * 招待コードの3操作とコード入力は専用lease内で予約するので含めない。
 */
export type AuthenticatedRateOperation = Extract<
  InvitationRateOperation,
  'pending-invitation-list' | 'invitation-accept'
>;

/** Resolver Contextに置く、業務Operation単位の認証能力。 */
export interface AuthenticatedOperation {
  /**
   * 認証lease（activity）を開き、その内側で業務処理を実行する。
   * Mutationはlease内でSession束縛CSRFを照合してから実行する。
   * 予約を指定した操作は、CSRF照合の直後・業務の前に招待Rateを1回予約する。
   * @param info 実行中Operationの種別を持つResolver info。
   * @param work 本人の業務処理。業務Transactionはこの中でcommitする。
   * @param reservation 予約する招待操作。省略した業務は予約しない。
   * @returns 認証commit後の業務結果。
   * @throws PublicGraphQLError（本人性なし、CSRF不一致、予算超過、業務の公開Error、結果不明）。
   */
  run<T>(
    info: ExecutingOperation,
    work: (actor: AuthenticatedActorReference) => Promise<T>,
    reservation?: AuthenticatedRateOperation,
  ): Promise<T>;
}

/** Context Resolverが参照できるGraphQL Context。秘密値を持たない。 */
export interface GraphQLContext {
  /** 業務Operation単位で認証leaseを開く能力。 */
  readonly authenticated: AuthenticatedOperation;
  /** 招待コードの専用leaseへcredential handleを渡す能力（ADR §1）。 */
  readonly sessionBound: SessionBoundOperation;
}

const csrfFormat = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/**
 * CSRF Header値がSessionの発行形式か。lease前の拒否に使う。
 * @param value Header値または不在。
 * @returns canonical形式ならtrue。
 */
export const isCanonicalCsrfToken = (value: string | null): value is string =>
  value !== null && csrfFormat.test(value);

/** CSRF不一致・予約の拒否で認証をrollbackさせるための内部印。外へ出さない。 */
class LeaseAbort extends Error {}

/**
 * Request単位の認証能力を作る。秘密値はclosureに閉じ込め、Contextのfieldにしない。
 * @param options 注入された能力とRequestから選択した未検証値。
 * @returns Resolverが使う認証能力。能力未注入なら常にSERVICE_UNAVAILABLE。
 */
export const createAuthenticatedOperation = (
  options: Readonly<{
    service?: GraphQLAuthenticationService;
    security?: Pick<AuthenticationHttpSecurity, 'equalSecrets'>;
    /** 招待の一覧・受諾の予算。認証leaseが接続を保持したまま予約するので、認証と別のPoolを使う。 */
    rate?: InvitationRate;
    sessionSecret: string | undefined;
    csrfToken: string | null;
  }>,
): AuthenticatedOperation => ({
  async run(info, work, reservation) {
    const { service, security, rate, sessionSecret, csrfToken } = options;
    const kind = info.operation.operation;
    if (
      !service ||
      !security ||
      (kind !== 'query' && kind !== 'mutation') ||
      // 予約できない構成で予算を素通りさせない（無制限にfallbackしない）。
      (reservation !== undefined && !rate)
    )
      throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
    const mutation = kind === 'mutation';
    if (mutation && !isCanonicalCsrfToken(csrfToken))
      throw new PublicGraphQLError('REQUEST_REJECTED');
    let outcome:
      | { readonly ok: true; readonly value: Awaited<ReturnType<typeof work>> }
      | { readonly ok: false; readonly error: PublicGraphQLError }
      | undefined;
    let rejection: PublicGraphQLErrorCode | undefined;
    const result = await service.withAuthenticatedActor(
      sessionSecret,
      'activity',
      async (actor, scope) => {
        if (mutation && !security.equalSecrets(actor.csrf, csrfToken!)) {
          rejection = 'REQUEST_REJECTED';
          // 不一致のRequestでidleを延長しない。予約もしない（他サイトから本人の予算を減らさせない）。
          throw new LeaseAbort();
        }
        if (reservation !== undefined) {
          // 接続の取得順は「認証→Rate→業務」。予約は別接続で独立にcommitし、後の拒否で戻さない。
          let decision: InvitationRateDecision | undefined;
          try {
            decision = await rate!.reserve(reservation, actor.actorSubject);
          } catch {
            // 予約の障害は予約したと主張しない。原因は外へ出さない。
            decision = undefined;
          }
          if (decision?.status !== 'allowed') {
            rejection =
              decision?.status === 'limited'
                ? 'RATE_LIMITED'
                : 'SERVICE_UNAVAILABLE';
            // 業務を実行していないので、idleを延長せずAuditも書かない（専用leaseの超過と同じ扱い）。
            throw new LeaseAbort();
          }
        }
        try {
          outcome = {
            ok: true,
            value: await work(
              Object.freeze({ actorSubject: actor.actorSubject }),
            ),
          };
        } catch (error) {
          // 予期しない例外は認証もrollbackし、原因を外へ出さない。
          if (!(error instanceof PublicGraphQLError)) throw error;
          outcome = { ok: false, error };
        }
        // 認証Scopeへは固定本文だけを渡し、業務値はcommit後に返す。
        return scope.serialize({});
      },
    );
    if (result.status === 'unauthenticated')
      throw new PublicGraphQLError('AUTHENTICATION_REQUIRED');
    // 照合不一致・予約の拒否のrollbackはunavailableで返るが、結果不明ではない。
    if (rejection !== undefined) throw new PublicGraphQLError(rejection);
    if (result.status !== 'authenticated' || outcome === undefined)
      throw new PublicGraphQLError('SERVICE_UNAVAILABLE');
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  },
});
