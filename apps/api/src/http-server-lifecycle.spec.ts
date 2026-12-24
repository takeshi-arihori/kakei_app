import { createServer, request, Agent, type RequestListener } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createShutdown,
  readListenConfig,
  type ShutdownResult,
} from './http-server-lifecycle.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const listen = async (listener: RequestListener) => {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
  });
  return { server, port: (server.address() as AddressInfo).port };
};

const get = (port: number, agent: Agent) =>
  new Promise<string>((resolve, reject) => {
    request({ host: '127.0.0.1', port, agent }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => (body += chunk.toString()));
      response.on('end', () => resolve(body));
    })
      .on('error', reject)
      .end();
  });

describe('readListenConfig', () => {
  it('未指定ならloopbackの3001を返す', () => {
    expect(readListenConfig({})).toEqual({ hostname: '127.0.0.1', port: 3001 });
  });

  it.each(['1', '65535'])('PORT=%sを受け付ける', (value) => {
    expect(readListenConfig({ PORT: value }).port).toBe(Number(value));
  });

  it.each([
    '',
    '0',
    '65536',
    '100000',
    '-1',
    '+1',
    '3001.5',
    '1e3',
    '0xbb9',
    ' 3001',
    '3001\n',
    'abc',
  ])('PORT=%jを拒否する', (value) => {
    expect(() => readListenConfig({ PORT: value })).toThrow(/^PORT/);
  });

  it.each(['127.0.0.1', '0.0.0.0', '::1', '::'])(
    'HOST=%sを受け付ける',
    (value) => {
      expect(readListenConfig({ HOST: value }).hostname).toBe(value);
    },
  );

  it.each(['', 'localhost', '127.0.0.1:3001', '[::1]', '256.0.0.1', ' ::1'])(
    'HOST=%jを拒否する',
    (value) => {
      expect(() => readListenConfig({ HOST: value })).toThrow(/^HOST/);
    },
  );
});

describe('createShutdown', () => {
  it('新規接続を拒み、処理中のRequestへ応答してからcompletedを1回だけ通知する', async () => {
    let respond = () => {};
    let notifyReceived = () => {};
    const received = new Promise<void>((resolve) => (notifyReceived = resolve));
    const { server, port } = await listen((_request, response) => {
      respond = () => response.end('done');
      notifyReceived();
    });
    const agent = new Agent({ keepAlive: true });
    cleanups.push(() => agent.destroy());
    const onFinished = vi.fn<(result: ShutdownResult) => void>();
    const shutdown = createShutdown(server, 5000, onFinished);
    const body = get(port, agent);
    await received;

    shutdown();
    shutdown();

    await expect(
      new Promise((resolve, reject) => {
        connect(port, '127.0.0.1')
          .once('connect', resolve)
          .once('error', reject);
      }),
    ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect(onFinished).not.toHaveBeenCalled();

    respond();
    await expect(body).resolves.toBe('done');
    await vi.waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(onFinished.mock.calls).toEqual([['completed']]);
  });

  it('期限を過ぎたら残る接続を閉じ、timed-outを1回だけ通知する', async () => {
    const { server, port } = await listen(() => undefined);
    const agent = new Agent({ keepAlive: true });
    cleanups.push(() => agent.destroy());
    const received = new Promise((resolve) => server.once('request', resolve));
    const body = get(port, agent);
    const disconnected = expect(body).rejects.toMatchObject({
      code: 'ECONNRESET',
    });
    await received;
    const closed = new Promise((resolve) => server.once('close', resolve));
    const onFinished = vi.fn<(result: ShutdownResult) => void>();

    createShutdown(server, 50, onFinished)();

    await disconnected;
    await closed;
    expect(onFinished.mock.calls).toEqual([['timed-out']]);
  });
});
