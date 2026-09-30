import { create } from 'zustand';
import type { HealthStatus } from '../shared/api';
import { trpc } from './trpc';

export type Route = string | null;

export interface ShellState {
  route: Route;
  navigate: (route: Route) => void;
  health: HealthStatus | null;
  ping: () => Promise<void>;
}

function readCurrentRoute(): Route {
  const path = window.location.pathname.replace(/^\/+/, '');
  return path.length > 0 ? path : null;
}

export const useShellStore = create<ShellState>((set) => ({
  route: readCurrentRoute(),
  navigate: (route) => {
    const url = route === null ? '/' : `/${route}`;
    window.history.pushState(null, '', url);
    set({ route });
  },
  health: null,
  ping: async () => {
    const health = await trpc.health.query().catch(() => null);
    set({ health });
  },
}));

window.addEventListener('popstate', () => {
  useShellStore.setState({ route: readCurrentRoute() });
});