import { describe, expect, it } from 'vitest';
import {
  isRecord,
  isUtcTimestamp,
  readBusinessGraphQLResponse,
} from './business-graphql-response';

type Failure = 'authentication-required' | 'rejected';
const codes: Readonly<Record<string, Failure>> = {
  AUTHENTICATION_REQUIRED: 'authentication-required',
  REQUEST_REJECTED: 'rejected',
};
const parseValue = (data: unknown): string | undefined =>
  isRecord(data) && typeof data.value === 'string' ? data.value : undefined;
const read = (response: Response) =>
  readBusinessGraphQLResponse(response, parseValue, codes);
const publicError = (code: string, status = 200) =>
  Response.json(
    {
      errors: [
        {
          message: '固定文',
          extensions: {
            code,
            requestId: '00000000-0000-4000-8000-000000000001',
          },
        },
      ],
      data: null,
    },
    { status },
  );

describe('業務GraphQL応答の共通の読取り', () => {
  it('JSONのdataを検査して値を返す', async () => {
    expect(await read(Response.json({ data: { value: 'synthetic' } }))).toEqual(
      { status: 'ok', value: 'synthetic' },
    );
  });

  it('GraphQL応答のmedia typeも受け入れる', async () => {
    const response = new Response(
      JSON.stringify({ data: { value: 'synthetic' } }),
      {
        headers: {
          'Content-Type': 'application/graphql-response+json; charset=utf-8',
        },
      },
    );
    expect(await read(response)).toEqual({ status: 'ok', value: 'synthetic' });
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 200, 'authentication-required'],
    ['REQUEST_REJECTED', 403, 'rejected'],
    ['SERVICE_UNAVAILABLE', 503, 'unavailable'],
    ['UNKNOWN_CODE', 200, 'unavailable'],
    ['constructor', 200, 'unavailable'],
    ['__proto__', 200, 'unavailable'],
    ['toString', 200, 'unavailable'],
  ] as const)(
    '公開Error %s（HTTP %i）をFeatureの表で%sへ分類する',
    async (code, status, expected) => {
      expect(await read(publicError(code, status))).toEqual({
        status: expected,
      });
    },
  );

  it('dataとErrorが併存するときErrorを優先し、dataの値を返さない', async () => {
    const response = Response.json({
      data: { value: 'synthetic' },
      errors: [
        { message: 'x', extensions: { code: 'AUTHENTICATION_REQUIRED' } },
      ],
    });
    expect(await read(response)).toEqual({ status: 'authentication-required' });
  });

  it.each([
    [
      'JSON以外',
      () =>
        new Response('<html>bad gateway</html>', {
          headers: { 'Content-Type': 'text/html' },
        }),
    ],
    [
      '壊れたJSON',
      () =>
        new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    ],
    [
      'HTTP失敗でErrorなし',
      () => Response.json({ data: { value: 'synthetic' } }, { status: 502 }),
    ],
    ['errorsが配列でない', () => Response.json({ errors: {} })],
    ['errorsが空', () => Response.json({ errors: [] })],
    ['extensionsがない', () => Response.json({ errors: [{ message: 'x' }] })],
    ['本体が配列', () => Response.json([])],
    ['dataがない', () => Response.json({})],
    ['dataが契約外', () => Response.json({ data: { value: 1 } })],
  ])('%sは結果不明として扱う', async (_, response) => {
    expect(await read(response())).toEqual({ status: 'unavailable' });
  });

  it.each([
    ['2026-11-20T01:02:03.004Z', true],
    ['2026-11-20T10:02:03.004+09:00', false],
    ['2026-11-20T01:02:03Z', false],
    ['2026-02-30T00:00:00.000Z', false],
    ['tomorrow', false],
    [1, false],
  ] as const)(
    'RFC 3339 UTC（ミリ秒）の時刻%sを%sと判定する',
    (value, expected) => {
      expect(isUtcTimestamp(value)).toBe(expected);
    },
  );
});
