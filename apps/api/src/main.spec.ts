import { spawn } from 'node:child_process';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const apiRoot = fileURLToPath(new URL('..', import.meta.url));
const cleanups: (() => void)[] = [];

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const startMain = (overrides: Record<string, string>) => {
  const env = { ...process.env, ...overrides };
  if (!('HOST' in overrides)) delete env.HOST;
  if (!('PORT' in overrides)) delete env.PORT;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: apiRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<number | null>((resolve) =>
    child.once('close', (code) => resolve(code)),
  );
  cleanups.push(() => child.kill('SIGKILL'));
  return { child, exited, output: () => output };
};

const waitForHealth = async (origin: string) => {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      return await fetch(`${origin}/health`);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
};

const openSocket = (port: number, host: string) =>
  new Promise<Socket>((resolve, reject) => {
    const socket = connect(port, host);
    cleanups.push(() => socket.destroy());
    socket.once('error', reject);
    socket.once('connect', () => resolve(socket));
  });

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('通常mainの起動と終了', () => {
  it('HOST未指定なら127.0.0.1だけで待ち受け、SIGTERMで終了Code 0になる', async () => {
    const port = await freePort();
    const main = startMain({ PORT: String(port) });

    // fetchはKeep-Alive接続を残すので、待機中の接続が終了を妨げないことも確かめる。
    const response = await waitForHealth(`http://127.0.0.1:${port}`);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
    await expect(openSocket(port, '::1')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });

    const startedAt = Date.now();
    main.child.kill('SIGTERM');
    await expect(main.exited).resolves.toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(4000);
  }, 30_000);

  it('HOSTで明示したIPアドレスだけで待ち受け、SIGINTで終了Code 0になる', async () => {
    const port = await freePort();
    const main = startMain({ HOST: '::1', PORT: String(port) });

    expect((await waitForHealth(`http://[::1]:${port}`)).status).toBe(200);
    await expect(openSocket(port, '127.0.0.1')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });

    main.child.kill('SIGINT');
    await expect(main.exited).resolves.toBe(0);
  }, 30_000);

  it.each([
    ['PORT', 'private-port-value'],
    ['HOST', 'private-host.example.test'],
  ])(
    '不正な%sでは待受を始めず、入力値もStackも出さずに終了Code 1で終わる',
    async (name, value) => {
      const main = startMain({ PORT: String(await freePort()), [name]: value });

      await expect(main.exited).resolves.toBe(1);
      expect(main.output()).toContain(`API_START_FAILED: ${name}`);
      expect(main.output()).not.toContain(value);
      expect(main.output()).not.toMatch(/^\s+at /m);
    },
    30_000,
  );

  it('処理が終わらない接続は8秒で強制的に閉じ、別のSignalが続いても終了Code 1で終わる', async () => {
    const port = await freePort();
    const main = startMain({ PORT: String(port) });
    await waitForHealth(`http://127.0.0.1:${port}`);
    const socket = await openSocket(port, '127.0.0.1');
    const disconnected = new Promise<void>((resolve) =>
      socket.once('close', () => resolve()),
    );
    // 強制切断はRSTで届く場合があるので、errorも切断として扱う。
    socket.on('error', () => undefined);
    // Headerの途中で止めた接続は、Serverから見て処理中のまま残る。
    socket.write('GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n');
    await new Promise((resolve) => setTimeout(resolve, 300));

    const startedAt = Date.now();
    main.child.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 200));
    main.child.kill('SIGINT');

    await expect(main.exited).resolves.toBe(1);
    await disconnected;
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(7900);
    expect(elapsed).toBeLessThan(10_000);
    expect(main.output()).toContain('API_SHUTDOWN_TIMEOUT');
  }, 30_000);
});
