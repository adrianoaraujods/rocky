import { useEffect } from 'react';
import { useShellStore } from './store';

export function App() {
  const route = useShellStore((state) => state.route);
  const health = useShellStore((state) => state.health);
  const ping = useShellStore((state) => state.ping);

  useEffect(() => {
    ping();
  }, [ping]);

  const status = health === null ? 'connecting…' : health.ok ? 'connected' : 'unreachable';

  return (
    <main>
      <h1>Rocky</h1>
      <p>route: {route ?? '/'}</p>
      <p>
        server {status}
        {health !== null ? ` (index format v${health.indexFormatVersion})` : ''}
      </p>
    </main>
  );
}