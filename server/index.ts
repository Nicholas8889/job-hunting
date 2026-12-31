import { serve } from '@hono/node-server';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';

async function main(): Promise<void> {
  const { app, store } = await createApp({
    serveStaticFiles: true,
    localWorkspace: HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost',
  });

  const server = serve(
    {
      fetch: app.fetch,
      port: PORT,
      hostname: HOST,
    },
    (info) => {
      console.log(
        `[server] Job Hunting MVP (${store.driver} NoSQL) listening on http://${info.address}:${info.port}`
      );
    }
  );

  function shutdown(): void {
    server.close(() => {
      void store.close().finally(() => {
        process.exit(0);
      });
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
