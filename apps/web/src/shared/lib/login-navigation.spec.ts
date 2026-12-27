import { afterEach, expect, it, vi } from 'vitest';
import { openLoginDocument } from './login-navigation';

afterEach(() => vi.unstubAllGlobals());

it('戻り先を付けず、全画面遷移でログイン画面を開く', () => {
  const assign = vi.fn();
  vi.stubGlobal('window', { location: { assign } });
  openLoginDocument();
  expect(assign.mock.calls).toEqual([['/login']]);
});
