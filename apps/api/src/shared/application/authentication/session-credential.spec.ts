import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  isSessionCredential,
  openSessionCredential,
  SessionCredential,
} from './session-credential.js';

const secret = (byte: number) => Buffer.alloc(32, byte).toString('base64url');
const session = secret(1);
const csrf = secret(2);

describe('SessionCredential', () => {
  it('正規形のSession秘密値と任意のCSRF Tokenを専用lease向けに開ける', () => {
    expect(
      openSessionCredential(SessionCredential.parse(session, csrf)!),
    ).toEqual({ sessionSecret: session, csrfToken: csrf });
    expect(openSessionCredential(SessionCredential.parse(session)!)).toEqual({
      sessionSecret: session,
      csrfToken: null,
    });
  });

  it('列挙・JSON・文字列化・inspectで秘密値を出さず、変更もできない', () => {
    const credential = SessionCredential.parse(session, csrf)!;
    const views = [
      JSON.stringify(credential),
      JSON.stringify({ credential }),
      String(credential),
      // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- テンプレートリテラルでの暗黙の文字列化も秘密値を出さないことを確かめる。
      `${credential}`,
      inspect(credential, { showHidden: true, depth: 5 }),
      JSON.stringify(structuredClone(credential)),
    ];
    for (const view of views) {
      expect(view).not.toContain(session);
      expect(view).not.toContain(csrf);
    }
    expect(Reflect.ownKeys(credential)).toEqual([]);
    expect(Object.isFrozen(credential)).toBe(true);
    expect(Object.isFrozen(openSessionCredential(credential))).toBe(true);
  });

  it.each([
    ['短い', session.slice(1)],
    ['長い', `${session}A`],
    ['padding付き', `${session}=`],
    ['pad bitが0でない', `${session.slice(0, 42)}B`],
    ['base64の+/', `${session.slice(0, 41)}+/`],
    ['前後の空白', ` ${session}`],
    ['Unicode', `${session.slice(0, 42)}Ａ`],
    ['空文字', ''],
    ['文字列以外', Buffer.alloc(32, 1)],
    ['null', null],
  ])('正規形でない値（%s）からは作れない', (_label, value) => {
    expect(SessionCredential.parse(value)).toBeNull();
    expect(SessionCredential.parse(session, value)).toBeNull();
  });

  it('本物のhandle以外は開けない', () => {
    const genuine = SessionCredential.parse(session, csrf)!;
    const fakes: unknown[] = [
      Object.create(SessionCredential.prototype),
      structuredClone(genuine),
      { sessionSecret: session, csrfToken: csrf },
      session,
      null,
    ];
    for (const fake of fakes)
      expect(openSessionCredential(fake as SessionCredential)).toBeNull();
  });

  it('本物かどうかは中身を開かずに判定でき、偽物・Copy・Proxyを本物と見なさない', () => {
    const genuine = SessionCredential.parse(session, csrf)!;
    expect(isSessionCredential(genuine)).toBe(true);
    expect(isSessionCredential(SessionCredential.parse(session)!)).toBe(true);
    for (const fake of [
      Object.create(SessionCredential.prototype),
      structuredClone(genuine),
      new Proxy(genuine, {}),
      { sessionSecret: session, csrfToken: csrf },
      session,
      null,
      undefined,
    ])
      expect(isSessionCredential(fake)).toBe(false);
  });
});
