import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecipientCodeSecret } from '../../shared/application/authentication/recipient-code-input.js';
import type { RecipientCodeSessionPort } from '../../shared/application/authentication/recipient-code-ports.js';
import {
  isSessionCredential,
  openSessionCredential,
  type SessionCredential,
} from '../../shared/application/authentication/session-credential.js';
import type { GraphQLAuthenticationService } from './authenticated-operation.js';
import { PUBLIC_ROOT_FIELDS, createGraphQLEntry } from './graphql-entry.js';
import { PublicGraphQLError } from './public-graphql-error.js';
import type { RecipientCodeGraphQLPorts } from './recipient-code-resolvers.js';
import { createGraphQLSchema } from './schema.js';

const origin = 'http://localhost:3000';
const cookieName = 'kakei_dev_auth_session';
const secret = (n: number) => Buffer.alloc(32, n).toString('base64url');
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const codeId = '5b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
// 2026-12-13T01:02:03.004Z
const expiresAt = Date.UTC(2026, 11, 13, 1, 2, 3, 4);
const expiresAtText = '2026-12-13T01:02:03.004Z';
const clock = { now: () => expiresAt - 600_000 };

type PublicCode = ConstructorParameters<typeof PublicGraphQLError>[0];

const inspect = vi.fn<RecipientCodeSessionPort['inspect']>();
const issue = vi.fn<RecipientCodeSessionPort['issue']>();
const revoke = vi.fn<RecipientCodeSessionPort['revoke']>();
const ports: RecipientCodeGraphQLPorts = {
  sessions: { inspect, issue, revoke },
  clock,
};

afterEach(() => {
  inspect.mockReset();
  issue.mockReset();
  revoke.mockReset();
});

const setup = (
  options: {
    ports?: RecipientCodeGraphQLPorts | null;
    capability?: boolean;
  } = {},
) => {
  // コード3操作は専用leaseだけを使い、共通の認証leaseを入れ子にしない。
  const lease = vi.fn();
  const withAuthenticatedActor: GraphQLAuthenticationService['withAuthenticatedActor'] =
    (...args) => {
      lease(...args);
      return Promise.resolve({ status: 'unavailable' });
    };
  const handler = createGraphQLEntry({
    schema: createGraphQLSchema(
      options.ports === null ? {} : { recipientCodes: options.ports ?? ports },
    ),
    publicRootFields: PUBLIC_ROOT_FIELDS,
    capability:
      options.capability === false
        ? undefined
        : {
            origin,
            profile: 'local-development',
            service: { withAuthenticatedActor },
            security: {
              createRequestId: () => '6f1c2f8e-3b1a-4c5d-9e7f-0a1b2c3d4e5f',
              equalSecrets: (left, right) => left === right,
            },
          },
  });
  return { handler, lease };
};

const session = { cookie: `${cookieName}=${secret(9)}` };
const mutationHeaders = { ...session, origin, 'x-csrf-token': secret(5) };
const post = (
  query: string,
  headers: Record<string, string>,
  variables?: Record<string, unknown>,
): Request =>
  new Request('http://127.0.0.1:3001/graphql', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kakei-request': '1',
      ...headers,
    },
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });

const statusQuery = /* GraphQL */ `
  query {
    myRecipientCode {
      codeId
      state
      expiresAt
    }
  }
`;
const issueMutation = /* GraphQL */ `
  mutation {
    issueRecipientCode {
      code
      codeId
      expiresAt
    }
  }
`;
const revokeMutation = /* GraphQL */ `
  mutation Revoke($input: RevokeRecipientCodeInput!) {
    revokeRecipientCode(input: $input) {
      status
    }
  }
`;

const readBody = async (response: Response) => {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  return (await response.json()) as Record<string, unknown>;
};
/**
 * 公開Errorの形（固定文・code・requestIdだけ）を確かめる。nullableな`myRecipientCode`は
 * fieldだけがnullになり、non-nullのMutationは`data`全体がnullになる。
 */
const expectPublicError = async (
  response: Response,
  code: PublicCode,
  data: Record<string, unknown> | null = null,
  status = 200,
) => {
  expect(response.status).toBe(status);
  const body = await readBody(response);
  expect(body).toEqual({
    errors: [
      {
        message: new PublicGraphQLError(code).message,
        extensions: {
          code,
          requestId: expect.stringMatching(uuidV4) as unknown,
        },
      },
    ],
    ...(status === 200 ? { data } : {}),
  });
  return JSON.stringify(body);
};
const contentsOf = (credential: unknown) => {
  expect(isSessionCredential(credential)).toBe(true);
  return openSessionCredential(credential as SessionCredential);
};
/**
 * 発行した原値の32 byteのCopyを捕まえる。秘密値の型はfreezeされているので、prototypeを差し替える。
 * @returns 捕まえたCopyと、差し替えを戻す関数。
 */
const captureCopies = () => {
  const copies: Uint8Array[] = [];
  const original = Object.getOwnPropertyDescriptor(
    RecipientCodeSecret.prototype,
    'copyBytes',
  )!.value as (this: RecipientCodeSecret) => Uint8Array;
  const spy = vi
    .spyOn(RecipientCodeSecret.prototype, 'copyBytes')
    .mockImplementation(function (this: RecipientCodeSecret) {
      const copy = original.call(this);
      copies.push(copy);
      return copy;
    });
  return { copies, restore: () => spy.mockRestore() };
};
const zeroed = (copy: Uint8Array) => copy.every((byte) => byte === 0);
/** RFC 3339の4桁の年に収まる最後のミリ秒（次のミリ秒は範囲外）。 */
const lastRfc3339 = 253_402_300_799_999;
const sharedResults = [
  ['unauthenticated', 'AUTHENTICATION_REQUIRED'],
  ['rate-limited', 'RATE_LIMITED'],
  ['unavailable', 'SERVICE_UNAVAILABLE'],
] as const;

describe('Query.myRecipientCode（ADR recipient-invitation-public-contract §2）', () => {
  it('専用leaseの状態確認へCSRFなしのhandleとClockを渡し、最小状態だけを返す', async () => {
    inspect.mockResolvedValue({
      status: 'found',
      code: { codeId, state: 'issued', expiresAt },
    });
    const { handler, lease } = setup();

    const response = await handler(
      post(statusQuery, { ...session, 'x-csrf-token': secret(5) }),
    );

    expect(await readBody(response)).toEqual({
      data: {
        myRecipientCode: { codeId, state: 'ISSUED', expiresAt: expiresAtText },
      },
    });
    expect(inspect).toHaveBeenCalledOnce();
    const [credential, passedClock] = inspect.mock.calls[0];
    expect(contentsOf(credential)).toEqual({
      sessionSecret: secret(9),
      csrfToken: null,
    });
    expect(passedClock).toBe(clock);
    expect(lease).not.toHaveBeenCalled();
  });

  it.each([
    ['issued', 'ISSUED'],
    ['consumed', 'CONSUMED'],
    ['replaced', 'REPLACED'],
    ['revoked', 'REVOKED'],
    ['expired', 'EXPIRED'],
  ] as const)('状態%sを%sへ写像する', async (state, expected) => {
    inspect.mockResolvedValue({
      status: 'found',
      code: { codeId, state, expiresAt },
    });
    const { handler } = setup();

    const body = await readBody(await handler(post(statusQuery, session)));

    expect(body).toEqual({
      data: {
        myRecipientCode: { codeId, state: expected, expiresAt: expiresAtText },
      },
    });
  });

  it('本人のRecordがなければnullを返す（Errorではない）', async () => {
    inspect.mockResolvedValue({ status: 'no-code' });
    const { handler } = setup();

    expect(await readBody(await handler(post(statusQuery, session)))).toEqual({
      data: { myRecipientCode: null },
    });
  });

  it.each(sharedResults)(
    '専用leaseの%sは%sで、fieldだけをnullにする',
    async (status, expected) => {
      inspect.mockResolvedValue({ status });
      const { handler } = setup();

      await expectPublicError(
        await handler(post(statusQuery, session)),
        expected,
        { myRecipientCode: null },
      );
    },
  );

  it('Cookieなしは専用leaseを呼ばずAUTHENTICATION_REQUIRED', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(post(statusQuery, {})),
      'AUTHENTICATION_REQUIRED',
      { myRecipientCode: null },
    );
    expect(inspect).not.toHaveBeenCalled();
  });

  it.each([
    ['未知の状態', { codeId, state: 'pending', expiresAt }],
    ['安全整数でない時刻', { codeId, state: 'issued', expiresAt: 1.5 }],
    ['負の時刻', { codeId, state: 'issued', expiresAt: -1 }],
    ['RFC 3339の範囲外の時刻', { codeId, state: 'issued', expiresAt: 8.64e15 }],
    [
      '4桁の年を超える最初の時刻',
      { codeId, state: 'issued', expiresAt: lastRfc3339 + 1 },
    ],
  ])('写像できない値（%s）はSERVICE_UNAVAILABLE', async (_label, code) => {
    inspect.mockResolvedValue({
      status: 'found',
      code: code as never,
    });
    const { handler } = setup();

    await expectPublicError(
      await handler(post(statusQuery, session)),
      'SERVICE_UNAVAILABLE',
      { myRecipientCode: null },
    );
  });

  it('4桁の年に収まる最後の時刻は写像する', async () => {
    inspect.mockResolvedValue({
      status: 'found',
      code: { codeId, state: 'expired', expiresAt: lastRfc3339 },
    });
    const { handler } = setup();

    expect(await readBody(await handler(post(statusQuery, session)))).toEqual({
      data: {
        myRecipientCode: {
          codeId,
          state: 'EXPIRED',
          expiresAt: '9999-12-31T23:59:59.999Z',
        },
      },
    });
  });

  it('Portの型にない結果はSERVICE_UNAVAILABLE', async () => {
    inspect.mockResolvedValue({ status: 'issued' } as never);
    const { handler } = setup();

    await expectPublicError(
      await handler(post(statusQuery, session)),
      'SERVICE_UNAVAILABLE',
      { myRecipientCode: null },
    );
  });
});

describe('Mutation.issueRecipientCode（ADR §2・R1）', () => {
  it('CSRF Token入りのhandleを渡し、commit後の原値・codeId・期限を1回だけ返す', async () => {
    const value = secret(7);
    issue.mockResolvedValue({
      status: 'issued',
      code: RecipientCodeSecret.parse(value)!,
      codeId,
      expiresAt,
    });
    const { handler, lease } = setup();

    const response = await handler(post(issueMutation, mutationHeaders));

    expect(await readBody(response)).toEqual({
      data: {
        issueRecipientCode: { code: value, codeId, expiresAt: expiresAtText },
      },
    });
    expect(issue).toHaveBeenCalledOnce();
    const [credential, passedClock] = issue.mock.calls[0];
    expect(contentsOf(credential)).toEqual({
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    expect(passedClock).toBe(clock);
    expect(lease).not.toHaveBeenCalled();
  });

  it('応答へ写した後、原値の32 byteのCopyを0で消す', async () => {
    const code = RecipientCodeSecret.parse(secret(7))!;
    const { copies, restore } = captureCopies();
    issue.mockResolvedValue({ status: 'issued', code, codeId, expiresAt });
    const { handler } = setup();

    try {
      const body = await readBody(
        await handler(post(issueMutation, mutationHeaders)),
      );
      expect(body).toEqual({
        data: {
          issueRecipientCode: {
            code: secret(7),
            codeId,
            expiresAt: expiresAtText,
          },
        },
      });
    } finally {
      restore();
    }

    expect(copies).toHaveLength(1);
    expect(zeroed(copies[0])).toBe(true);
  });

  it.each([
    ['安全整数でない時刻', 1.5],
    ['負の時刻', -1],
    ['4桁の年を超える最初の時刻', lastRfc3339 + 1],
  ])(
    '発行できても期限（%s）を写像できなければ、原値を返さずSERVICE_UNAVAILABLEで、Copyも消す',
    async (_label, invalid) => {
      const { copies, restore } = captureCopies();
      issue.mockResolvedValue({
        status: 'issued',
        code: RecipientCodeSecret.parse(secret(7))!,
        codeId,
        expiresAt: invalid,
      });
      const { handler } = setup();

      try {
        const text = await expectPublicError(
          await handler(post(issueMutation, mutationHeaders)),
          'SERVICE_UNAVAILABLE',
        );
        expect(text).not.toContain(secret(7));
        expect(text).not.toContain(codeId);
      } finally {
        restore();
      }

      expect(copies).toHaveLength(1);
      expect(zeroed(copies[0])).toBe(true);
    },
  );

  it('Portの型にない結果はSERVICE_UNAVAILABLE', async () => {
    issue.mockResolvedValue({ status: 'found' } as never);
    const { handler } = setup();

    await expectPublicError(
      await handler(post(issueMutation, mutationHeaders)),
      'SERVICE_UNAVAILABLE',
    );
  });

  it('専用lease内のCSRF不一致は200＋REQUEST_REJECTEDで、原値を返さない', async () => {
    issue.mockResolvedValue({ status: 'csrf-rejected' });
    const { handler } = setup();

    await expectPublicError(
      await handler(post(issueMutation, mutationHeaders)),
      'REQUEST_REJECTED',
    );
  });

  it.each(sharedResults)('専用leaseの%sは%s', async (status, expected) => {
    issue.mockResolvedValue({ status });
    const { handler } = setup();

    await expectPublicError(
      await handler(post(issueMutation, mutationHeaders)),
      expected,
    );
  });

  it('RATE_LIMITEDの`extensions`はcodeとrequestIdだけで、待ち時間を返さない', async () => {
    issue.mockResolvedValue({ status: 'rate-limited' });
    const { handler } = setup();

    const response = await handler(post(issueMutation, mutationHeaders));

    expect(response.headers.get('retry-after')).toBeNull();
    const body = (await readBody(response)) as {
      errors: { extensions: Record<string, unknown> }[];
    };
    expect(Object.keys(body.errors[0].extensions).sort()).toEqual([
      'code',
      'requestId',
    ]);
  });

  it.each([
    ['Originなし', { ...session, 'x-csrf-token': secret(5) }],
    ['CSRF Headerなし', { ...session, origin }],
    ['CSRF形式不正', { ...session, origin, 'x-csrf-token': 'short' }],
    ['別Origin', { ...mutationHeaders, origin: 'https://evil.example' }],
  ])(
    '%sは実行前に403で拒否し、専用leaseを呼ばない',
    async (_label, headers) => {
      const { handler } = setup();

      await expectPublicError(
        await handler(post(issueMutation, headers)),
        'REQUEST_REJECTED',
        null,
        403,
      );
      expect(issue).not.toHaveBeenCalled();
    },
  );

  it('GETは405で拒否し、専用leaseを呼ばない（URLへ載せない）', async () => {
    const { handler } = setup();

    const response = await handler(
      new Request(
        `http://127.0.0.1:3001/graphql?query=${encodeURIComponent(issueMutation)}`,
        {
          method: 'GET',
          headers: { 'x-kakei-request': '1', ...mutationHeaders },
        },
      ),
    );

    expect(response.status).toBe(405);
    expect(issue).not.toHaveBeenCalled();
  });

  it('専用leaseの想定外の例外は原因を返さずSERVICE_UNAVAILABLE', async () => {
    issue.mockRejectedValue(new Error(`pg failure ${secret(9)}`));
    const { handler } = setup();

    const text = await expectPublicError(
      await handler(post(issueMutation, mutationHeaders)),
      'SERVICE_UNAVAILABLE',
    );
    expect(text).not.toContain(secret(9));
    expect(text).not.toContain('pg failure');
  });
});

describe('Mutation.revokeRecipientCode（ADR §2・§3）', () => {
  it.each([
    ['revoked', 'REVOKED'],
    ['already-inactive', 'ALREADY_INACTIVE'],
  ] as const)(
    '本人のhandleとcodeIdを渡し、%sを%sで返す',
    async (status, expected) => {
      revoke.mockResolvedValue({ status });
      const { handler } = setup();

      const response = await handler(
        post(revokeMutation, mutationHeaders, { input: { codeId } }),
      );

      expect(await readBody(response)).toEqual({
        data: { revokeRecipientCode: { status: expected } },
      });
      expect(revoke).toHaveBeenCalledOnce();
      const [credential, passedId, passedClock] = revoke.mock.calls[0];
      expect(contentsOf(credential)).toEqual({
        sessionSecret: secret(9),
        csrfToken: secret(5),
      });
      expect(passedId).toBe(codeId);
      expect(passedClock).toBe(clock);
    },
  );

  it.each([
    ['大文字', codeId.toUpperCase()],
    ['UUIDv1', '5b1c2d3e-4f5a-1b6c-8d7e-9f0a1b2c3d4e'],
    ['variant違い', '5b1c2d3e-4f5a-4b6c-cd7e-9f0a1b2c3d4e'],
    ['前後の空白', ` ${codeId}`],
    ['空', ''],
    ['UUIDでない', 'code-1'],
  ])(
    'codeIdが%sなら専用leaseより前に（未認証でも）INVALID_INPUTで、入力値を返さない',
    async (_label, invalid) => {
      const { handler } = setup();
      for (const headers of [
        mutationHeaders,
        { origin, 'x-csrf-token': secret(5) },
      ]) {
        const text = await expectPublicError(
          await handler(
            post(revokeMutation, headers, { input: { codeId: invalid } }),
          ),
          'INVALID_INPUT',
        );
        if (invalid.length > 0) expect(text).not.toContain(invalid.trim());
      }
      expect(revoke).not.toHaveBeenCalled();
    },
  );

  it('専用lease内のCSRF不一致は200＋REQUEST_REJECTED', async () => {
    revoke.mockResolvedValue({ status: 'csrf-rejected' });
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(revokeMutation, mutationHeaders, { input: { codeId } }),
      ),
      'REQUEST_REJECTED',
    );
  });

  it.each(sharedResults)('専用leaseの%sは%s', async (status, expected) => {
    revoke.mockResolvedValue({ status });
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(revokeMutation, mutationHeaders, { input: { codeId } }),
      ),
      expected,
    );
  });

  it('存在非開示の拒否（unavailable-to-actor）はNOT_FOUNDを使わずSERVICE_UNAVAILABLE', async () => {
    revoke.mockResolvedValue({ status: 'unavailable-to-actor' });
    const { handler } = setup();

    const text = await expectPublicError(
      await handler(
        post(revokeMutation, mutationHeaders, { input: { codeId } }),
      ),
      'SERVICE_UNAVAILABLE',
    );
    expect(text).not.toContain(codeId);
  });

  it('Cookieなしは形式が正しければAUTHENTICATION_REQUIREDで、専用leaseを呼ばない', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(
          revokeMutation,
          { origin, 'x-csrf-token': secret(5) },
          { input: { codeId } },
        ),
      ),
      'AUTHENTICATION_REQUIRED',
    );
    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('コード3操作の封鎖と入口制限', () => {
  /** Cookieの有無に関わらず、能力の封鎖を本人性より先に判定することを確かめる。 */
  const requests = (): [string, Request][] =>
    [session, {}].flatMap((cookie): [string, Request][] => [
      ['myRecipientCode', post(statusQuery, cookie)],
      [
        'issueRecipientCode',
        post(issueMutation, { ...cookie, origin, 'x-csrf-token': secret(5) }),
      ],
      [
        'revokeRecipientCode',
        post(
          revokeMutation,
          { ...cookie, origin, 'x-csrf-token': secret(5) },
          { input: { codeId } },
        ),
      ],
    ]);

  it('能力（コード3操作）が未注入なら、専用leaseを呼ばずSERVICE_UNAVAILABLE', async () => {
    const { handler, lease } = setup({ ports: null });
    for (const [field, request] of requests())
      await expectPublicError(
        await handler(request),
        'SERVICE_UNAVAILABLE',
        field === 'myRecipientCode' ? { myRecipientCode: null } : null,
      );
    expect(lease).not.toHaveBeenCalled();
  });

  it('未注入なら形式不正のcodeIdもSERVICE_UNAVAILABLE（能力の封鎖を先に判定する）', async () => {
    const { handler } = setup({ ports: null });

    await expectPublicError(
      await handler(
        post(revokeMutation, mutationHeaders, { input: { codeId: 'bad' } }),
      ),
      'SERVICE_UNAVAILABLE',
    );
  });

  it('GraphQLの本人性能力が未注入なら、Origin無しのQueryもSERVICE_UNAVAILABLEで専用leaseを呼ばない', async () => {
    const { handler } = setup({ capability: false });

    await expectPublicError(
      await handler(post(statusQuery, session)),
      'SERVICE_UNAVAILABLE',
      { myRecipientCode: null },
    );
    expect(inspect).not.toHaveBeenCalled();
  });

  it('未認証root fieldの許可Listに足さない', () => {
    for (const field of [
      'Query.myRecipientCode',
      'Mutation.issueRecipientCode',
      'Mutation.revokeRecipientCode',
    ])
      expect(PUBLIC_ROOT_FIELDS.has(field)).toBe(false);
  });

  it('認証付きtop-level fieldは1つだけで、他の認証付きfieldと同時に選べない', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post('{ myRecipientCode { codeId } myGroups { hasMore } }', session),
      ),
      'INVALID_REQUEST',
      null,
      400,
    );
    expect(inspect).not.toHaveBeenCalled();
  });

  it('Mutationのtop-level fieldは1つだけ', async () => {
    const { handler } = setup();

    await expectPublicError(
      await handler(
        post(
          `mutation { issueRecipientCode { codeId } revokeRecipientCode(input: { codeId: "${codeId}" }) { status } }`,
          mutationHeaders,
        ),
      ),
      'INVALID_REQUEST',
      null,
      400,
    );
    expect(issue).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });
});
