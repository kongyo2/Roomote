#!/usr/bin/env node

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractChangelogSection, readCurrentProductVersion } from './lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '../..');

const versionArg = process.argv[2];
const version = versionArg || readCurrentProductVersion(repoRoot);
const changelogPath = join(repoRoot, 'CHANGELOG.md');

if (!existsSync(changelogPath)) {
  process.exit(0);
}

const section = extractChangelogSection(
  readFileSync(changelogPath, 'utf8'),
  version,
);
if (section) {
  process.stdout.write(section);
  if (!section.endsWith('\n')) process.stdout.write('\n');
}
