import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AuthenticationViewState } from './authentication-controller';
import { AuthenticationPanel } from './authentication-panel';

const render = (phase: AuthenticationViewState['phase'], cooling = false) =>
  renderToStaticMarkup(
    createElement(AuthenticationPanel, {
      state: { phase, message: '案内' },
      cooling,
      googleButton: { current: null },
      onPrepare: () => {},
      onCancel: () => {},
      onLogout: () => {},
      onRefresh: () => {},
      onRestart: () => {},
    }),
  );
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

describe('認証画面の状態ごとの操作', () => {
  it.each([
    ['checking', []],
    ['anonymous', ['Googleログインを準備']],
    ['preparing', ['ログインを中止']],
    ['google', ['ログインを中止']],
    ['waiting', ['ログインを中止']],
    ['completing', []],
    ['authenticated', ['ログアウト']],
    ['logout', []],
    ['restart', ['ログインをやり直す']],
    ['error', ['状態を確認する', 'ログインをやり直す']],
  ] as const)('%sで出す操作を限る', (phase, expected) => {
    const html = render(phase);
    expect(buttons(html)).toEqual(expected);
    expect(html.includes('aria-label="Googleログイン"')).toBe(
      phase === 'google' || phase === 'waiting',
    );
    expect(html.includes('href="/groups"')).toBe(phase === 'authenticated');
    expect(html).toContain(
      phase === 'error' ? 'role="alert"' : 'role="status"',
    );
  });
  it('待機中はErrorからの操作を無効にする', () => {
    expect(render('error').match(/disabled/g)).toBeNull();
    expect(render('error', true).match(/disabled/g)).toHaveLength(2);
  });
});
