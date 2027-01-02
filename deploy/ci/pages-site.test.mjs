import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dirname, join, resolve } from 'node:path';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

// Runs the real build-site.sh against a temporary git repository. Only the
// registry, asked through curl, is replaced.

const deployRoot = resolve(import.meta.dirname, '..');
const buildScript = join(deployRoot, 'pages/build-site.sh');
const landingPage = readFileSync(join(deployRoot, 'pages/index.html'), 'utf8');

const siteUrl = 'https://example-owner.github.io/Example';
const images = [
  'roomote-app',
  'roomote-worker',
  'roomote-gbrain',
  'roomote-judgment',
];
const mirrored = [
  'deploy/host/roomote',
  'deploy/compose/docker-compose.prod.yml',
  'deploy/caddy/Caddyfile',
  'packages/db/drizzle/meta/_journal.json',
];

const fakeCurl = `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE_ROOT/curl.log"
url="\${!#}"
case "$url" in
  'https://ghcr.io/token?scope=repository:example-owner/'*:pull)
    image="\${url##*/}"
    image="\${image%:pull}"
    if grep -qx "$image" "$FAKE_ROOT/private"; then
      echo 'curl: (22) The requested URL returned error: 401' >&2
      exit 22
    fi
    printf '{"token":"token-for-%s"}' "$image"
    ;;
  https://ghcr.io/v2/example-owner/*/manifests/*)
    image="\${url#https://ghcr.io/v2/example-owner/}"
    image="\${image%%/*}"
    [[ "$*" == *"Authorization: Bearer token-for-$image "* ]] || exit 9
    if [ -n "\${FAKE_STATUS:-}" ]; then
      printf '%s' "$FAKE_STATUS"
      [ "$FAKE_STATUS" != 000 ] || exit 6
    elif grep -qxF "$image:\${url##*/}" "$FAKE_ROOT/published"; then
      printf 200
    else
      printf 404
    fi
    ;;
  *) exit 9 ;;
esac
`;

const tagOf = (commit) => `develop-${commit.slice(0, 8)}`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'roomote-pages-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repository = join(root, 'repository');
  const bin = join(root, 'bin');
  const output = join(root, 'site');
  mkdirSync(repository);
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), fakeCurl, { mode: 0o755 });
  writeFileSync(join(root, 'curl.log'), '');
  writeFileSync(join(root, 'private'), '');
  writeFileSync(join(root, 'published'), '');

  // Every call gets a later second: commits with equal dates have no order.
  let clock = Date.parse('2026-01-01T00:00:00Z') / 1000;
  const git = (...args) => {
    clock += 1;
    const date = `${clock} +0000`;
    const result = spawnSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      {
        cwd: repository,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet', '--initial-branch=develop');

  const write = (path, content) => {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), content);
  };
  // Every file names the commit it belongs to.
  const commit = (label, { installerSite = true } = {}) => {
    for (const path of mirrored) write(path, `${path} of ${label}\n`);
    write('deploy/install.sh', `install of ${label}\n`);
    if (installerSite) {
      write('deploy/migrate.sh', `migrate of ${label}\n`);
      write('deploy/pages/index.html', landingPage);
    }
    git('add', '--all');
    git('commit', '--quiet', '--message', label);
    return git('rev-parse', 'HEAD');
  };
  const publish = (sha, names = images) =>
    writeFileSync(
      join(root, 'published'),
      names.map((image) => `${image}:${tagOf(sha)}\n`).join(''),
      { flag: 'a' },
    );
  const build = ({
    env = {},
    args = ['Example-Owner/Example', `${siteUrl}/`, output],
  } = {}) =>
    spawnSync('bash', [buildScript, ...args], {
      cwd: repository,
      encoding: 'utf8',
      env: {
        ...process.env,
        SITE_FILES_REF: '',
        SITE_REF: 'develop',
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_ROOT: root,
      },
    });
  const site = (path) => readFileSync(join(output, path), 'utf8');
  const files = () =>
    readdirSync(output, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        join(entry.parentPath, entry.name).slice(output.length + 1),
      )
      .sort();
  return { root, git, write, commit, publish, build, site, files, output };
}

test('serves the newest build whose four images are all public', (t) => {
  const { root, commit, publish, build, site, files } = fixture(t);
  const older = commit('older');
  publish(older);
  const newest = commit('newest');
  publish(newest);
  publish(commit('partial'), images.slice(0, 3));
  commit('unpublished');

  const result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(site('latest-version'), `${tagOf(newest)}\n`);
  assert.equal(site('install.sh'), 'install of newest\n');
  assert.equal(site('migrate.sh'), 'migrate of newest\n');
  for (const [label, sha] of [
    ['newest', newest],
    ['older', older],
  ]) {
    for (const path of mirrored) {
      assert.equal(site(`raw/${tagOf(sha)}/${path}`), `${path} of ${label}\n`);
    }
  }
  assert.deepEqual(
    files(),
    [
      'index.html',
      'install.sh',
      'latest-version',
      'migrate.sh',
      ...[newest, older].flatMap((sha) =>
        mirrored.map((path) => `raw/${tagOf(sha)}/${path}`),
      ),
    ].sort(),
  );

  const page = site('index.html');
  assert.doesNotMatch(page, /@[A-Z_]+@/);
  assert.ok(page.includes(`curl -fsSL ${siteUrl}/migrate.sh | sudo bash`));
  assert.ok(page.includes(`curl -fsSL ${siteUrl}/install.sh | sudo bash`));
  assert.ok(
    page.includes(
      `https://github.com/Example-Owner/Example/commit/${newest}">${tagOf(newest)}<`,
    ),
  );
  assert.match(readFileSync(join(root, 'curl.log'), 'utf8'), /--head/);
});

test('keeps the files of the five newest published builds', (t) => {
  const { commit, publish, build, output } = fixture(t);
  const published = [];
  for (let index = 0; index < 7; index += 1) {
    const sha = commit(`build ${index}`);
    publish(sha);
    published.unshift(sha);
    commit(`gap ${index}`);
  }
  const result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    readdirSync(join(output, 'raw')).sort(),
    published.slice(0, 5).map(tagOf).sort(),
  );
});

test('follows only the first parent of a merge', (t) => {
  const { git, commit, publish, build, site, output } = fixture(t);
  const base = commit('base');
  publish(base);
  git('switch', '--quiet', '--create', 'topic');
  publish(commit('topic'));
  git('switch', '--quiet', 'develop');
  git('merge', '--quiet', '--no-ff', '--message', 'merge', 'topic');
  const result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(site('latest-version'), `${tagOf(base)}\n`);
  assert.deepEqual(readdirSync(join(output, 'raw')), [tagOf(base)]);
});

test('names the package that is not public and builds nothing', (t) => {
  const { root, commit, publish, build, output } = fixture(t);
  publish(commit('build'));
  writeFileSync(join(root, 'private'), 'roomote-judgment\n');
  const result = build();
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /^::error::ghcr\.io\/example-owner\/roomote-judgment .*visibility/m,
  );
  assert.equal(existsSync(output), false);
});

test('stops when the registry gives no clear answer', (t) => {
  const { commit, publish, build, output } = fixture(t);
  publish(commit('build'));
  for (const status of ['000', '401', '429', '503']) {
    const result = build({ env: { FAKE_STATUS: status } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`::error::.*answered ${status} `));
    assert.equal(existsSync(output), false);
  }
});

test('stops when there is no build to serve', (t) => {
  const { commit, build, output } = fixture(t);
  commit('unpublished');
  let result = build();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::None of the newest 50 .*images/);
  result = build({ env: { SITE_REF: 'no-such-branch' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::no-such-branch is not a commit/);
  assert.equal(existsSync(output), false);
});

test('waits for a build that contains the installer site', (t) => {
  const { commit, publish, build, site, output } = fixture(t);
  const before = commit('before', { installerSite: false });
  publish(before);
  const after = commit('after');
  const result = build();
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    new RegExp(`::error::${tagOf(before)} predates the installer site`),
  );
  assert.equal(existsSync(output), false);

  // A rehearsal serves unmerged files under the published tag.
  const rehearsal = build({ env: { SITE_FILES_REF: after } });
  assert.equal(rehearsal.status, 0, rehearsal.stderr);
  assert.equal(site('latest-version'), `${tagOf(before)}\n`);
  assert.equal(site('migrate.sh'), 'migrate of after\n');
  for (const path of mirrored) {
    assert.equal(site(`raw/${tagOf(before)}/${path}`), `${path} of after\n`);
  }
});

test('refuses unsafe arguments and an output directory with files', (t) => {
  const { commit, publish, build, write, output, root } = fixture(t);
  publish(commit('build'));
  for (const [repository, url] of [
    ['Example-Owner', siteUrl],
    ['Example-Owner/Example/more', siteUrl],
    ['Example-Owner/Ex|ample', siteUrl],
    ['Example-Owner/Example', 'http://roomote.example.com'],
    ['Example-Owner/Example', `${siteUrl}/"><script>`],
    ['Example-Owner/Example', `${siteUrl}/a&b`],
  ]) {
    const result = build({ args: [repository, url, output] });
    assert.equal(result.status, 1, `${repository} ${url}`);
    assert.match(result.stderr, /::error::/);
  }
  assert.equal(build({ args: ['Example-Owner/Example'] }).status, 1);
  assert.equal(readFileSync(join(root, 'curl.log'), 'utf8'), '');

  write('../site/keep', 'mine');
  const result = build();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::.* is not empty/);
  assert.deepEqual(readdirSync(output), ['keep']);

  // mktemp -d and a local server are enough to try the site.
  const empty = join(root, 'empty');
  mkdirSync(empty);
  const local = build({
    args: ['Example-Owner/Example', 'http://127.0.0.1:8099', empty],
  });
  assert.equal(local.status, 0, local.stderr);
});
