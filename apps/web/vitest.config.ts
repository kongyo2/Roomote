import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const globalDbStateTests = [
  'src/trpc/commands/snapshots/provider-cleanup.db.test.ts',
  'src/trpc/commands/task-models/model-fallbacks.db.test.ts',
];

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
      vscode: resolve(__dirname, './src/__mocks__/vscode.ts'),
    },
  },
  test: {
    globals: true,
    watch: false,
    reporters: ['dot'],
    projects: [
      {
        extends: true,
        test: {
          name: 'server',
          include: [
            'src/**/*.test.{js,jsx,ts,tsx}',
            'src/**/*.server.test.{js,jsx,ts,tsx}',
            '!src/**/*.client.test.{js,jsx,ts,tsx}',
            '!src/{hooks,components}/**/*.test.{js,jsx,ts,tsx}',
          ],
          environment: 'node',
          exclude: globalDbStateTests,
          maxWorkers: 4,
          globalSetup: './vitest.setup.server.ts',
          setupFiles: './vitest.setup.mocks.ts',
        },
      },
      {
        extends: true,
        test: {
          name: 'server-global-db-state',
          include: globalDbStateTests,
          environment: 'node',
          globalSetup: './vitest.setup.server.ts',
          setupFiles: './vitest.setup.mocks.ts',
          sequence: { groupOrder: 1 },
          fileParallelism: false,
          maxWorkers: 1,
        },
      },
      {
        extends: true,
        resolve: {
          alias: {
            'react-resizable-panels': resolve(
              __dirname,
              'node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.esm.js',
            ),
          },
        },
        test: {
          name: 'client',
          include: [
            'src/**/*.client.test.{js,jsx,ts,tsx}',
            'src/{hooks,components}/**/*.test.{js,jsx,ts,tsx}',
          ],
          environment: 'jsdom',
          maxWorkers: 4,
          setupFiles: './vitest.setup.client.ts',
        },
      },
    ],
  },
});
