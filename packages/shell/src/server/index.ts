import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { createExpressMiddleware } from '@trpc/server/adapters/express';
import { appRouter } from './router';

const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT ?? 3000);
const serverDir = path.dirname(fileURLToPath(import.meta.url));
const appDist = path.resolve(serverDir, '../../dist/app');

const app = express();

app.use(express.json());
app.use('/trpc', createExpressMiddleware({ router: appRouter }));

if (isProduction) {
  app.use(express.static(appDist));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/trpc')) return next();
    res.sendFile(path.join(appDist, 'index.html'));
  });
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

app.listen(port, () => {
  console.log(
    `rocky shell listening on http://localhost:${port} (${isProduction ? 'production' : 'development'})`,
  );
});