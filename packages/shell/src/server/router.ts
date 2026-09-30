import { initTRPC } from '@trpc/server';
import { INDEX_FORMAT_VERSION } from '@rocky/core';

const t = initTRPC.create();

export const appRouter = t.router({
  health: t.procedure.query(() => ({
    ok: true,
    indexFormatVersion: INDEX_FORMAT_VERSION,
  })),
});