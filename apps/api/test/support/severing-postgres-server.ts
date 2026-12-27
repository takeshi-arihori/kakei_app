import { createServer, Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

import { Pool } from 'pg';

/**
 * 接続を切る時点。
 * - `queryの実行中`: 最初の接続の`BEGIN`へ応答せずに切る。
 * - `queryを実行していない間`: `BEGIN`へ応答した後、次のqueryより前に、PostgreSQLの
 *   `pg_terminate_backend`と同じFATALを送って切る。
 * - `切らない`: すべてのqueryへ空の結果を返す。
 */
export type SeveringPoint =
  'queryの実行中' | 'queryを実行していない間' | '切らない';

const message = (type: string, body: Buffer = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const READY = message('Z', Buffer.from('I'));
const COMPLETE = message('C', Buffer.from('SELECT 0\0'));
const FATAL = message(
  'E',
  Buffer.from('SFATAL\0VFATAL\0C57P01\0Mterminating connection\0\0'),
);
/** Clientのmessage種別ごとの、行のない成功応答。 */
const REPLIES: Readonly<Record<string, Buffer>> = {
  Q: Buffer.concat([COMPLETE, READY]),
  P: message('1'),
  B: message('2'),
  D: message('n'),
  E: COMPLETE,
  S: READY,
};

/** `pg`のClientが使う範囲だけPostgreSQLの通信へ応答し、最初の接続だけを切るServer。 */
const startServer = async (point: SeveringPoint) => {
  /** 接続ごとに受け取った単純queryのSQL。 */
  const statements: string[][] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    const received: string[] = [];
    const severs = statements.push(received) === 1 && point !== '切らない';
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let started = false;
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        // 最初のmessageだけは種別の1 byteを持たない。
        const head = started ? 1 : 0;
        if (buffer.length < head + 4) return;
        const end = head + buffer.readInt32BE(head);
        if (buffer.length < end) return;
        const type = buffer.toString('latin1', 0, head);
        const body = buffer.subarray(head + 4, end);
        buffer = buffer.subarray(end);
        if (!started) {
          started = true;
          socket.write(Buffer.concat([message('R', Buffer.alloc(4)), READY]));
          continue;
        }
        if (type === 'X') {
          socket.end();
          return;
        }
        if (type === 'Q')
          received.push(body.toString('utf8', 0, body.length - 1));
        if (severs && type === 'Q' && received.at(-1)?.startsWith('BEGIN')) {
          if (point === 'queryの実行中') socket.destroy();
          else socket.end(Buffer.concat([REPLIES.Q, FATAL]));
          return;
        }
        socket.write(REPLIES[type] ?? Buffer.alloc(0));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    statements,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
};

/** 貸出し中に最初の接続が切れる、実際の`pg`のPoolと、その観測結果。 */
export interface SeveringPool {
  /** 1接続だけを持つPool。待機中の接続の障害は、Compositionと同じく監視する。 */
  readonly pool: Pool;
  /** 接続ごとに受け取った単純queryのSQL。長さはServerへの接続回数と同じ。 */
  readonly statements: readonly (readonly string[])[];
  /** 接続を貸し出すたびに数えた、Clientの`error`の監視の数。 */
  readonly listenersOnAcquire: readonly number[];
  /** 受け手がなくProcessへ届いたError。Productionではこの時点でProcessが終了する。 */
  readonly uncaught: readonly unknown[];
  /** Poolと偽Serverを閉じ、Processの監視を外す。 */
  close(): Promise<void>;
}

/**
 * @param point 最初の接続を切る時点。
 * @returns 切断を起こすPool。実PostgreSQLへは接続しない。
 */
export const openSeveringPool = async (
  point: SeveringPoint,
): Promise<SeveringPool> => {
  const server = await startServer(point);
  const uncaught: unknown[] = [];
  const recordUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtException', recordUncaught);

  let disconnected: Promise<void> | undefined;
  const pool = new Pool({
    host: '127.0.0.1',
    port: server.port,
    user: 'synthetic',
    database: 'synthetic',
    max: 1,
    stream: () => {
      const socket = new Socket();
      // `pg`より先に登録し、`pg`の処理が例外で終わっても切断を待てるようにする。
      disconnected ??= new Promise((resolve) =>
        socket.once('close', () => setImmediate(resolve)),
      );
      return socket;
    },
  });
  pool.on('error', () => undefined);

  let connected = 0;
  pool.on('connect', (client) => {
    connected += 1;
    if (connected > 1 || point !== 'queryを実行していない間') return;
    // `BEGIN`の成功を受け取った呼出し側が次へ進む前に、切断がClientへ届き終えるのを待つ。
    const query = client.query.bind(client) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    client.query = (async (...args: unknown[]) => {
      const result = await query(...args);
      if (String(args[0]).startsWith('BEGIN')) await disconnected;
      return result;
    }) as typeof client.query;
  });
  const listenersOnAcquire: number[] = [];
  pool.on('acquire', (client) =>
    listenersOnAcquire.push(client.listenerCount('error')),
  );

  return {
    pool,
    statements: server.statements,
    listenersOnAcquire,
    uncaught,
    close: async () => {
      const ended = pool.end();
      // Errorの受け手がないと`pg`の後始末が途中で終わり、Poolの終了が戻らない。
      if (uncaught.length === 0) await ended;
      await server.close();
      process.off('uncaughtException', recordUncaught);
    },
  };
};
