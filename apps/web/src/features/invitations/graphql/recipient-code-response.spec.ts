import { describe, expect, it } from 'vitest';
import {
  parseIssueRecipientCode,
  parseMyRecipientCode,
  parseRevokeRecipientCode,
  readRecipientCodeResponse,
} from './recipient-code-response';

// 合成値。32 byteを表すbase64url 43文字（末尾は余りbitが0の文字）。
const code = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const codeId = '0f8e2d4c-6b1a-4c3e-8d2f-1a2b3c4d5e6f';
const expiresAt = '2026-12-18T01:10:00.000Z';
const status = { codeId, state: 'ISSUED', expiresAt };
const publicError = (value: string, httpStatus = 200) =>
  Response.json(
    {
      errors: [
        {
          message: '固定文',
          extensions: {
            code: value,
            requestId: '00000000-0000-4000-8000-000000000001',
          },
        },
      ],
      data: null,
    },
    { status: httpStatus },
  );

describe('招待コードのGraphQL応答の検査', () => {
  it.each(['ISSUED', 'CONSUMED', 'REPLACED', 'REVOKED', 'EXPIRED'])(
    'myRecipientCodeの状態%sを受け入れる',
    async (state) => {
      const result = await readRecipientCodeResponse(
        Response.json({ data: { myRecipientCode: { ...status, state } } }),
        parseMyRecipientCode,
      );
      expect(result).toEqual({ status: 'ok', value: { ...status, state } });
    },
  );

  it('本人のRecordがないnullを、コードなしとして受け入れる', async () => {
    expect(
      await readRecipientCodeResponse(
        Response.json({ data: { myRecipientCode: null } }),
        parseMyRecipientCode,
      ),
    ).toEqual({ status: 'ok', value: null });
  });

  it('発行結果の原値・codeId・期限を受け入れる', async () => {
    const result = await readRecipientCodeResponse(
      Response.json({
        data: { issueRecipientCode: { code, codeId, expiresAt } },
      }),
      parseIssueRecipientCode,
    );
    expect(result).toEqual({
      status: 'ok',
      value: { code, codeId, expiresAt },
    });
  });

  it.each(['REVOKED', 'ALREADY_INACTIVE'])(
    '取消結果%sを受け入れる',
    async (value) => {
      expect(
        await readRecipientCodeResponse(
          Response.json({ data: { revokeRecipientCode: { status: value } } }),
          parseRevokeRecipientCode,
        ),
      ).toEqual({ status: 'ok', value });
    },
  );

  it.each([
    ['AUTHENTICATION_REQUIRED', 200, 'authentication-required'],
    ['REQUEST_REJECTED', 403, 'rejected'],
    ['REQUEST_REJECTED', 200, 'rejected'],
    ['INVALID_REQUEST', 400, 'rejected'],
    ['INVALID_INPUT', 200, 'rejected'],
    ['RATE_LIMITED', 200, 'rate-limited'],
    ['SERVICE_UNAVAILABLE', 200, 'unavailable'],
    ['NOT_FOUND', 200, 'unavailable'],
    ['OPERATION_MISMATCH', 200, 'unavailable'],
  ] as const)(
    '公開Error %s（HTTP %i）を%sへ分類する',
    async (value, httpStatus, expected) => {
      expect(
        await readRecipientCodeResponse(
          publicError(value, httpStatus),
          parseIssueRecipientCode,
        ),
      ).toEqual({ status: expected });
    },
  );

  it.each([
    ['myRecipientCodeがない', {}],
    ['状態が許可外', { myRecipientCode: { ...status, state: 'DELETED' } }],
    [
      'codeIdが大文字',
      { myRecipientCode: { ...status, codeId: codeId.toUpperCase() } },
    ],
    [
      'codeIdがUUIDv4でない',
      {
        myRecipientCode: {
          ...status,
          codeId: '0f8e2d4c-6b1a-1c3e-8d2f-1a2b3c4d5e6f',
        },
      },
    ],
    [
      '期限がUTCでない',
      {
        myRecipientCode: {
          ...status,
          expiresAt: '2026-12-18T10:10:00.000+09:00',
        },
      },
    ],
  ])('myRecipientCodeの%sを拒否する', async (_, data) => {
    expect(
      await readRecipientCodeResponse(
        Response.json({ data }),
        parseMyRecipientCode,
      ),
    ).toEqual({ status: 'unavailable' });
  });

  it.each([
    ['原値が42文字', { code: code.slice(1), codeId, expiresAt }],
    ['原値がpaddingを含む', { code: code.slice(1) + '=', codeId, expiresAt }],
    [
      '原値の末尾が32 byteを表さない',
      { code: code.slice(0, 42) + 'B', codeId, expiresAt },
    ],
    ['原値が空白を含む', { code: ' ' + code.slice(1), codeId, expiresAt }],
    ['codeIdがない', { code, expiresAt }],
    [
      '期限が存在しない日付',
      { code, codeId, expiresAt: '2026-02-30T00:00:00.000Z' },
    ],
  ])('発行結果の%sを拒否する', async (_, value) => {
    expect(
      await readRecipientCodeResponse(
        Response.json({ data: { issueRecipientCode: value } }),
        parseIssueRecipientCode,
      ),
    ).toEqual({ status: 'unavailable' });
  });

  it.each([
    ['許可外', { status: 'DELETED' }],
    ['null', null],
  ])('取消結果の%sを拒否する', async (_, value) => {
    expect(
      await readRecipientCodeResponse(
        Response.json({ data: { revokeRecipientCode: value } }),
        parseRevokeRecipientCode,
      ),
    ).toEqual({ status: 'unavailable' });
  });
});
