// 32-byteを表すbase64url 43文字。最後のsextetの下位2bitが0なら再Encodeと一致する。
const canonical = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const isCanonical = (value: unknown): value is string =>
  typeof value === 'string' && canonical.test(value);

/** 専用leaseだけが読む中身。handle本体には値を置かない。 */
interface SessionCredentialContents {
  /** 現在のSession Cookie値。 */ readonly sessionSecret: string;
  /** 要求に添えられたCSRF Token。Queryでは持たない。 */ readonly csrfToken:
    string | null;
}

const contents = new WeakMap<object, SessionCredentialContents>();

/**
 * 招待コードの専用leaseへ、Session秘密値と任意のCSRF Tokenを運ぶ不透明なhandle。
 * Context PresentationとApplicationは中身を読まず、照合は専用lease Adapterだけが行う。
 * 値はModule内のWeakMapに置くので、列挙・JSON・文字列化・Copyで外へ出ない。
 */
export class SessionCredential {
  private constructor() {
    Object.freeze(this);
  }

  /**
   * 入力の形だけを検査して同期的に固定する。Sessionの有効性やCSRFの一致は判断しない。
   * @param sessionSecret 外部の未検証値。32-byteを表す正規形43文字だけを受理する。
   * @param csrfToken 変更系の要求に添えるToken。省略時はCSRFを要求する操作で拒否される。
   * @returns 新しいhandle、または形式拒否のnull。入力を例外へ含めない。
   */
  static parse(
    sessionSecret: unknown,
    csrfToken?: unknown,
  ): SessionCredential | null {
    if (!isCanonical(sessionSecret)) return null;
    if (csrfToken !== undefined && !isCanonical(csrfToken)) return null;
    const credential = new SessionCredential();
    contents.set(
      credential,
      Object.freeze({ sessionSecret, csrfToken: csrfToken ?? null }),
    );
    return credential;
  }

  /** @returns 文字列へ変換しても秘密値を含めない固定表現。 */
  toString(): string {
    return '[SessionCredential]';
  }

  /** @returns JSONへ入れても秘密値を含めない固定表現。 */
  toJSON(): string {
    return '[SessionCredential]';
  }
}

/**
 * 中身を開かずに、`SessionCredential.parse`が作った本物のhandleかだけを判定する。
 * Prototypeが同じ偽のObject、Copy、Proxyは本物と見なさない。
 * @param value 判定する値。
 * @returns 本物のhandleならtrue。
 */
export const isSessionCredential = (
  value: unknown,
): value is SessionCredential =>
  typeof value === 'object' && value !== null && contents.has(value);

/**
 * 専用lease Adapterだけが呼ぶ。呼出し元は`architecture-dependencies.spec.ts`が限定する。
 * @param credential `SessionCredential.parse`が作ったhandle。
 * @returns 固定済みの中身。偽のObjectやCopyならnull。
 */
export const openSessionCredential = (
  credential: SessionCredential,
): SessionCredentialContents | null =>
  (typeof credential === 'object' && credential !== null
    ? contents.get(credential)
    : undefined) ?? null;
