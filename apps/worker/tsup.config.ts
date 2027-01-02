import { createRequire } from 'node:module';
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { defineConfig } from 'tsup';

const nodeRequire = createRequire(import.meta.url);
const jsdomEntry = nodeRequire.resolve('jsdom');
const jsdomSyncWorkerEntry = join(
  dirname(jsdomEntry),
  'jsdom/living/xhr/xhr-sync-worker.js',
);

export default defineConfig({
  entry: {
    worker: 'scripts/worker.ts',
    judgement: 'src/run-task/judgement-cli.ts',
    'mcp/roomote-mcp-server/index': 'src/mcp/roomote-mcp-server/index.ts',
    'mcp/roomote-mcp-server/xhr-sync-worker': jsdomSyncWorkerEntry,
  },
  format: ['esm'],
  dts: false,
  splitting: false,
  sourcemap: true,
  minify: process.env.NODE_ENV === 'production',
  keepNames: true,
  clean: true,
  outDir: 'dist',
  async onSuccess() {
    const packageRoot = dirname(
      dirname(nodeRequire.resolve('@roo-code/judgement')),
    );
    const target = join('dist', 'skills', 'judgement');
    await mkdir(dirname(target), { recursive: true });
    await cp(join(packageRoot, 'skills', 'judgement'), target, {
      recursive: true,
    });
  },
  noExternal: [/.*/],
  platform: 'node',
  banner: {
    js: `import { createRequire as __createRequire } from 'module';const require = __createRequire(import.meta.url);`,
  },
  esbuildOptions(options) {
    options.external = [...(options.external ?? []), 'node-pty'];
  },
});
