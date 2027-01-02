#!/usr/bin/env node

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  amendProductVersion,
  applyProductVersion,
  supersedeProductVersion,
} from './lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '../..');

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const amend = args.length === 1 && args[0] === '--amend';
const supersede = args.length === 2 && args[0] === '--supersede';
const standard = args.length === 0;
if (!standard && !amend && !supersede) {
  console.error(
    'Usage: node scripts/release/apply-version.mjs [--amend | --supersede LEVEL]',
  );
  process.exit(1);
}

const result = supersede
  ? supersedeProductVersion(repoRoot, args[1])
  : amend
    ? amendProductVersion(repoRoot)
    : applyProductVersion(repoRoot);
if (!result) {
  console.log(
    `No pending changesets; nothing to ${amend ? 'amend' : 'version'}.`,
  );
  process.exit(0);
}
if (supersede) {
  console.log(
    `Superseded roomote ${result.previous} -> ${result.next} (${result.changesets.length} changeset(s): ${result.changesets.join(', ')})`,
  );
} else if (amend) {
  console.log(
    `Amended roomote ${result.version} (${result.changesets.length} changeset(s): ${result.changesets.join(', ')})`,
  );
} else {
  console.log(
    `Versioned roomote ${result.previous} -> ${result.next} (${result.changesets.length} changeset(s): ${result.changesets.join(', ')})`,
  );
}
