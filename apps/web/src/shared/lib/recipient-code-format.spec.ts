import { describe, expect, it } from 'vitest';
import { isRecipientCode } from './recipient-code-format';

const body = 'aB3-_'.repeat(8) + 'xy';

describe('招待コードの正規形', () => {
  it.each([...'AEIMQUYcgkosw048'])('43文字で末尾が%sなら受け入れる', (last) => {
    expect(isRecipientCode(body + last)).toBe(true);
  });
  it.each<[string, unknown]>([
    ['余りのbitが0でない末尾', `${body}B`],
    ['42文字', body],
    ['44文字', `${body}AA`],
    ['base64の記号', `+${body.slice(1)}A`],
    ['padding', `${body}=`],
    ['前の空白', ` ${body}A`],
    ['後ろの改行', `${body}A\n`],
    ['文字列以外', null],
  ])('%sを受け入れない', (_, value) => {
    expect(isRecipientCode(value)).toBe(false);
  });
});
