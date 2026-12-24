import 'server-only';
import {
  sendServerGraphQL,
  type ServerGraphQLOptions,
} from '../../../shared/graphql/business-graphql-server';
import { MY_RECIPIENT_CODE_DOCUMENT } from './operations';
import {
  parseMyRecipientCode,
  readRecipientCodeResponse,
  type RecipientCodeResult,
  type RecipientCodeStatus,
} from './recipient-code-response';

/**
 * Server Componentから`myRecipientCode`だけをAPIへServer間で送り、画面の初期状態にする（#304 §4）。
 * @param cookieHeader 受信RequestのCookie Header。値をLog・応答へ出さない。
 * @param options 実行Modeと通信境界。Testだけが差し替える。
 * @returns 状態、本人のRecordがなければnull、または失敗の分類。Cookieなしは送信せず`authentication-required`、Production・接続障害・契約外応答は`unavailable`。
 */
export const loadMyRecipientCode = (
  cookieHeader: string | null,
  options: ServerGraphQLOptions = {},
): Promise<RecipientCodeResult<RecipientCodeStatus | null>> =>
  sendServerGraphQL(
    cookieHeader,
    { document: MY_RECIPIENT_CODE_DOCUMENT, operationName: 'MyRecipientCode' },
    (response) => readRecipientCodeResponse(response, parseMyRecipientCode),
    options,
  );
