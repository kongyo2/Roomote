import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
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
const readWorkflow = (name) =>
  readFileSync(join(repoRoot, '.github/workflows', name), 'utf8');
const source = readWorkflow('pages.yml');
const workflow = YAML.parse(source);
const job = workflow.jobs.deploy;
const stepNamed = (name) => job.steps.find((step) => step.name === name);

function runStep(t, name, { fakes, env, prepare }) {
  const root = mkdtempSync(join(tmpdir(), 'roomote-pages-workflow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'bin'));
  for (const [command, body] of Object.entries(fakes)) {
    writeFileSync(join(root, 'bin', command), `#!/usr/bin/env bash\n${body}`, {
      mode: 0o755,
    });
  }
  prepare?.(root);
  writeFileSync(join(root, 'output'), '');
  const result = spawnSync('bash', ['-c', stepNamed(name).run], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      GITHUB_OUTPUT: join(root, 'output'),
      GITHUB_REPOSITORY: 'example-owner/Example',
      GITHUB_SERVER_URL: 'https://github.com',
    },
  });
  return { ...result, output: readFileSync(join(root, 'output'), 'utf8') };
}

test('the site follows image publishes of develop and never runs upstream', () => {
  const publish = YAML.parse(readWorkflow('publish-ghcr.yml'));
  assert.deepEqual(workflow.on, {
    workflow_run: {
      workflows: [publish.name],
      types: ['completed'],
      branches: ['develop'],
    },
    workflow_dispatch: null,
  });
  assert.equal(
    job.if.replace(/\s+/g, ' '),
    "github.repository != 'RooCodeInc/Roomote' && (github.event_name == 'workflow_dispatch' || github.event.workflow_run.conclusion == 'success')",
  );
  assert.deepEqual(workflow.concurrency, {
    group: 'pages',
    'cancel-in-progress': false,
  });
  assert.doesNotMatch(source, /kongyo2/i);
  assert.doesNotMatch(source, /secrets\./);
});

test('only the deploy job may publish the site', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(workflow.jobs), ['deploy']);
  assert.deepEqual(job.permissions, {
    contents: 'read',
    pages: 'write',
    'id-token': 'write',
  });
  assert.equal(job.environment.name, 'github-pages');
  assert.ok(job['timeout-minutes'] > 0);
});

test('the built directory is the one that is deployed', () => {
  const checkout = job.steps.find((step) =>
    step.uses?.startsWith('actions/checkout@'),
  );
  assert.equal(checkout.with.ref, 'develop');
  // build-site.sh looks at the newest 50 commits.
  assert.ok(checkout.with['fetch-depth'] >= 50);

  const upload = job.steps.find((step) =>
    step.uses?.startsWith('actions/upload-pages-artifact@'),
  );
  const deploy = job.steps.find((step) =>
    step.uses?.startsWith('actions/deploy-pages@'),
  );
  assert.match(upload.with.name, /github\.run_attempt/);
  assert.equal(deploy.with.artifact_name, upload.with.name);
  assert.equal(deploy.id, 'deployment');
  assert.ok(stepNamed('Build the site').run.endsWith(` ${upload.with.path}`));
});

test('a wrong Pages source stops the run and names the setting', (t) => {
  // The fake applies the real filter to a canned API answer.
  const check = (answer) =>
    runStep(t, 'Check the Pages source', {
      fakes: {
        gh: `[ "$1 $2 $3" = 'api repos/example-owner/Example/pages --jq' ] || exit 9
[ -n "$FAKE_ANSWER" ] || { echo '{"message":"Not Found"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
jq -r "$4" <<<"$FAKE_ANSWER"
`,
      },
      env: { FAKE_ANSWER: answer && JSON.stringify(answer) },
    });
  const html_url = 'https://example-owner.github.io/Example/';

  const good = check({ build_type: 'workflow', html_url });
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(good.output, `url=${html_url}\n`);

  for (const answer of [
    '',
    { build_type: 'legacy', html_url },
    { build_type: null, html_url },
  ]) {
    const bad = check(answer);
    assert.equal(bad.status, 1);
    assert.match(
      bad.stdout,
      /^::error::.*https:\/\/github\.com\/example-owner\/Example\/settings\/pages.*"Build and deployment".*Source.*"GitHub Actions"/m,
    );
    assert.equal(bad.output, '');
  }
});

test('the run succeeds only when the live site serves every built file', (t) => {
  const verify = (live) =>
    runStep(t, 'Verify the live site', {
      fakes: {
        sleep: 'echo >>sleeps\n',
        // Serves live/, or _site/ after FAKE_DELAY waits.
        curl: `url="\${!#}"
root=live
[ "$(wc -l <sleeps)" -lt "$FAKE_DELAY" ] || root=_site
path="$root/\${url#https://example-owner.github.io/Example/}"
[ -f "$path" ] || exit 22
cat "$path"
`,
      },
      env: {
        FAKE_DELAY: live.delay,
        SITE_URL: 'https://example-owner.github.io/Example/',
      },
      prepare(root) {
        writeFileSync(join(root, 'sleeps'), '');
        for (const [directory, journal] of [
          ['_site', 'new'],
          ['live', live.journal],
        ]) {
          mkdirSync(join(root, directory, 'raw'), { recursive: true });
          writeFileSync(join(root, directory, 'latest-version'), 'develop-1\n');
          if (journal) {
            writeFileSync(join(root, directory, 'raw/_journal.json'), journal);
          }
        }
      },
    });
  assert.equal(verify({ journal: 'new', delay: '999' }).status, 0);
  assert.equal(verify({ journal: 'old', delay: '3' }).status, 0);
  for (const journal of ['old', undefined]) {
    const result = verify({ journal, delay: '999' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /::error::.*raw\/_journal\.json/);
  }
});
