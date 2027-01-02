import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveJudgementCli } from './repository-judgement';

export function judgementBinDir(homeDir: string) {
  return join(homeDir, '.roomote', 'judgement', 'bin');
}

export function clearJudgementCommand(homeDir: string) {
  const roomote = join(homeDir, '.roomote');
  const stat = lstatSync(roomote, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new Error('Unsafe task command directory');
  }
  rmSync(join(roomote, 'judgement'), { recursive: true, force: true });
}

export function installJudgementCommand(
  homeDir: string,
  env: NodeJS.ProcessEnv,
) {
  const cli = resolveJudgementCli();
  if (!cli) throw new Error('Bundled Judgement CLI unavailable');
  const bin = judgementBinDir(homeDir);
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'judgement'),
    `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(cli).href)});\n`,
    { mode: 0o755 },
  );
  env.PATH = [bin, env.PATH].filter(Boolean).join(delimiter);
}
