import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import {
  COMMON_ENV_FILE_PATH,
  ensureSourceControlTokenEnvFiles,
} from '../../lib';

import { writeCommonEnvFile } from './env-vars';

// The env file paths are derived from homedir() at module import, so the
// temporary home has to exist before the modules above are evaluated.
const { testHome } = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  return {
    testHome: fs.mkdtempSync(path.join(os.tmpdir(), 'roomote-env-shell-')),
  };
});

vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('os')>()),
  homedir: () => testHome,
}));

const PRINT_ENV =
  'printf "%s" "${FOO-MISSING}|${GH_TOKEN-MISSING}|${__ROOMOTE_ENV_LOADED-UNSET}"';

function runBash(
  flags: string,
  body: string,
  extraEnv: Record<string, string> = {},
) {
  const { status, stdout, stderr } = spawnSync('bash', [flags, body], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      HOME: testHome,
      PATH: process.env.PATH,
      BASH_ENV: COMMON_ENV_FILE_PATH,
      // Without SHLVL, Debian and Ubuntu Bash can mistake a socket stdin for
      // an rshd session and read bashrc instead of BASH_ENV.
      SHLVL: '1',
      ...extraEnv,
    },
  });

  return { status, stdout, stderr };
}

describe('common env file sourced by Bash', () => {
  beforeAll(() => {
    // Never write to the real ~/.roomote if the homedir mock stops applying.
    if (!COMMON_ENV_FILE_PATH.startsWith(testHome + sep)) {
      throw new Error(`Unexpected env file path: ${COMMON_ENV_FILE_PATH}`);
    }

    ensureSourceControlTokenEnvFiles();
    writeCommonEnvFile({ FOO: 'bar' });
    writeFileSync(join(testHome, '.roomote', 'gh-token'), 'test-gh-token');
  });

  afterAll(() => {
    rmSync(testHome, { recursive: true, force: true });
  });

  // Bash exits 0 even when it abandons BASH_ENV, so every case checks the
  // loaded values and stderr as well as the status.
  const loaded = {
    status: 0,
    stdout: 'bar|test-gh-token|UNSET',
    stderr: '',
  };

  it.each(['-euc', '-ec'])(
    'loads the full environment with bash %s',
    (flags) => {
      expect(runBash(flags, PRINT_ENV)).toEqual(loaded);
    },
  );

  it('loads when the recursion guard is inherited empty', () => {
    expect(runBash('-euc', PRINT_ENV, { __ROOMOTE_ENV_LOADED: '' })).toEqual(
      loaded,
    );
  });

  it('skips loading when the recursion guard is set', () => {
    expect(runBash('-euc', PRINT_ENV, { __ROOMOTE_ENV_LOADED: '1' })).toEqual({
      status: 0,
      stdout: 'MISSING|MISSING|1',
      stderr: '',
    });
  });

  it('can be sourced again under nounset', () => {
    expect(
      runBash('-euc', `FOO=changed; source "$BASH_ENV"; ${PRINT_ENV}`),
    ).toEqual(loaded);
  });
});
