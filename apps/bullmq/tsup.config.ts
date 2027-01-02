import { createRequire } from 'node:module';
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
    index: 'src/index.ts',
    'release-announcement': 'src/release-announcement.ts',
    'xhr-sync-worker': jsdomSyncWorkerEntry,
  },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: false,
  minify: process.env.NODE_ENV === 'production',
  keepNames: true,
  noExternal: [/.*/],
  banner: {
    js: `import { createRequire as __createRequire } from 'module';const require = __createRequire(import.meta.url);`,
  },
});
