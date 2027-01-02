import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const workflowPath = '.github/workflows/migration-rehearsal.yml';
const scriptPath = 'deploy/ci/migration-rehearsal.sh';
const source = readFileSync(join(repoRoot, workflowPath), 'utf8');
const workflow = YAML.parse(source);
const job = workflow.jobs.rehearse;

test('only changes to the installer and the migration start the rehearsal', () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), [
    'pull_request',
    'workflow_dispatch',
  ]);
  const { paths } = workflow.on.pull_request;
  for (const path of paths) {
    assert.ok(existsSync(join(repoRoot, path.replace(/\/\*\*$/, ''))), path);
  }
  assert.ok(paths.includes(workflowPath));
  assert.ok(paths.includes(scriptPath));
  assert.equal(job.if, "github.repository != 'RooCodeInc/Roomote'");
  assert.doesNotMatch(source, /kongyo2/i);
});

test('the rehearsal gets a disposable runner and no credentials', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(job.permissions, undefined);
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert.equal(job.steps[0].if, "runner.environment != 'github-hosted'");
  assert.match(job.steps[0].run, /exit 1/);
  const checkout = job.steps.find((step) =>
    step.uses?.startsWith('actions/checkout@'),
  );
  // build-site.sh looks at the newest 50 commits.
  assert.ok(checkout.with['fetch-depth'] >= 50);
  assert.equal(checkout.with['persist-credentials'], false);
  assert.doesNotMatch(source, /secrets\.|github\.token/);
});

test('the script refuses a machine that it was not given or that is in use', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'roomote-rehearsal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const log = join(root, 'log');
  mkdirSync(bin);
  const fakes = {
    id: 'echo "$FAKE_UID"',
    docker: `echo "docker $*" >>"$LOG"
case "$1" in
  ps) [ -z "$FAKE_DOCKER_DOWN" ] || exit 1; printf '%s' "$FAKE_CONTAINERS" ;;
  volume) printf '%s' "$FAKE_VOLUMES" ;;
esac`,
    // Nothing may get this far; if it did, it would stop here.
    git: 'echo "git $*" >>"$LOG"; exit 1',
    curl: 'echo "curl $*" >>"$LOG"; exit 1',
    systemctl: 'echo "systemctl $*" >>"$LOG"; exit 1',
  };
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, {
      mode: 0o755,
    });
  }
  const refused = (args, message, env = {}) => {
    writeFileSync(log, '');
    const result = spawnSync('bash', [join(repoRoot, scriptPath), ...args], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        TMPDIR: root,
        LOG: log,
        FAKE_UID: '0',
        FAKE_DOCKER_DOWN: '',
        FAKE_CONTAINERS: '',
        FAKE_VOLUMES: '',
        ...env,
      },
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(
      readFileSync(log, 'utf8'),
      /^(git|curl|systemctl)|docker (?!ps|volume ls)/m,
    );
  };
  const accepted = ['--disposable-host', 'example-owner/Example'];

  refused([], /usage: .*thrown away/);
  refused(['example-owner/Example'], /usage: /);
  refused(['--disposable-host', "a/b'; x"], /Not an <owner>\/<name>/);
  refused(accepted, /run with sudo/, { FAKE_UID: '1000' });
  refused(accepted, /containers or volumes exist/, { FAKE_CONTAINERS: 'c1' });
  refused(accepted, /containers or volumes exist/, {
    FAKE_VOLUMES: 'roomote_pg_data',
  });
  refused(accepted, /Docker does not answer/, { FAKE_DOCKER_DOWN: '1' });
});
