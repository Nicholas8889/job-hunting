import type { IncomingMessage, ServerResponse } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { createApp } from '../server/app.js';

// Cache initialized Hono app across warm Vercel Function invocations
let listenerPromise: Promise<(req: IncomingMessage, res: ServerResponse) => void | Promise<void>> | null = null;

function getListener() {
  if (!listenerPromise) {
    listenerPromise = createApp({ serveStaticFiles: false }).then(({ app }) =>
      getRequestListener(app.fetch)
    );
  }
  return listenerPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const listener = await getListener();
  await listener(req, res);
}
