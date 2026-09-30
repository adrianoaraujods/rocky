import { createTRPCClient, httpBatchLink } from '@trpc/client';
import type { AppRouter } from '../shared/api';

export const trpc = createTRPCClient<AppRouter>({
  links: [httpBatchLink({ url: '/trpc' })],
});