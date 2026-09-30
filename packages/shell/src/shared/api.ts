import type { inferProcedureOutput } from '@trpc/server';
import type { appRouter } from '../server/router';

export type AppRouter = typeof appRouter;

export type HealthStatus = inferProcedureOutput<AppRouter['health']>;