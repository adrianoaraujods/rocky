import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'core must stay DOM/server-import-free (ADR-0006)' },
            { name: 'react-dom', message: 'core must stay DOM/server-import-free (ADR-0006)' },
            { name: 'express', message: 'core must stay DOM/server-import-free (ADR-0006)' },
            { name: 'vite', message: 'core must stay DOM/server-import-free (ADR-0006)' },
            { name: 'zustand', message: 'core must stay DOM/server-import-free (ADR-0006)' },
            { name: 'jsdom', message: 'core must stay DOM/server-import-free (ADR-0006)' },
            { name: '@trpc/server', message: 'tRPC lives in the shell, never the core (ADR-0009)' },
            { name: '@trpc/client', message: 'tRPC lives in the shell, never the core (ADR-0009)' },
          ],
        },
      ],
    },
  },
  reactHooks.configs.flat['recommended-latest'],
  {
    files: ['packages/shell/src/app/**/*.{ts,tsx}'],
    plugins: { 'react-refresh': reactRefresh },
    rules: {
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
);