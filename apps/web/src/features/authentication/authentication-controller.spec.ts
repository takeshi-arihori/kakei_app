import { describe, expect, it, vi } from 'vitest';
import type {
  AuthenticationClient,
  AuthenticationResult,
  AuthenticationSession,
} from './authentication-client';
import { AuthenticationController } from './authentication-controller';
const secret = 'A'.repeat(43);
const session = { csrfToken: secret, expiresAt: Date.now() + 600_000 };
const fixture = () => {
  const client: AuthenticationClient = {
    inspect: vi
      .fn<AuthenticationClient['inspect']>()
      .mockResolvedValue({ status: 'required' }),
    begin: vi.fn<AuthenticationClient['begin']>().mockResolvedValue({
      status: 'ok',
      value: { ...session, nonce: secret },
    }),
    login: vi
      .fn<AuthenticationClient['login']>()
      .mockResolvedValue({ status: 'ok', value: null }),
    logout: vi
      .fn<AuthenticationClient['logout']>()
      .mockResolvedValue({ status: 'ok', value: null }),
  };
  return { client, controller: new AuthenticationController(client) };
};
describe('認証画面の状態と競合', () => {
  it('初回inspectの401を未認証とし、Server試行からGoogleへ接続する', async () => {
    const { controller } = fixture();
    await controller.start();
    expect(controller.getSnapshot().phase).toBe('anonymous');
    await controller.begin();
    expect(controller.googleBindings()?.nonce).toBe(secret);
    expect(JSON.stringify(controller.getSnapshot())).not.toContain(secret);
  });
  it('二重callbackを一回に制限し、login後はinspectで確定する', async () => {
    const { controller, client } = fixture();
    await controller.start();
    await controller.begin();
    vi.mocked(client.inspect).mockResolvedValue({
      status: 'ok',
      value: session,
    });
    const bindings = controller.googleBindings()!;
    await Promise.all([
      bindings.onCredential('synthetic'),
      bindings.onCredential('synthetic'),
    ]);
    expect(client.login).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().phase).toBe('authenticated');
  });
  it('取消後の遅いcallbackを送信しない', async () => {
    const { controller, client } = fixture();
    await controller.start();
    await controller.begin();
    const bindings = controller.googleBindings()!;
    controller.cancel();
    await bindings.onCredential('synthetic');
    expect(client.login).not.toHaveBeenCalled();
    expect(controller.getSnapshot().phase).toBe('restart');
  });
  it('popup復帰のinspect401で当試行を破棄しない', async () => {
    const { controller } = fixture();
    await controller.start();
    await controller.begin();
    controller.googleBindings()!.onClick();
    await controller.refresh();
    expect(controller.getSnapshot().phase).toBe('waiting');
    expect(controller.googleBindings()).toBeDefined();
  });
  it('Session確認の遅い未認証応答がlogin成功を上書きしない', async () => {
    const { controller, client } = fixture();
    await controller.start();
    await controller.begin();
    let resolve: (
      value: AuthenticationResult<AuthenticationSession>,
    ) => void = () => {};
    vi.mocked(client.inspect)
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue({ status: 'ok', value: session });
    const pending = controller.refresh();
    await controller.googleBindings()!.onCredential('synthetic');
    resolve({ status: 'required' });
    await pending;
    expect(controller.getSnapshot().phase).toBe('authenticated');
  });
  it('loginの結果不明でも実Session確認が成功すれば認証済みになる', async () => {
    const { controller, client } = fixture();
    await controller.start();
    await controller.begin();
    vi.mocked(client.login).mockResolvedValue({ status: 'unavailable' });
    vi.mocked(client.inspect).mockResolvedValue({
      status: 'ok',
      value: session,
    });
    await controller.googleBindings()!.onCredential('synthetic');
    expect(controller.getSnapshot().phase).toBe('authenticated');
  });
  it('logout障害を失効成功とせず、同Sessionを確認して再試行する', async () => {
    const { controller, client } = fixture();
    vi.mocked(client.inspect).mockResolvedValue({
      status: 'ok',
      value: session,
    });
    await controller.start();
    vi.mocked(client.logout)
      .mockResolvedValueOnce({ status: 'unavailable' })
      .mockResolvedValue({ status: 'ok', value: null });
    await controller.logout();
    expect(controller.getSnapshot().phase).toBe('authenticated');
    await controller.logout();
    expect(controller.getSnapshot().phase).toBe('restart');
    expect(client.logout).toHaveBeenNthCalledWith(2, secret);
  });
  it('期限等値でGoogle callbackを破棄する', async () => {
    let now = session.expiresAt - 1;
    const { client } = fixture();
    const controller = new AuthenticationController(client, () => now);
    await controller.start();
    await controller.begin();
    const bindings = controller.googleBindings()!;
    now = session.expiresAt;
    await bindings.onCredential('synthetic');
    expect(client.login).not.toHaveBeenCalled();
    expect(controller.getSnapshot().phase).toBe('restart');
  });
  it('stop後の未完begin応答を反映しない', async () => {
    const { controller, client } = fixture();
    await controller.start();
    let resolve: (
      v: Awaited<ReturnType<AuthenticationClient['begin']>>,
    ) => void = () => {};
    vi.mocked(client.begin).mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const pending = controller.begin();
    controller.stop();
    resolve({ status: 'ok', value: { ...session, nonce: secret } });
    await pending;
    expect(controller.googleBindings()).toBeUndefined();
  });
  it('401から期限切れや別Tab logoutなどの理由を断定しない', async () => {
    const { controller, client } = fixture();
    vi.mocked(client.inspect).mockResolvedValue({
      status: 'ok',
      value: session,
    });
    await controller.start();
    vi.mocked(client.inspect).mockResolvedValue({ status: 'required' });
    await controller.refresh();
    expect(controller.getSnapshot().phase).toBe('restart');
    expect(controller.getSnapshot().message).toContain(
      'ログイン状態が変わりました',
    );
  });
});
