import { isRecipientCode } from '../../../shared/lib/recipient-code-format';

/** 招待コードの入力の検証結果。 */
export type RecipientCodeInputResult =
  | Readonly<{
      /** 送れる入力。 */ status: 'ok';
      /** 前後の空白を除いた正規形のコード。 */ code: string;
    }>
  | Readonly<{
      /** 未入力、または形式の誤り。 */ status: 'empty' | 'malformed';
    }>;

/**
 * Ownerが入力した招待コードを検証する純関数（#246 §9、#342 §5）。
 * 貼り付けで付きやすい前後のASCII空白だけを除き、それ以外は直さない。Serverの検証が正本である。
 * @param value 入力欄の値。
 * @returns 送れるコード、または入力の誤りの種類。誤りの結果に入力値を含めない。
 */
export const validateRecipientCodeInput = (
  value: string,
): RecipientCodeInputResult => {
  const code = value.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
  if (code === '') return { status: 'empty' };
  return isRecipientCode(code)
    ? { status: 'ok', code }
    : { status: 'malformed' };
};
