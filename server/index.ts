import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { openDatabase } from './db.js';

export interface StartOptions { dbFile: string; dbKey?: string; port?: number; host?: string; webDir?: string; logger?: boolean }

/** Starts the local caisse server. Binds to localhost only by default. */
export async function startServer(o: StartOptions) {
  const db = openDatabase(o.dbFile, o.dbKey);
  const app = buildApp(db, { logger: o.logger });
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
  if (o.webDir && existsSync(o.webDir)) {
    await app.register(fastifyStatic, { root: o.webDir });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? reply.status(404).send({ error: 'Introuvable' }) : reply.sendFile('index.html')));
  }
  app.addHook('onClose', async () => app.syncer.stop());
  const address = await app.listen({ port: o.port ?? 0, host: o.host ?? '127.0.0.1' });
  app.syncer.start();
  return { app, db, address };
}

// `tsx server/index.ts` for development
if (process.argv[1] && /server[\\/]index\.(ts|js|cjs)$/.test(process.argv[1])) {
  startServer({
    dbFile: process.env.CAISSE_DB ?? join(process.cwd(), 'caisse-dev.db'),
    dbKey: process.env.CAISSE_DB_KEY,
    port: Number(process.env.PORT ?? 4310),
    webDir: join(process.cwd(), 'dist', 'web'),
    logger: true,
  }).then(({ address }) => console.log(`Caisse prête sur ${address}`));
}
