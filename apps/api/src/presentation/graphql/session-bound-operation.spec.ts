import { describe, expect, it, vi } from 'vitest';

import {
  isSessionCredential,
  openSessionCredential,
  type SessionCredential,
} from '../../shared/application/authentication/session-credential.js';
import { PublicGraphQLError } from './public-graphql-error.js';
import { createSessionBoundOperation } from './session-bound-operation.js';

const secret = (n: number) => Buffer.alloc(32, n).toString('base64url');
const query = { operation: { operation: 'query' } } as const;
const mutation = { operation: { operation: 'mutation' } } as const;
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PublicGraphQLError);
    return (error as PublicGraphQLError).code;
  }
  throw new Error('公開Errorを期待した');
};
/** Testだけが中身を確かめる。本番Codeで開けるのは専用lease Adapterだけ。 */
const contents = (credential: SessionCredential) =>
  openSessionCredential(credential);

describe('SessionBoundOperation', () => {
  it('Queryはhandleを作って渡し、CSRF Headerがあってもhandleへ入れない', async () => {
    const operation = createSessionBoundOperation({
      enabled: true,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    const work = vi.fn((credential: SessionCredential) => {
      expect(isSessionCredential(credential)).toBe(true);
      expect(contents(credential)).toEqual({
        sessionSecret: secret(9),
        csrfToken: null,
      });
      return Promise.resolve({ status: 'found' as const, value: 1 });
    });

    await expect(operation.run(query, work)).resolves.toEqual({
      status: 'found',
      value: 1,
    });
    expect(work).toHaveBeenCalledOnce();
  });

  it('MutationはSession秘密値とCSRF Tokenをhandleへ入れる', async () => {
    const operation = createSessionBoundOperation({
      enabled: true,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });

    await expect(
      operation.run(mutation, (credential) => {
        expect(contents(credential)).toEqual({
          sessionSecret: secret(9),
          csrfToken: secret(5),
        });
        return Promise.resolve({ status: 'issued' as const });
      }),
    ).resolves.toEqual({ status: 'issued' });
  });

  it.each([null, 'short', `${secret(5)}x`])(
    'MutationのCSRF欠落・形式不正(%s)は専用leaseを呼ばずREQUEST_REJECTED',
    async (csrfToken) => {
      const operation = createSessionBoundOperation({
        enabled: true,
        sessionSecret: secret(9),
        csrfToken,
      });
      const work = vi.fn();

      await expect(code(operation.run(mutation, work))).resolves.toBe(
        'REQUEST_REJECTED',
      );
      expect(work).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['Cookieなし', undefined],
    ['形式不正', 'not-a-session'],
    ['空', ''],
  ])(
    'Session Cookieが%sなら専用leaseを呼ばずAUTHENTICATION_REQUIRED',
    async (_label, sessionSecret) => {
      for (const [info, csrfToken] of [
        [query, null],
        [mutation, secret(5)],
      ] as const) {
        const operation = createSessionBoundOperation({
          enabled: true,
          sessionSecret,
          csrfToken,
        });
        const work = vi.fn();

        await expect(code(operation.run(info, work))).resolves.toBe(
          'AUTHENTICATION_REQUIRED',
        );
        expect(work).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['unauthenticated', 'AUTHENTICATION_REQUIRED'],
    ['csrf-rejected', 'REQUEST_REJECTED'],
    ['rate-limited', 'RATE_LIMITED'],
    ['unavailable', 'SERVICE_UNAVAILABLE'],
  ] as const)(
    '専用leaseの共通結果%sを%sへ写像する',
    async (status, expected) => {
      const operation = createSessionBoundOperation({
        enabled: true,
        sessionSecret: secret(9),
        csrfToken: secret(5),
      });

      await expect(
        code(
          operation.run(mutation, () =>
            Promise.resolve({ status } as
              { status: typeof status } | { status: 'issued' }),
          ),
        ),
      ).resolves.toBe(expected);
    },
  );

  it('操作固有の結果は写像せず呼出し元へ返す', async () => {
    const operation = createSessionBoundOperation({
      enabled: true,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    const result = { status: 'unavailable-to-actor' as const };

    await expect(
      operation.run(mutation, () => Promise.resolve(result)),
    ).resolves.toBe(result);
  });

  it('想定外の例外は原因を返さずSERVICE_UNAVAILABLE、公開Errorはそのまま返す', async () => {
    const operation = createSessionBoundOperation({
      enabled: true,
      sessionSecret: secret(9),
      csrfToken: null,
    });

    const unexpected = operation.run(query, () =>
      Promise.reject(new Error(`SQL ${secret(9)}`)),
    );
    await expect(code(unexpected)).resolves.toBe('SERVICE_UNAVAILABLE');
    await expect(unexpected).rejects.not.toHaveProperty('cause');
    await expect(
      code(
        operation.run(query, () =>
          Promise.reject(new PublicGraphQLError('INVALID_INPUT')),
        ),
      ),
    ).resolves.toBe('INVALID_INPUT');
  });

  it.each([null, undefined, 'found', {}])(
    '形の不正な結果(%s)はSERVICE_UNAVAILABLE',
    async (value) => {
      const operation = createSessionBoundOperation({
        enabled: true,
        sessionSecret: secret(9),
        csrfToken: null,
      });

      await expect(
        code(
          operation.run(query, () =>
            Promise.resolve(value as { status: string }),
          ),
        ),
      ).resolves.toBe('SERVICE_UNAVAILABLE');
    },
  );

  it('能力が注入されていなければ専用leaseを呼ばずSERVICE_UNAVAILABLE', async () => {
    const operation = createSessionBoundOperation({
      enabled: false,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    const work = vi.fn();

    await expect(code(operation.run(mutation, work))).resolves.toBe(
      'SERVICE_UNAVAILABLE',
    );
    expect(work).not.toHaveBeenCalled();
  });

  it('Query／Mutation以外の実行種別は専用leaseを呼ばない', async () => {
    const operation = createSessionBoundOperation({
      enabled: true,
      sessionSecret: secret(9),
      csrfToken: secret(5),
    });
    const work = vi.fn();

    await expect(
      code(operation.run({ operation: { operation: 'subscription' } }, work)),
    ).resolves.toBe('SERVICE_UNAVAILABLE');
    expect(work).not.toHaveBeenCalled();
  });
});
