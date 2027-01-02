#!/usr/bin/env node

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findVersionCommit } from './lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '../..');

const version = process.argv[2];
const ref = process.argv[3] || 'HEAD';

if (!version) {
  console.error(
    'Usage: node scripts/release/find-version-commit.mjs <version> [ref]',
  );
  process.exit(1);
}

const sha = findVersionCommit({ cwd: repoRoot, version, ref });
if (!sha) {
  console.error(
    `No commit introducing version ${version} found from ${ref}; is ${version} the current version on that ref?`,
  );
  process.exit(1);
}
process.stdout.write(`${sha}\n`);
