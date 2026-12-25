import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';

import { createApp } from './app.js';
import {
  createShutdown,
  readListenConfig,
  type ListenConfig,
} from './http-server-lifecycle.js';

// 停止猶予が10秒の実行環境でも、強制killより先に終える（#294）。
const SHUTDOWN_GRACE_MS = 8000;

const start = ({ hostname, port }: ListenConfig) => {
  const listener = getRequestListener(createApp().fetch);
  const server = createServer((incoming, outgoing) => {
    void listener(incoming, outgoing);
  });
  const shutdown = createShutdown(server, SHUTDOWN_GRACE_MS, (result) => {
    if (result === 'timed-out') console.error('API_SHUTDOWN_TIMEOUT');
    process.exit(result === 'completed' ? 0 : 1);
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  server.listen(port, hostname);
};

let config: ListenConfig | undefined;
try {
  config = readListenConfig(process.env);
} catch (error) {
  console.error(
    `API_START_FAILED: ${error instanceof Error ? error.message : '設定が不正です'}`,
  );
  process.exitCode = 1;
}
if (config) start(config);
