import { describe, expect, it } from 'vitest';
import { validateRecipientCodeInput } from './recipient-code-input';

const code = `${'aB3-_'.repeat(8)}xyA`;

describe('招待コードの入力の検証', () => {
  it.each([code, `  ${code}`, `\t${code}\r\n`, `\n ${code} \v\f`])(
    '前後のASCII空白だけを除いて受け入れる（%j）',
    (value) => {
      expect(validateRecipientCodeInput(value)).toEqual({ status: 'ok', code });
    },
  );
  it.each(['', '   ', '\t\r\n'])('空の入力（%j）を区別する', (value) => {
    expect(validateRecipientCodeInput(value)).toEqual({ status: 'empty' });
  });
  it.each([
    ['途中の空白', `${code.slice(0, 20)} ${code.slice(20)}`],
    ['全角空白', `\u3000${code}`],
    ['No-break space', `${code}\u00a0`],
    ['zero width space', `${code}\u200b`],
    ['全角文字', `Ａ${code.slice(1)}`],
    ['短い', code.slice(1)],
    ['長い', `${code}A`],
  ])('%sを直さずに形式の誤りとする', (_, value) => {
    expect(validateRecipientCodeInput(value)).toEqual({ status: 'malformed' });
  });
});
