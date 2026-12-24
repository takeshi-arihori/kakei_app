import type { Server } from 'node:http';
import { isIP } from 'node:net';

/** 通常mainが待ち受けるAddress。 */
export interface ListenConfig {
  /** 待受Interface。名前解決に左右されないよう、IPアドレスだけを持つ。 */
  readonly hostname: string;
  /** 待受Port。1〜65535。 */
  readonly port: number;
}

/**
 * 環境変数から待受Addressを読む。外部へ公開するInterfaceは、`HOST`の明示がなければ選ばない（#294）。
 * @param env 未検証の環境変数。`HOST`と`PORT`だけを読む。
 * @returns 検証済みの待受Address。未指定は`127.0.0.1`と3001。
 * @throws `HOST`がIPアドレスでない、または`PORT`が範囲外のとき。文言に入力値を含めない。
 */
export const readListenConfig = (env: NodeJS.ProcessEnv): ListenConfig => {
  const hostname = env.HOST ?? '127.0.0.1';
  if (isIP(hostname) === 0)
    throw new Error('HOSTはIPv4またはIPv6アドレスで指定してください');

  const rawPort = env.PORT ?? '3001';
  const port = Number(rawPort);
  // Numberは空文字、空白、指数・16進表記も数値にするので、表記を先に限定する。
  if (!/^[1-9]\d*$/.test(rawPort) || port > 65_535)
    throw new Error('PORTは1〜65535の10進整数で指定してください');

  return { hostname, port };
};

/** 停止の結果。`timed-out`は、期限までに閉じなかった接続を強制的に閉じたことを表す。 */
export type ShutdownResult = 'completed' | 'timed-out';

/**
 * 期限付きの停止処理を作る。
 * @param server 停止するHTTP Server。処理中のRequestを数え漏らさないよう、待受を始める前に渡す。
 * @param graceMs 処理中のRequestを待つ上限（ミリ秒）。
 * @param onFinished 停止の結果を1回だけ受け取る。
 * @returns 停止を始める関数。複数のSignalから呼ばれても、2回目以降は何もしない。
 */
export const createShutdown = (
  server: Server,
  graceMs: number,
  onFinished: (result: ShutdownResult) => void,
): (() => void) => {
  let started = false;
  // closeが閉じるのは呼出し時点で待機中の接続だけなので、その後に応答を終えたKeep-Alive接続も閉じる。
  server.on('request', (_request, response) => {
    response.once('close', () => {
      if (started) setImmediate(() => server.closeIdleConnections());
    });
  });
  return () => {
    // 停止済みServerへのcloseは即座にcallbackを呼ぶため、再実行すると待機の途中で完了扱いになる。
    if (started) return;
    started = true;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      server.closeAllConnections();
      onFinished('timed-out');
    }, graceMs);
    server.close(() => {
      if (timedOut) return;
      clearTimeout(timer);
      onFinished('completed');
    });
  };
};
