import type { RecipientCodeSessionPort } from '../../shared/application/authentication/recipient-code-ports.js';
import type { GraphQLContext } from './authenticated-operation.js';
import {
  RecipientCodeRevokeStatus,
  RecipientCodeState,
  type IssueRecipientCodeResult,
  type MutationResolvers,
  type QueryResolvers,
  type RecipientCodeStatus,
} from './generated/resolvers.js';
import { PublicGraphQLError } from './public-graphql-error.js';

type Sessions = Pick<RecipientCodeSessionPort, 'issue' | 'revoke' | 'inspect'>;
type Result<K extends keyof Sessions> = Awaited<ReturnType<Sessions[K]>>;

/** Compositionが注入する、共有認証の招待コード能力（ADR recipient-invitation-public-contract §1）。 */
export interface RecipientCodeGraphQLPorts {
  /** 専用leaseで本人性・CSRF・予約を確かめるPort。GraphQLはhandleを渡すだけ。 */
  readonly sessions: Sessions;
  /** Lock後の判断点に使うServer Clock。Client値を使わない。 */
  readonly clock: Parameters<Sessions['inspect']>[1];
}

/** 招待コードの3操作のResolver。 */
export interface RecipientCodeResolvers {
  /** 状態確認（`myRecipientCode`）。idleを延長しない`inspect`の専用leaseを使う。 */
  readonly Query: Required<
    Pick<QueryResolvers<GraphQLContext>, 'myRecipientCode'>
  >;
  /** 発行・取消。`activity`の専用lease内でCSRFを照合してから実行される。 */
  readonly Mutation: Required<
    Pick<
      MutationResolvers<GraphQLContext>,
      'issueRecipientCode' | 'revokeRecipientCode'
    >
  >;
}

const unavailable = () => new PublicGraphQLError('SERVICE_UNAVAILABLE');

const canonicalUuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** RFC 3339の4桁の年に収まる上限（10000-01-01T00:00:00.000Z）。 */
const rfc3339Limit = 253_402_300_800_000;
/**
 * epoch millisecondsをRFC 3339 UTC（ミリ秒）にする（ADR §2、#305と同じ表記）。
 * @param value 共有認証が返した時刻。
 * @returns `YYYY-MM-DDTHH:mm:ss.sssZ`。
 * @throws PublicGraphQLError 安全整数でない、負、4桁の年を超える値。
 */
const toUtc = (value: number): string => {
  if (!Number.isSafeInteger(value) || value < 0 || value >= rfc3339Limit)
    throw unavailable();
  return new Date(value).toISOString();
};

type RecipientCodeStatusValue = Extract<
  Result<'inspect'>,
  { status: 'found' }
>['code'];

const states: Readonly<
  Record<RecipientCodeStatusValue['state'], RecipientCodeState>
> = Object.freeze({
  issued: RecipientCodeState.Issued,
  consumed: RecipientCodeState.Consumed,
  replaced: RecipientCodeState.Replaced,
  revoked: RecipientCodeState.Revoked,
  expired: RecipientCodeState.Expired,
});

/**
 * 状態確認の結果を公開形へ写像する。`CONSUMED`は「Ownerが入力済み」の案内に使い、相手を返さない。
 * @throws PublicGraphQLError 写像表にない状態、写像できない時刻。
 */
const toStatus = (code: RecipientCodeStatusValue): RecipientCodeStatus => {
  if (!Object.hasOwn(states, code.state)) throw unavailable();
  return {
    codeId: code.codeId,
    state: states[code.state],
    expiresAt: toUtc(code.expiresAt),
  };
};

const urlSafe = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/**
 * 発行の成功だけで原値を返す（R1）。32 byteのCopyを応答の文字列へ写したら0で消す。
 * @throws PublicGraphQLError 正規形にならない値。
 */
const toIssued = (
  issued: Extract<Result<'issue'>, { status: 'issued' }>,
): IssueRecipientCodeResult => {
  const bytes = issued.code.copyBytes();
  try {
    const code = Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).toString('base64url');
    if (!urlSafe.test(code)) throw unavailable();
    return {
      code,
      codeId: issued.codeId,
      expiresAt: toUtc(issued.expiresAt),
    };
  } finally {
    bytes.fill(0);
  }
};

const revokeStatuses: Readonly<
  Record<'revoked' | 'already-inactive', RecipientCodeRevokeStatus>
> = Object.freeze({
  revoked: RecipientCodeRevokeStatus.Revoked,
  'already-inactive': RecipientCodeRevokeStatus.AlreadyInactive,
});

/**
 * 共有認証の招待コード3操作を公開する（ADR §1・§2・§3）。本人性・CSRF・予約は専用leaseに委ね、
 * ここでは入力の形式検査と、操作固有の結果の写像だけを行う。共通の結果は`SessionBoundOperation`が写像する。
 * @param ports Compositionが注入する能力。未注入なら3 fieldとも専用leaseを呼ばずSERVICE_UNAVAILABLE。
 * @returns `Query.myRecipientCode`、`Mutation.issueRecipientCode`、`Mutation.revokeRecipientCode`。
 */
export const createRecipientCodeResolvers = (
  ports: RecipientCodeGraphQLPorts | undefined,
): RecipientCodeResolvers => ({
  Query: {
    myRecipientCode: async (_parent, _args, context, info) => {
      if (ports === undefined) throw unavailable();
      const result = await context.sessionBound.run(info, (credential) =>
        ports.sessions.inspect(credential, ports.clock),
      );
      if (result.status === 'no-code') return null;
      if (result.status === 'found') return toStatus(result.code);
      throw unavailable();
    },
  },
  Mutation: {
    issueRecipientCode: async (_parent, _args, context, info) => {
      if (ports === undefined) throw unavailable();
      const result = await context.sessionBound.run(info, (credential) =>
        ports.sessions.issue(credential, ports.clock),
      );
      if (result.status === 'issued') return toIssued(result);
      throw unavailable();
    },
    revokeRecipientCode: async (_parent, { input }, context, info) => {
      if (ports === undefined) throw unavailable();
      // 形式は公開情報なので、未認証でもleaseより前に拒否する（ADR §2）。
      if (!canonicalUuidV4.test(input.codeId))
        throw new PublicGraphQLError('INVALID_INPUT');
      const result = await context.sessionBound.run(info, (credential) =>
        ports.sessions.revoke(credential, input.codeId, ports.clock),
      );
      // 他人のcodeId・不在・終端・清掃済みは`already-inactive`で区別しない。
      // `unavailable-to-actor`は取消の公開codeにNOT_FOUNDがないため障害として返す。
      if (Object.hasOwn(revokeStatuses, result.status))
        return {
          status: revokeStatuses[result.status as keyof typeof revokeStatuses],
        };
      throw unavailable();
    },
  },
});
