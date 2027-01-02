import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { resolve } from 'node:path';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

// Runs the real migrate.sh, the real host CLI of this repository and an
// unmodified copy of upstream's v1.25.3 host CLI (fixtures/roomote-v1.25.3)
// against a temporary root. Only docker, curl, df and systemctl are replaced.

const deployRoot = resolve(import.meta.dirname, '..');
const migrateScript = resolve(deployRoot, 'migrate.sh');
const readDeployFile = (path) =>
  readFileSync(resolve(deployRoot, path), 'utf8');

const forkVersion = 'develop-4db204e6';
const oldVersion = 'v1.25.3';
const composeFile = 'deploy/compose/docker-compose.prod.yml';
const caddyFile = 'deploy/caddy/Caddyfile';
const cliFile = 'deploy/host/roomote';
const journalFile = 'packages/db/drizzle/meta/_journal.json';
const journal = `{
  "entries": [
    { "idx": 0,
      "when": 1700000000000,
      "tag": "0000_a" },
    { "idx": 1,
      "when": 1793704059777,
      "tag": "0001_b" }
  ]
}
`;
const forkFiles = {
  [composeFile]: readDeployFile('compose/docker-compose.prod.yml'),
  [caddyFile]: readDeployFile('caddy/Caddyfile'),
  [cliFile]: readDeployFile('host/roomote'),
  [journalFile]: journal,
};
const upstreamFiles = {
  ...forkFiles,
  [composeFile]: forkFiles[composeFile].replaceAll(
    'IMAGE_NAMESPACE:-kongyo2',
    'IMAGE_NAMESPACE:-roocodeinc',
  ),
  [cliFile]: readDeployFile('ci/fixtures/roomote-v1.25.3'),
};

const upstreamEnv = `# kept comment
ROOMOTE_REPO=RooCodeInc/Roomote
ROOMOTE_VERSION=${oldVersion}
ROOMOTE_PREVIOUS_VERSION=v1.25.2
ROOMOTE_APP_DOMAIN=roomote.example.com
IMAGE_REGISTRY=ghcr.io
IMAGE_NAMESPACE=roocodeinc
DOCKER_WORKER_IMAGE=ghcr.io/roocodeinc/roomote-worker:${oldVersion}
DOCKER_WORKER_RELEASE_PATH=/roomote/releases/worker-current.tar.gz
MODAL_BASE_IMAGE_REF=ghcr.io/roocodeinc/roomote-worker:${oldVersion}
TRPC_URL=https://roomote.example.com/_roomote-api
R_DISCORD_GATEWAY_SECRET=discord-secret
ENCRYPTION_KEY=keep=me/+$&\\n
ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET="import roomote_on_demand_wildcard_tls"
`;

const fakeCurl = `#!/usr/bin/env bash
out='' url='' arguments=" $* "
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    http*|file:*) url="$1"; shift ;;
    *) shift ;;
  esac
done
echo "curl $url" >>"$LOG"
case "$url$arguments" in https:*' --proto-redir =https '*) ;; https:*) echo 'redirects to http are allowed' >&2; exit 2 ;; esac
case "$url" in
  file://*) cp "\${url#file://}" "$out" 2>/dev/null || exit 37 ;;
  */latest-version) printf '%s\\n' "\${POINTER-${forkVersion}}" ;;
  https://get.roomote.dev/raw/*) f="$WEB/upstream/\${url#*/raw/}"
    case "$url" in *_journal.json) exit 22 ;; esac; cp "$f" "$out" 2>/dev/null || exit 22 ;;
  https://raw.githubusercontent.com/RooCodeInc/Roomote/*) cp "$WEB/upstream/\${url#*/RooCodeInc/Roomote/}" "$out" 2>/dev/null || exit 22 ;;
  https://raw.githubusercontent.com/kongyo2/Roomote/*) cp "$WEB/github/\${url#*/kongyo2/Roomote/}" "$out" 2>/dev/null || exit 22 ;;
  *.github.io/*/raw/*|http://mirror.test/raw/*)
    case "$url" in *"\${TEXT_PAGE:-none}") echo 'service unavailable' >"$out"; exit 0 ;; esac
    [ -z "\${HTML_PAGE:-}" ] || { echo '<!doctype html>' >"$out"; exit 0; }
    cp "$WEB/fork/\${url#*/raw/}" "$out" 2>/dev/null || exit 22 ;;
  *) exit 22 ;;
esac
`;

// What Compose does: its own handlers replace the ignored signals it inherits.
// The signal goes to the whole process group, as from a terminal.
const signalDuringStart = `
for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => process.exit(130));
process.kill(-process.argv[1], 'SIG' + process.argv[2]);
setTimeout(() => process.exit(0), 300);
`;

const fakeDocker = `#!/usr/bin/env bash
echo "docker $*" >>"$LOG"
env="$ROOMOTE_INSTALL_ROOT/.env"
case "$*" in
  *pg_database_size*) echo "\${DB_MB:-50}" ;;
  *psql*max*) echo "\${APPLIED:-1793704059777}"; exit "\${DB_STATUS:-0}" ;;
  *psql*) echo hash ;;
  *pg_dump*)
    if [ -n "\${KILL_BACKUP:-}" ]; then
      echo partial
      kill -9 $(pgrep -f "$ROOMOTE_INSTALL_ROOT/bin/roomote backup") "$(cat "$PID_FILE")"
      exit 1
    fi
    if [ -n "\${SIGNAL_BACKUP:-}" ]; then kill -s "$SIGNAL_BACKUP" "$(cat "$PID_FILE")"; fi
    if [ -n "\${SIGNAL_GROUP:-}" ]; then kill -s "$SIGNAL_GROUP" -- "-$(cat "$PID_FILE")"; fi
    while [ -n "\${READER_GONE:-}" ] && [ ! -e "$READER_GONE" ]; do sleep 0.05; done
    echo partial; [ -z "\${FAIL_DUMP:-}" ] ;;
  *minio-data.tar*) [ -z "\${FAIL_MINIO:-}" ] ;;
  info*) echo "\${DOCKER_ROOT:-/var/lib/docker}" ;;
  'ps -a '*) printf '%s' "\${CHECKOUT:+$CHECKOUT
}" ;;
  # A task is attached only to the network of its own.
  ps*'network='*) printf 'roomote-api-1\\n' ;;
  'ps --format {{.Names}}')
    printf '%s\\n' roomote-api-1 roomote-worker-image-1 other
    [ -n "\${TASKS_STOPPED:-}" ] || grep -q '^docker stop .*roomote-worker-1 ' "$LOG" || printf '%s\\n' roomote-worker-1 roomote-worker-1-docker ;;
  'image inspect --format'*Digests*) [ "$5" = "\${LOCAL_IMAGE:-}" ] || echo sha ;;
  'image inspect --format'*) echo id ;;
  'image inspect'*) case " \${MISSING_IMAGES:-} " in *" $3 "*) exit 1 ;; esac ;;
  'manifest inspect'*) case "$3" in *:develop-00000000) exit 1 ;; esac ;;
  # The daemon finishes a stop whose client is gone.
  'stop -t 30 roomote-worker-1 '*) [ -z "\${KILL_STOP:-}" ] || kill -9 "$(cat "$PID_FILE")" ;;
  'rename roomote-worker-1-docker '*) [ -z "\${TASK_GONE:-}" ] ;;
  'container inspect roomote-worker-1-docker'*) [ -z "\${TASK_GONE:-}" ] ;;
  'pull redis:7-alpine') [ -z "\${FAIL_REDIS_PULL:-}" ] ;;
  pull*|*'prod.yml pull') [ -z "\${FAIL_PULL:-}" ] ;;
  *'run --rm'*db-migrate*)
    # Compose before v2.39 allocates a TTY when stdout is a terminal and then
    # rejects a stdin that is not one.
    case "$*" in *' -T '*) ;; *)
      if [ -t 1 ] && [ ! -t 0 ]; then echo 'the input device is not a TTY' >&2; exit 1; fi ;;
    esac
    if [ -n "\${KILL_MIGRATE:-}" ]; then
      kill -9 $(pgrep -f "$ROOMOTE_INSTALL_ROOT/.*/deploy/host/roomote upgrade") "$(cat "$PID_FILE")"
      exit 1
    fi
    [ -z "\${FAIL_MIGRATE:-}" ] ;;
  *'up -d'*)
    echo "up with $(sed -n 's/^IMAGE_NAMESPACE=//p' "$env") $(sed -n 's/^ROOMOTE_VERSION=//p' "$env")" >>"$LOG"
    # Compose reports progress on stderr and dies when nobody reads it.
    echo 'Container roomote-web-1 Starting' >&2 || exit 255
    [ -z "\${FAIL_ALL_UP:-}" ] || exit 1
    # Everything from the migration onwards; the start after the backup works.
    if [ -n "\${FAIL_LATE_UP:-}" ] && grep -q 'run --rm.* db-migrate' "$LOG"; then exit 1; fi
    if [ -n "\${SIGNAL_START:-}" ]; then
      "$NODE" -e "$SIGNAL_SCRIPT" "$(cat "$PID_FILE")" "$SIGNAL_START" || exit
    fi
    if [ -n "\${FAIL_UP:-}" ] && grep -qx "IMAGE_NAMESPACE=$FAIL_UP" "$env"; then exit 1; fi ;;
  *' logs '*) echo "web-1 | logs of $(sed -n 's/^ROOMOTE_VERSION=//p' "$env")" ;;
  *'config --images')
    for image in app \${OPTIONAL_IMAGES:-}; do
      echo "ghcr.io/\${IMAGE_NAMESPACE:-roocodeinc}/roomote-$image:\${ROOMOTE_VERSION:-${oldVersion}}"
    done
    echo redis:7-alpine@sha256:0123 ;;
  *"$ROOMOTE_INSTALL_ROOT/docker-compose.prod.yml config")
    printf '%s\n' 'name: roomote' services: '  minio-init:' '    restart: "no"' \
      '  web:' '    restart: unless-stopped' networks: '  default:' '    name: x' ;;
  *'config --services') echo web; echo minio-init ;;
  *'ps -aq web minio-init')
    [ -n "\${NO_CONTAINERS:-}" ] || { echo cid-web; echo cid-init; } ;;
  inspect*RestartPolicy*'cid-web cid-init')
    echo "web|unless-stopped|\${WEB_STATE:-running|healthy}"; echo 'minio-init|no|exited|' ;;
  *'ps -aq minio'*|*'ps -aq redis'*) echo cid ;;
  inspect*Source*) echo "$ROOMOTE_INSTALL_ROOT/caddy" ;;
  inspect*) echo volume ;;
esac
`;

const fakeDf = `#!/bin/sh
free="\${FREE_MB:-90000}" disk=/dev/x mount=/
# A mount point of its own, which can still be a bind mount of the same disk.
case "$2" in "$DOCKER_ROOT")
  free="\${FREE_DOCKER_MB:-$free}" disk="\${DOCKER_DISK:-/dev/x}" mount="$2" ;;
esac
echo header; echo "$disk 1 1 $((free * 1024)) 1% $mount"
`;

function write(path, content, mode = 0o600) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

function createHost(t, { env = upstreamEnv } = {}) {
  const work = mkdtempSync(resolve(tmpdir(), 'roomote-migrate-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const root = resolve(work, 'root');
  const backups = resolve(root, 'backups');
  const log = resolve(work, 'log');
  const bin = resolve(work, 'bin');
  const web = resolve(work, 'web');
  const managed = {
    '.env': 0o600,
    'docker-compose.prod.yml': 0o600,
    'caddy/Caddyfile': 0o600,
    'bin/roomote': 0o755,
  };

  mkdirSync(backups, { recursive: true });
  write(resolve(root, '.env'), env);
  write(resolve(root, 'docker-compose.prod.yml'), upstreamFiles[composeFile]);
  write(resolve(root, 'caddy/Caddyfile'), upstreamFiles[caddyFile]);
  write(resolve(root, 'bin/roomote'), upstreamFiles[cliFile], 0o755);
  write(resolve(bin, 'curl'), fakeCurl, 0o755);
  write(resolve(bin, 'docker'), fakeDocker, 0o755);
  write(resolve(bin, 'df'), fakeDf, 0o755);
  write(resolve(bin, 'systemctl'), '#!/bin/sh\n', 0o755);
  for (const [name, versions, files] of [
    ['fork', [forkVersion, 'develop-00000000'], forkFiles],
    ['upstream', [oldVersion], upstreamFiles],
  ]) {
    for (const version of versions) {
      for (const [path, content] of Object.entries(files)) {
        write(resolve(web, name, version, path), content);
      }
    }
  }

  const host = {
    work,
    root,
    backups,
    web,
    log: () => readFileSync(log, 'utf8'),
    read: (path) => readFileSync(resolve(root, path), 'utf8'),
    write: (path, content) => write(resolve(root, path), content),
    snapshot: () =>
      Object.keys(managed)
        .map((path) => {
          const hash = createHash('sha256').update(host.read(path));
          const mode = statSync(resolve(root, path)).mode & 0o777;
          return `${path} ${mode.toString(8)} ${hash.digest('hex')}`;
        })
        .join('\n'),
    envLines: () => host.read('.env').split('\n'),
    leftovers: () =>
      readdirSync(backups).filter((name) =>
        /staging|\.partial$|^\.switch/.test(name),
      ),
    run: (args = [], env = {}, command) => {
      writeFileSync(log, '');
      const [file, ...rest] = command ?? [
        'bash',
        '-c',
        'echo "$$" >"$PID_FILE"; exec bash "$@"',
        'run',
        migrateScript,
        ...args,
      ];
      const result = spawnSync(file, rest, {
        encoding: 'utf8',
        timeout: 60_000,
        // No controlling terminal, also when a developer runs the tests.
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: work,
          TMPDIR: work,
          LOG: log,
          WEB: web,
          PID_FILE: resolve(work, 'pid'),
          NODE: process.execPath,
          SIGNAL_SCRIPT: signalDuringStart,
          DOCKER_ROOT: '/var/lib/docker',
          ROOMOTE_TEST_MODE: 'true',
          ROOMOTE_INSTALL_ROOT: root,
          ...env,
        },
      });
      return { ...result, output: `${result.stdout}${result.stderr}` };
    },
    // The documented form: the script on standard input, output on a terminal.
    runOnTerminal: (args, env) =>
      host.run([], env, [
        'script',
        '-qec',
        `cat '${migrateScript}' | bash -s -- ${args.join(' ')}`,
        '/dev/null',
      ]),
  };
  return host;
}

// The deployment was never touched: no service stopped or started.
function assertUntouched(host, before, result) {
  assert.notEqual(result.status, 0, result.output);
  assert.equal(host.snapshot(), before);
  assert.deepEqual(readdirSync(host.backups), []);
  assert.doesNotMatch(host.log(), /compose .* (stop|up|run|restart)\b/);
}

const upstreamRelease = {
  repo: 'RooCodeInc/Roomote',
  namespace: 'roocodeinc',
  version: oldVersion,
};
const forkRelease = {
  repo: 'kongyo2/Roomote',
  namespace: 'kongyo2',
  version: forkVersion,
};

// Last of all, and with Caddy restarted so that it reads the restored file.
function assertOldReleaseStarted(
  host,
  { namespace, version } = upstreamRelease,
) {
  assert.match(
    host.log(),
    new RegExp(
      `docker compose .* up -d --wait .*\\nup with ${namespace} ${version}\\n.* restart caddy\\n$`,
    ),
  );
}

function assertRestored(host, before, result, release = upstreamRelease) {
  assert.notEqual(result.status, 0, result.output);
  assert.equal(host.snapshot(), before, result.output);
  assert.ok(
    result.output.includes(
      `${release.repo} ${release.version} is running again`,
    ),
    result.output,
  );
  assertOldReleaseStarted(host, release);
  assert.deepEqual(host.leftovers(), []);
}

function changedKeys(before, after) {
  return [
    ...new Set(
      [
        ...before.filter((line) => !after.includes(line)),
        ...after.filter((line) => !before.includes(line)),
      ].map((line) => line.split('=')[0]),
    ),
  ].sort();
}

test('the script runs nothing when its download was cut off', () => {
  const source = readFileSync(migrateScript, 'utf8').trimEnd();
  assert.ok(source.endsWith('\n{ main "$@"; exit; }'));
  for (const length of [
    source.length - 1,
    source.length - 9,
    source.length - 15,
    Math.floor(source.length / 2),
  ]) {
    const result = spawnSync('bash', ['-s', '--', '--help'], {
      encoding: 'utf8',
      input: source.slice(0, length),
    });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
  }
  const complete = spawnSync('bash', ['-s', '--', '--help'], {
    encoding: 'utf8',
    input: source,
  });
  assert.equal(complete.status, 0, complete.stderr);
  assert.match(complete.stdout, /^usage: migrate\.sh/);
});

test('--check prints the plan with the disk numbers and changes nothing', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const result = host.run(['--check'], {
    MISSING_IMAGES: `ghcr.io/kongyo2/roomote-app:${forkVersion} ghcr.io/kongyo2/roomote-worker:${forkVersion}`,
  });

  assert.equal(result.status, 0, result.output);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /From +RooCodeInc\/Roomote v1\.25\.3/);
  assert.match(result.stdout, /To +kongyo2\/Roomote develop-4db204e6/);
  assert.match(
    result.stdout,
    /Disk +images need about 12800 MB \(90000 MB free\), backup about \d+ MB \(90000 MB free\), on the same disk/,
  );
  assert.match(result.stdout, /Offline +a few minutes for the backup/);
  assert.match(result.stdout, /1 running task container\(s\) will be stopped/);
  assert.match(result.stdout, /Check complete; nothing was changed/);
  assert.equal(host.snapshot(), before);
  assert.deepEqual(readdirSync(host.backups), []);
  assert.doesNotMatch(host.log(), / (pull|stop|up|run --rm -T) /);
});

test('the switch keeps every setting it does not own, and can go back', (t) => {
  const host = createHost(t);
  const envBefore = host.envLines();
  const result = host.run(['--yes']);

  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /Roomote now runs kongyo2\/Roomote develop-/);
  const envAfter = host.envLines();
  assert.deepEqual(changedKeys(envBefore, envAfter), [
    'DOCKER_WORKER_IMAGE',
    'IMAGE_NAMESPACE',
    'MODAL_BASE_IMAGE_REF',
    'ROOMOTE_PREVIOUS_VERSION',
    'ROOMOTE_REPO',
    'ROOMOTE_SWITCHED_FROM',
    'ROOMOTE_VERSION',
  ]);
  for (const line of [
    `ROOMOTE_VERSION=${forkVersion}`,
    'ROOMOTE_PREVIOUS_VERSION=',
    `DOCKER_WORKER_IMAGE=ghcr.io/kongyo2/roomote-worker:${forkVersion}`,
    `ROOMOTE_SWITCHED_FROM=RooCodeInc/Roomote|ghcr.io|roocodeinc|${oldVersion}`,
    'ENCRYPTION_KEY=keep=me/+$&\\n',
  ]) {
    assert.ok(envAfter.includes(line), line);
  }
  assert.equal(host.read('bin/roomote'), forkFiles[cliFile]);
  assert.equal(host.read('docker-compose.prod.yml'), forkFiles[composeFile]);
  assert.match(host.snapshot(), /^\.env 600 /);

  // Saved before anything changed, in an order that never risks data.
  const log = host.log();
  const order = [
    'roomote-worker:develop-4db204e6',
    'pg_dump --clean',
    'redis-data.tar',
    'run --rm',
    `up with kongyo2 ${forkVersion}`,
  ].map((text) => log.lastIndexOf(text));
  const firstStop = log.indexOf(' stop controller');
  const taskStop = log.indexOf(
    'docker stop -t 30 roomote-worker-1 roomote-worker-1-docker\n',
  );
  assert.ok(taskStop > firstStop && taskStop < order[1], log);
  // Roomote removes the stopped container of a dead task by its name.
  const taskRename = log.search(
    /^docker rename roomote-worker-1 roomote-worker-1-stopped-\d+$/m,
  );
  assert.ok(taskRename > taskStop && taskRename < order[1], log);
  assert.ok(log.indexOf('docker pull ghcr.io/kongyo2/') < firstStop);
  const composePull = log.search(
    /^docker compose --project-directory .* pull$/m,
  );
  assert.ok(composePull > 0 && composePull < firstStop, log);
  assert.ok(order[1] > firstStop && order[2] > order[1], log);
  assert.ok(order[4] > log.lastIndexOf('db-migrate'), log);
  const names = readdirSync(host.backups).sort();
  assert.match(
    result.stderr,
    /were not started again: roomote-worker-1-stopped-\d+ roomote-worker-1-docker-stopped-\d+\. Work that was not pushed/,
  );
  assert.match(result.stdout, /Go back +curl .* -- --back\n/);
  assert.match(result.stdout, /Update later +sudo roomote upgrade\n/);
  assert.equal(names.length, 3);
  assert.match(names[0], /^before-switch-.*\.roomote$/);
  assert.equal(names[1], `${names[0]}.passphrase`);
  assert.match(names[2], /^switch-/);
  const saved = resolve(host.backups, names[2]);
  assert.equal(readFileSync(resolve(saved, '.env'), 'utf8'), upstreamEnv);
  assert.equal(statSync(saved).mode & 0o777, 0o700);
  for (const name of names.slice(0, 2)) {
    assert.equal(statSync(resolve(host.backups, name)).mode & 0o777, 0o600);
  }
  // The CLI of the old release names the file under its temporary name.
  assert.ok(
    result.stdout.includes(`Backup complete: ${host.backups}/${names[0]}\n`),
  );
  assert.match(result.stdout, /Delete switch-\*.*they contain secrets/);
  // The printed last-resort lines name files that exist.
  assert.ok(result.stdout.includes(`${saved}/roomote`));
  // v1.25.3's restore leaves running tasks alone, so they are stopped first.
  assert.match(
    result.stdout,
    /service=controller \| xargs -r sudo docker stop\n.*name=roomote-worker- \| xargs -r sudo docker stop -t 30\n.*sudo install .*\n.*roomote restore /,
  );
  assert.ok(
    result.stdout.includes(
      `restore ${host.backups}/${names[0]} --yes --passphrase-file ${host.backups}/${names[1]}`,
    ),
  );

  const again = host.run(['--yes']);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /Nothing to do/);

  // The pointer of the old distribution must not matter on the way back.
  const back = host.run(['--back', '--yes'], { POINTER: 'v9.9.9' });
  assert.equal(back.status, 0, back.output);
  assert.match(back.stdout, /Roomote now runs RooCodeInc\/Roomote v1\.25\.3/);
  assert.doesNotMatch(host.log(), /latest-version/);
  assert.deepEqual(changedKeys(envBefore, host.envLines()), [
    'ROOMOTE_PREVIOUS_VERSION',
    'ROOMOTE_SWITCHED_FROM',
  ]);
  assert.equal(host.read('bin/roomote'), upstreamFiles[cliFile]);
  assert.equal(
    host.read('docker-compose.prod.yml'),
    upstreamFiles[composeFile],
  );

  const before = host.snapshot();
  const second = host.run(['--back', '--yes']);
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /no earlier switch is recorded/);
  assert.equal(host.snapshot(), before);
});

test('a target that migrates the database says that --back will be refused', (t) => {
  const host = createHost(t);
  const equal = host.run(['--check']);
  assert.doesNotMatch(equal.output, /database migrations|--back/);

  const added = '1800000000000';
  write(
    resolve(host.web, 'fork', forkVersion, journalFile),
    journal.replace(
      '"tag": "0001_b" }',
      `"tag": "0001_b" },\n    { "idx": 2,\n      "when": ${added},\n      "tag": "0002_c" }`,
    ),
  );
  const check = host.run(['--check']);
  assert.equal(check.status, 0, check.output);
  assert.match(check.stderr, /uses database migrations that v1\.25\.3/);
  assert.match(check.stderr, /--back will be refused/);

  const early = host.run(['--yes'], { FAIL_DUMP: '1' });
  assert.doesNotMatch(early.stderr, /may already have applied/);
  const failed = host.run(['--yes'], { FAIL_UP: 'kongyo2' });
  assert.match(
    failed.stderr,
    /v1\.25\.3 is running again[^]*may already have applied its new database/,
  );

  // The failed attempt has migrated the database already. Its backup leads
  // back, and the one of the next attempt does not.
  const env = { APPLIED: added };
  const bundles = () =>
    readdirSync(host.backups)
      .filter((name) => name.endsWith('.roomote'))
      .map((name) => `${host.backups}/${name}`);
  const [first] = bundles();
  const broken = host.run(['--yes'], { ...env, FAIL_LATE_UP: '1' });
  assert.match(broken.stderr, /of this switch already holds the newer/);
  assert.ok(broken.stderr.includes(`, or return to the backup ${first}.`));
  const result = host.run(['--yes'], env);
  assert.equal(result.status, 0, result.output);
  assert.equal(bundles().length, 3);
  assert.ok(result.stderr.includes(`only the backup ${first} leads back`));
  assert.ok(
    result.stdout.includes(`Otherwise only the backup ${first} leads back.\n`),
  );
  assert.match(
    result.stdout,
    /It holds the newer database schema and does not/,
  );
  for (const output of [broken.stderr, result.stdout]) {
    assert.deepEqual(
      [...output.matchAll(/roomote restore (\S+)/g)].map(([, name]) => name),
      [first],
    );
  }
  assert.match(result.stderr, /--back will be refused/);
  assert.match(result.stdout, /Go back +This build has a newer database/);
  assert.doesNotMatch(result.stdout, /--back$/m);

  const before = host.snapshot();
  const refused = host.run(['--back', '--yes'], env);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /database is newer/);
  assert.equal(host.snapshot(), before);
  const back = host.run(['--back', '--yes', '--allow-newer-schema'], env);
  assert.equal(back.status, 0, back.output);

  // Without the backup of the first attempt, no restore is offered.
  rmSync(first);
  const without = host.run(['--yes'], env);
  assert.equal(without.status, 0, without.output);
  assert.match(without.stderr, /earlier switch \(none was found in /);
  assert.doesNotMatch(without.output, /roomote restore|Last resort/);
});

test('the documented pipe works on a terminal with an old Compose', (t) => {
  // Negative control: this setup does show the problem.
  const control = createHost(t);
  const direct = control.run([], {}, [
    'script',
    '-qec',
    'true | docker compose run --rm db-migrate',
    '/dev/null',
  ]);
  assert.equal(direct.error, undefined, 'script(1) from util-linux is needed');
  assert.notEqual(direct.status, 0);
  assert.match(direct.output, /the input device is not a TTY/);

  const host = createHost(t);
  const there = host.runOnTerminal(['--yes']);
  assert.equal(there.status, 0, there.output);
  assert.match(host.read('.env'), /^IMAGE_NAMESPACE=kongyo2$/m);
  const back = host.runOnTerminal(['--yes', '--back']);
  assert.equal(back.status, 0, back.output);
  assert.match(host.read('.env'), /^IMAGE_NAMESPACE=roocodeinc$/m);
});

test('the installed files are the ones that were checked', (t) => {
  const host = createHost(t);
  const result = host.run(['--yes']);
  assert.equal(result.status, 0, result.output);
  const log = host.log();
  const afterBackup = log.slice(log.indexOf(' stop web '));
  assert.match(afterBackup, /curl file:\/\//);
  assert.doesNotMatch(afterBackup, /curl http/);
});

for (const [name, env, args] of [
  ['failed database dump', { FAIL_DUMP: '1' }, []],
  ['failed MinIO archive', { FAIL_MINIO: '1' }, []],
  ['failed migration', { FAIL_MIGRATE: '1' }, []],
  ['failed start of the target', { FAIL_UP: 'kongyo2' }, []],
  ['failed start without a backup', { FAIL_UP: 'kongyo2' }, ['--skip-backup']],
  ['Ctrl-C during the backup', { SIGNAL_BACKUP: 'INT' }, []],
  ['dropped connection during the backup', { SIGNAL_BACKUP: 'HUP' }, []],
  [
    'repeated Ctrl-C on a terminal',
    { SIGNAL_GROUP: 'INT', SIGNAL_START: 'INT' },
    [],
  ],
  [
    'repeated TERM to the process group',
    { SIGNAL_GROUP: 'TERM', SIGNAL_START: 'TERM' },
    [],
  ],
]) {
  test(`${name}: the old release is restored and started`, (t) => {
    const host = createHost(t);
    const before = host.snapshot();
    assertRestored(host, before, host.run(['--yes', ...args], env));
  });
}

for (const [name, env] of [
  ['failed database dump', { FAIL_DUMP: '1' }],
  ['failed migration', { FAIL_MIGRATE: '1' }],
  ['failed start of the old release', { FAIL_UP: 'roocodeinc' }],
]) {
  test(`${name} on the way back: this fork is restored and started`, (t) => {
    const host = createHost(t);
    assert.equal(host.run(['--yes']).status, 0);
    const before = host.snapshot();
    const failed = host.run(['--back', '--yes'], env);
    assertRestored(host, before, failed, forkRelease);

    // The record is still there, so that the way back can be tried again.
    const again = host.run(['--back', '--yes']);
    assert.equal(again.status, 0, again.output);
    assert.match(host.read('.env'), /^IMAGE_NAMESPACE=roocodeinc$/m);
  });
}

test('only a yes starts the switch, and nothing is downloaded before it', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const answer = (text) =>
    host.run([], {}, [
      'bash',
      '-c',
      `printf '${text}\\n' | script -qec "bash '${migrateScript}'" /dev/null`,
    ]);
  for (const text of ['', 'n']) {
    const result = answer(text);
    assertUntouched(host, before, result);
    assert.match(result.output, /Continue\? \[y\/N\]/);
    assert.match(result.output, /canceled; nothing was changed/);
    assert.doesNotMatch(host.log(), / pull/);
  }
  const noTerminal = host.run();
  assertUntouched(host, before, noTerminal);
  assert.doesNotMatch(host.log(), / pull/);

  const result = answer('y');
  assert.equal(result.status, 0, result.output);
  assert.match(host.read('.env'), /^IMAGE_NAMESPACE=kongyo2$/m);
});

test('the logs of a target that did not start are kept', (t) => {
  const host = createHost(t);
  const savedLog = () => {
    const saved = readdirSync(host.backups).find((entry) =>
      entry.startsWith('switch-'),
    );
    return resolve(host.backups, saved, 'failed-release.log');
  };
  const failed = host.run(['--yes'], { FAIL_UP: 'kongyo2' });
  assert.match(failed.output, /last log lines .*failed-release\.log/);
  assert.equal(
    readFileSync(savedLog(), 'utf8'),
    `web-1 | logs of ${forkVersion}\n`,
  );
  assert.equal(statSync(savedLog()).mode & 0o777, 0o600);

  // A failed backup does not replace any container.
  rmSync(host.backups, { recursive: true });
  const early = host.run(['--yes'], { FAIL_DUMP: '1' });
  assert.doesNotMatch(early.output, /failed-release/);
  assert.equal(existsSync(savedLog()), false);
});

test('a task container that no longer exists is not named', (t) => {
  const result = createHost(t).run(['--yes'], { TASK_GONE: '1' });
  assert.equal(result.status, 0, result.output);
  assert.match(
    result.stderr,
    /were not started again: roomote-worker-1-stopped-\d+\. /,
  );
});

test('a finished backup is named after a failed switch', (t) => {
  const host = createHost(t);
  const early = host.run(['--yes'], { FAIL_DUMP: '1' });
  assert.notEqual(early.status, 0);
  assert.doesNotMatch(early.stderr, /before-switch-|roomote restore/);
  const stoppedTasks =
    /is running again[^]*were not started again: roomote-worker-1-stopped-\d+ roomote-worker-1-docker-stopped-\d+\. /;
  assert.match(early.stderr, stoppedTasks);
  // The copy of .env is there, even without a backup.
  assert.match(
    early.stderr,
    /files in \S+\/backups\/switch-[\d-]+ contain secrets\. Delete them/,
  );

  const recovered = host.run(['--yes'], { FAIL_UP: 'kongyo2' });
  const bundleIn = (result) => {
    const [bundle] = result.stderr.match(/\/\S+\/before-switch-\S+\.roomote/);
    assert.ok(existsSync(bundle), bundle);
    assert.ok(result.stderr.includes(`passphrase in ${bundle}.passphrase`));
    assert.ok(existsSync(`${bundle}.passphrase`));
    return bundle;
  };
  bundleIn(recovered);
  assert.match(recovered.stderr, /is running again/);
  assert.doesNotMatch(recovered.stderr, /roomote restore/);

  const broken = host.run(['--yes'], { FAIL_LATE_UP: '1' });
  assert.notEqual(broken.status, 0);
  const bundle = bundleIn(broken);
  const restore = `sudo roomote restore ${bundle} --yes --passphrase-file ${bundle}.passphrase`;
  assert.ok(broken.stderr.includes(restore), broken.stderr);
  const saved = bundle.replace('/before-', '/').replace(/\.roomote$/, '');
  assert.ok(existsSync(`${saved}/roomote`));
  assert.ok(broken.stderr.includes(`sudo install -m 755 ${saved}/roomote `));

  // The next run knows it, too.
  const again = host.run(['--yes'], { FAIL_ALL_UP: '1' });
  assert.ok(again.stderr.includes(restore), again.stderr);
});

// Ctrl-C ends the tee of `migrate.sh 2>&1 | tee log` as well.
for (const [name, terminal] of [
  ['with a terminal', true],
  ['without a terminal', false],
]) {
  test(`the old release starts after the output pipe broke, ${name}`, (t) => {
    const host = createHost(t);
    const before = host.snapshot();
    const gone = resolve(host.work, 'gone');
    const status = resolve(host.work, 'status');
    const command = `{ bash '${migrateScript}' --yes; echo $? >'${status}'; } 2>&1 | { sed -u '/Backing up/q'; exec <&-; touch '${gone}'; }`;
    const result = host.run(
      [],
      { FAIL_DUMP: '1', READER_GONE: gone },
      terminal
        ? ['script', '-qec', command, '/dev/null']
        : ['bash', '-c', command],
    );

    assert.notEqual(readFileSync(status, 'utf8'), '0\n');
    assert.equal(host.snapshot(), before);
    assertOldReleaseStarted(host);
    assert.deepEqual(host.leftovers(), []);
    const saved = resolve(
      host.backups,
      readdirSync(host.backups).find((entry) => entry.startsWith('switch-')),
    );
    const recovery = resolve(saved, 'recovery.log');
    // What nobody could read on the terminal any more is kept there, too.
    assert.match(
      readFileSync(recovery, 'utf8'),
      /web-1 Starting[^]*v1\.25\.3 is running again[^]*contain secrets/,
    );
    assert.equal(statSync(recovery).mode & 0o777, 0o600);
    if (terminal) {
      assert.match(result.output, /Restoring the previous deployment from/);
      assert.match(result.output, /v1\.25\.3 is running again/);
    }
  });
}

test('a changed Caddyfile is loaded, and restored after a failure', (t) => {
  const host = createHost(t);
  // Two switches within the same second need different directories.
  write(
    resolve(host.work, 'bin/date'),
    '#!/bin/sh\necho 2027-01-02-000000\n',
    0o755,
  );
  const caddy = `${upstreamFiles[caddyFile]}# local edit\n`;
  host.write('caddy/Caddyfile', caddy);

  const check = host.run(['--check']);
  assert.match(check.stderr, /Caddyfile differs from the file published/);

  const failed = host.run(['--yes'], { FAIL_UP: 'kongyo2' });
  assert.notEqual(failed.status, 0);
  assert.equal(host.read('caddy/Caddyfile'), caddy);
  assertOldReleaseStarted(host);

  const result = host.run(['--yes']);
  assert.equal(result.status, 0, result.output);
  assert.equal(host.read('caddy/Caddyfile'), forkFiles[caddyFile]);
  assert.match(host.log(), / restart caddy\n$/);
});

test('a failed switch removes only its own leftovers, also behind a link', (t) => {
  const host = createHost(t);
  const disk = resolve(host.work, 'disk');
  rmSync(host.backups, { recursive: true });
  mkdirSync(resolve(disk, '.backup-staging.old'), { recursive: true });
  utimesSync(
    resolve(disk, '.backup-staging.old'),
    1_700_000_000,
    1_700_000_000,
  );
  symlinkSync(disk, host.backups);
  const before = host.snapshot();

  const result = host.run(['--yes'], { FAIL_DUMP: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(host.snapshot(), before);
  assertOldReleaseStarted(host);
  assert.deepEqual(host.leftovers(), ['.backup-staging.old']);
});

test('edits made after a killed switch are kept in a copy', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const killed = host.run(['--yes'], { KILL_BACKUP: '1' });
  assert.equal(killed.signal, 'SIGKILL');
  const edited = `${host.read('.env')}NEW_KEY=only-here\n`;
  const caddy = `${host.read('caddy/Caddyfile')}# later edit\n`;
  host.write('.env', edited);
  host.write('caddy/Caddyfile', caddy);

  const check = host.run(['--check']);
  assert.match(check.stderr, /edits made since: \.env Caddyfile\. Their/);
  const copies = () =>
    readdirSync(host.backups).filter((name) => name.startsWith('replaced-'));
  assert.deepEqual(copies(), []);

  // Recovering is protected against signals, too.
  const result = host.run(['--yes', '--version', 'develop-12345678'], {
    SIGNAL_START: 'TERM',
  });
  assert.match(
    result.stderr,
    /v1\.25\.3 is running again\. No data was lost\.\n[^]*could not download/,
  );
  assert.equal(host.snapshot(), before);
  assert.match(host.log(), /up with roocodeinc .*\n.* restart caddy\n/);
  assert.deepEqual(host.leftovers(), []);
  assert.equal(copies().length, 1);
  const copy = resolve(host.backups, copies()[0]);
  assert.ok(
    result.stderr.includes(` and ${copy} contain secrets. Delete them`),
    result.stderr,
  );
  assert.equal(statSync(copy).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(copy).sort(), ['.env', 'Caddyfile']);
  assert.equal(readFileSync(resolve(copy, '.env'), 'utf8'), edited);
  assert.equal(readFileSync(resolve(copy, 'Caddyfile'), 'utf8'), caddy);
});

test('nothing is restored when the current files cannot be copied', (t) => {
  const host = createHost(t);
  host.run(['--yes'], { KILL_BACKUP: '1' });
  host.write('.env', `${host.read('.env')}NEW_KEY=only-here\n`);
  const before = host.snapshot();
  write(
    resolve(host.work, 'bin/install'),
    '#!/bin/sh\ncase "$*" in */replaced-*) exit 1 ;; esac\nexec /usr/bin/install "$@"\n',
    0o755,
  );
  const result = host.run(['--yes']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /nothing was restored/);
  assert.equal(host.snapshot(), before);
  assert.doesNotMatch(host.log(), /up -d/);
  assert.ok(existsSync(resolve(host.backups, '.switch-in-progress')));
});

test('an unhealthy deployment is not switched unless asked to', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  for (const [state, text] of [
    ['running|unhealthy', 'web \\(unhealthy\\)'],
    ['restarting|', 'web \\(restarting\\)'],
    ['exited|', 'web \\(exited\\)'],
  ]) {
    const result = host.run(['--yes'], { WEB_STATE: state });
    assertUntouched(host, before, result);
    assert.match(
      result.stderr,
      new RegExp(`is not healthy: ${text}\\. Nothing`),
    );
  }
  const missing = host.run(['--yes'], { NO_CONTAINERS: '1' });
  assertUntouched(host, before, missing);
  // minio-init runs once; its container may have been pruned.
  assert.match(missing.stderr, /not healthy: web \(no container\)\. Nothing/);

  const forced = host.run(['--check', '--skip-backup'], {
    WEB_STATE: 'running|unhealthy',
  });
  assert.equal(forced.status, 0, forced.output);
  assert.match(forced.stderr, /comes back in the same state/);
});

test('the image of the volume archives is downloaded before the backup', (t) => {
  const host = createHost(t);
  const env = { MISSING_IMAGES: 'redis:7-alpine' };
  const before = host.snapshot();
  const failed = host.run(['--yes'], { ...env, FAIL_REDIS_PULL: '1' });
  assertUntouched(host, before, failed);
  assert.match(failed.stderr, /redis:7-alpine is needed for the backup/);

  const result = host.run(['--yes'], env);
  assert.equal(result.status, 0, result.output);
  const pull = host.log().indexOf('docker pull redis:7-alpine\n');
  assert.ok(pull > 0 && pull < host.log().indexOf(' stop web '));
});

test('images of optional services are checked and named', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const env = (version) => ({
    OPTIONAL_IMAGES: 'gbrain',
    MISSING_IMAGES: `ghcr.io/kongyo2/roomote-gbrain:${version}`,
  });
  const check = host.run(['--check'], env(forkVersion));
  assert.equal(check.status, 0, check.output);
  assert.match(
    check.stdout,
    /not counting ghcr\.io\/kongyo2\/roomote-gbrain:develop-4db204e6, backup/,
  );
  const missing = host.run(
    ['--yes', '--version', 'develop-00000000'],
    env('develop-00000000'),
  );
  assertUntouched(host, before, missing);
  assert.match(missing.stderr, /roomote-gbrain:develop-00000000 is not avail/);
});

test('a killed switch is put back by the next run', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const marker = resolve(host.backups, '.switch-in-progress');
  const killed = host.run(['--yes'], { KILL_BACKUP: '1' });
  assert.equal(killed.signal, 'SIGKILL');
  assert.ok(existsSync(marker));
  assert.ok(host.leftovers().some((name) => name.startsWith('.backup-stag')));

  const check = host.run(['--check']);
  assert.notEqual(check.status, 0);
  assert.match(check.output, /run without --check/);
  assert.ok(existsSync(marker));

  const envBefore = host.read('.env');
  host.write(
    '.env',
    envBefore.replace(/^ROOMOTE_VERSION=.*/m, 'ROOMOTE_VERSION=v1.26.0'),
  );
  const changed = host.run(['--yes']);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /was changed afterwards \(now v1\.26\.0\)/);
  assert.doesNotMatch(host.log(), /up -d/);

  // Half switched, and then stopped again before the next attempt.
  host.write(
    '.env',
    envBefore.replace(/^IMAGE_NAMESPACE=.*/m, 'IMAGE_NAMESPACE=kongyo2'),
  );
  const noTerminal = host.run();
  assert.notEqual(noTerminal.status, 0);
  assert.ok(existsSync(marker));
  const restored = host.run(['--yes', '--version', 'develop-00000000'], {
    MISSING_IMAGES: 'ghcr.io/kongyo2/roomote-app:develop-00000000',
  });
  assert.notEqual(restored.status, 0);
  assert.match(restored.stderr, /develop-00000000 is not available/);
  assert.match(
    restored.stderr,
    /No data was lost\.\n[^]*were not started again: roomote-worker-1-stopped-\d+ roomote-worker-1-docker-stopped-\d+\. /,
  );
  assert.match(host.log(), /up with roocodeinc v1\.25\.3/);
  assert.equal(host.snapshot(), before);
  assert.deepEqual(host.leftovers(), []);
});

test('tasks stopped by a killed switch are renamed before the old release starts', (t) => {
  for (const stopped of [true, false]) {
    const host = createHost(t);
    const killed = host.run(['--yes'], { KILL_STOP: '1' });
    assert.equal(killed.signal, 'SIGKILL');
    assert.doesNotMatch(host.log(), /^docker rename/m);

    const restored = host.run(['--yes', '--version', 'develop-12345678'], {
      TASKS_STOPPED: stopped ? '1' : '',
    });
    assert.match(restored.stderr, /is running again/);
    const log = host.log();
    const names = [...log.matchAll(/^docker rename \S+ (\S+)$/gm)];
    // A task that was not stopped after all keeps its name and keeps running.
    assert.equal(names.length, stopped ? 2 : 0, log);
    assert.equal(
      /These task containers were stopped/.test(restored.stderr),
      stopped,
    );
    for (const { 1: name, index } of names) {
      assert.match(name, /^roomote-worker-1(-docker)?-stopped-\d+$/);
      assert.ok(index < log.indexOf(' up -d '), log);
      assert.ok(restored.stderr.includes(name), restored.stderr);
    }
    assert.doesNotMatch(log, /^docker stop/m);
  }
});

test('the installed command does not finish a killed switch', (t) => {
  const host = createHost(t);
  assert.equal(host.run(['--yes']).status, 0);
  const before = host.snapshot();
  const killed = host.run(['--back', '--yes'], { KILL_MIGRATE: '1' });
  assert.equal(killed.signal, 'SIGKILL');
  assert.match(host.read('.env'), /^ROOMOTE_VERSION=v1\.25\.3$/m);

  // A way back was interrupted, so this fork's command is still installed.
  const interrupted = host.snapshot();
  for (const args of [
    ['upgrade', forkVersion, '--skip-backup'],
    ['rollback'],
  ]) {
    const refused = host.run([], {}, [
      'bash',
      resolve(host.root, 'bin/roomote'),
      ...args,
    ]);
    assert.notEqual(refused.status, 0);
    assert.match(
      refused.stderr,
      /was interrupted .*: curl -fsSL https:\/\/kongyo2\.github\.io\/Roomote\/migrate\.sh \| sudo bash\n/,
    );
    assert.equal(host.log(), '');
    assert.equal(host.snapshot(), interrupted);
  }

  const restored = host.run(['--yes']);
  assert.equal(restored.status, 0, restored.output);
  assert.match(restored.output, /develop-4db204e6 is running again/);
  assert.equal(host.snapshot(), before);
  assert.deepEqual(host.leftovers(), []);
});

test('an unfinished recovery keeps its marker for the next run', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const env = { FAIL_ALL_UP: '1', WEB_STATE: 'running|unhealthy' };
  const result = host.run(['--yes', '--skip-backup'], env);
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /did not start completely\. Not healthy: web \(unhealthy\)\. The output of Docker Compose is in .*\/recovery\.log\.\n/,
  );
  assert.match(result.stderr, /roomote-web-1 Starting\n/);
  const again = host.run(['--yes'], env);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /If Roomote works .* delete .*in-progress;/);
  assert.equal(host.snapshot(), before);
  assert.ok(existsSync(resolve(host.backups, '.switch-in-progress')));

  rmSync(
    resolve(
      host.backups,
      readdirSync(host.backups).find((name) => name.startsWith('switch-')),
      '.env',
    ),
  );
  const incomplete = host.run(['--yes']);
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /\.env is missing\. Nothing was changed/);
  assert.equal(host.snapshot(), before);
});

test('an image that the backup cannot record is refused early', (t) => {
  const image = 'roomote-worker:local';
  const host = createHost(t, {
    env: upstreamEnv.replace(
      /^DOCKER_WORKER_IMAGE=.*/m,
      `DOCKER_WORKER_IMAGE=${image}`,
    ),
  });
  const before = host.snapshot();
  const env = { LOCAL_IMAGE: image };
  const result = host.run(['--check'], env);
  assertUntouched(host, before, result);
  assert.match(result.stderr, /roomote-worker:local has no registry digest/);
  const skipped = host.run(['--check', '--skip-backup'], env);
  assert.equal(skipped.status, 0, skipped.output);
});

test('a roomote command that cannot be replaced is refused early', (t) => {
  const host = createHost(t);
  const file = resolve(host.root, 'bin/roomote');
  // Root ignores file modes, but not the immutable flag.
  if (process.getuid() === 0) {
    if (spawnSync('chattr', ['+i', file]).status !== 0) {
      t.skip('this file system has no immutable flag');
      return;
    }
  } else {
    chmodSync(resolve(host.root, 'bin'), 0o555);
  }
  try {
    const before = host.snapshot();
    const result = host.run(['--yes']);
    assertUntouched(host, before, result);
    assert.match(result.stderr, /bin\/roomote cannot be replaced/);
    assert.doesNotMatch(host.log(), / pull/);
  } finally {
    // The temporary directory has to be removable again.
    if (process.getuid() === 0) spawnSync('chattr', ['-i', file]);
    else chmodSync(resolve(host.root, 'bin'), 0o755);
  }
});

test('nothing is started when an old file cannot be put back', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const marker = resolve(host.backups, '.switch-in-progress');
  const install = resolve(host.work, 'bin/install');
  write(
    install,
    '#!/bin/sh\ncase "$*" in *.restoring) exit 1 ;; esac\nexec /usr/bin/install "$@"\n',
    0o755,
  );
  for (const [env, started] of [
    // The start after the backup, and the one that failed.
    [{ FAIL_UP: 'kongyo2' }, ['roocodeinc', 'kongyo2']],
    [{}, []],
  ]) {
    const result = host.run(['--yes'], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /The old files could not be put back/);
    assert.doesNotMatch(result.stderr, /is running again/);
    assert.ok(existsSync(marker));
    assert.deepEqual(
      [...host.log().matchAll(/^up with (\S+)/gm)].map(([, name]) => name),
      started,
    );
  }

  rmSync(install);
  const restored = host.run(['--yes', '--version', 'develop-12345678']);
  assert.notEqual(restored.status, 0);
  assert.match(restored.stderr, /is running again[^]*could not download/);
  assert.equal(host.snapshot(), before);
  assert.match(host.log(), /up with roocodeinc v1\.25\.3/);
  assert.equal(existsSync(marker), false);
});

test('the way back names what it needs when a download fails', (t) => {
  const host = createHost(t);
  assert.equal(host.run(['--yes']).status, 0);
  const before = host.snapshot();
  const names = readdirSync(host.backups);
  const refused = (env, message) => {
    const result = host.run(['--back', '--yes'], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.match(result.stderr, /try again later.*\/backups\/switch-\*/);
    assert.equal(host.snapshot(), before);
    assert.deepEqual(readdirSync(host.backups), names);
    assert.doesNotMatch(host.log(), /compose .* (stop|up|run|restart)\b/);
  };
  refused({ FAIL_PULL: '1' }, /the download failed; nothing was changed/);
  rmSync(resolve(host.web, 'upstream', oldVersion), { recursive: true });
  refused({}, /could not download .* for RooCodeInc\/Roomote v1\.25\.3/);
});

test('a build whose command finds no updates is pointed out', (t) => {
  const host = createHost(t);
  write(
    resolve(host.web, 'fork', forkVersion, cliFile),
    forkFiles[cliFile].replaceAll('github.io', 'example.org'),
  );
  const result = host.run(['--yes']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.stderr, /develop-4db204e6 cannot find newer builds/);
  assert.doesNotMatch(result.stdout, /sudo roomote upgrade$/m);
  assert.match(result.stdout, /sudo roomote upgrade develop-<sha8>\n/);
  assert.match(
    result.stdout,
    /kongyo2\.github\.io\/Roomote\/install\.sh \| sudo bash -s -- --no-setup-url\n/,
  );
});

test('a second run does not interfere with a running one', (t) => {
  const host = createHost(t);
  const before = host.snapshot();
  const result = host.run([], {}, [
    'bash',
    '-c',
    `exec 9<"$ROOMOTE_INSTALL_ROOT"; flock 9; bash '${migrateScript}' --yes 9<&-`,
  ]);
  assertUntouched(host, before, result);
  assert.match(result.stderr, /is still running on this host/);
});

const forkImages = `ghcr.io/kongyo2/roomote-app:${forkVersion} ghcr.io/kongyo2/roomote-worker:${forkVersion}`;
const otherDisk = { DOCKER_DISK: '/dev/y', MISSING_IMAGES: forkImages };
for (const [name, args, env, message] of [
  [
    'failed image download',
    ['--yes'],
    { FAIL_PULL: '1' },
    /the download failed; nothing was changed/,
  ],
  ['no terminal and no --yes', [], {}, /no terminal to ask for confirmation/],
  [
    'pointer of an unknown form',
    ['--yes'],
    { POINTER: 'develop' },
    /no published build/,
  ],
  [
    'pointer that is an error page',
    ['--yes'],
    { POINTER: '<!doctype html>' },
    /no published build/,
  ],
  ['empty pointer', ['--yes'], { POINTER: '' }, /got 'nothing'|got ''/],
  [
    'error page instead of files',
    ['--yes'],
    { HTML_PAGE: '1' },
    /could not download/,
  ],
  [
    'text page instead of the Caddyfile',
    ['--yes'],
    { TEXT_PAGE: 'Caddyfile' },
    /Caddyfile is damaged/,
  ],
  [
    'files that do not exist',
    ['--yes', '--version', 'develop-12345678'],
    {},
    /could not download/,
  ],
  [
    'image that does not exist',
    ['--yes', '--version', 'develop-00000000'],
    { MISSING_IMAGES: 'ghcr.io/kongyo2/roomote-app:develop-00000000' },
    /is not available/,
  ],
  [
    'version with a path',
    ['--yes', '--version', 'v1/../../x'],
    {},
    /no published build/,
  ],
  [
    'repository with a path',
    ['--yes', '--repo', 'kongyo2/..'],
    {},
    /invalid repository/,
  ],
  [
    '--back together with --version',
    ['--yes', '--back', '--version', 'v1.0.0'],
    {},
    /do not combine/,
  ],
  ['unknown option', ['--yolo'], {}, /unknown option/],
  [
    'newer database schema',
    ['--yes'],
    { APPLIED: '1999999999999' },
    /database is newer/,
  ],
  [
    'database history the target does not know',
    ['--yes'],
    { APPLIED: '1750000000000' },
    /database is newer/,
  ],
  [
    'unreadable database',
    ['--yes'],
    { DB_STATUS: '2' },
    /could not read the database/,
  ],
  [
    'images and backup together do not fit',
    ['--yes'],
    { FREE_MB: '12900', MISSING_IMAGES: forkImages },
    /not enough free disk space/,
  ],
  [
    'two datasets of one storage pool',
    ['--yes'],
    { ...otherDisk, FREE_DOCKER_MB: '12900', FREE_MB: '12900' },
    /on the same disk: about \d{5} MB together.*keep roomote-minio and those tagged v1\.25\.3/,
  ],
  [
    'large database',
    ['--yes'],
    { DB_MB: '50000' },
    /not enough free disk space/,
  ],
  [
    'Docker disk too small',
    ['--yes'],
    { ...otherDisk, FREE_DOCKER_MB: '12700' },
    /not enough free disk space/,
  ],
  [
    'backup disk too small',
    ['--yes'],
    { ...otherDisk, FREE_DOCKER_MB: '90000', FREE_MB: '900' },
    /not enough free disk space/,
  ],
]) {
  test(`refused without any change: ${name}`, (t) => {
    const host = createHost(t);
    const before = host.snapshot();
    const result = host.run(args, env);
    assertUntouched(host, before, result);
    assert.match(result.stderr, message);
  });
}

test('the disk check counts only what is still needed', (t) => {
  const host = createHost(t);
  for (const [args, env] of [
    // Two disks: each part has to fit on its own.
    [['--check'], { ...otherDisk, FREE_DOCKER_MB: '12900', FREE_MB: '2000' }],
    [
      ['--check', '--skip-backup'],
      { FREE_MB: '12900', MISSING_IMAGES: forkImages },
    ],
    // Images that are already here, as on the way back.
    [['--check'], { FREE_MB: '2000' }],
    [['--check', '--skip-disk-check'], { FREE_MB: '1' }],
    [['--check', '--allow-newer-schema'], { APPLIED: '1999999999999' }],
  ]) {
    const result = host.run(args, env);
    assert.equal(result.status, 0, result.output);
  }
  const skipped = host.run(['--check', '--skip-backup']);
  assert.match(skipped.stdout, /Backup +SKIPPED/);
  assert.match(skipped.stdout, /Offline +a short restart\n/);
  // A pruned old worker image has to be downloaded again for the backup.
  const worker = host.run(['--check'], {
    MISSING_IMAGES: `ghcr.io/roocodeinc/roomote-worker:${oldVersion}`,
  });
  assert.match(worker.stdout, /images need about 9600 MB/);
  // Measured: the app image takes 2630 MB, so its share must not be smaller.
  const app = host.run(['--check'], {
    MISSING_IMAGES: `ghcr.io/kongyo2/roomote-app:${forkVersion}`,
  });
  assert.match(app.stdout, /images need about 3200 MB/);
});

test('files come from GitHub when the site does not have them', (t) => {
  const host = createHost(t);
  const result = host.run([
    '--check',
    '--repo',
    'RooCodeInc/Roomote',
    '--version',
    oldVersion,
  ]);
  // Already there: nothing is fetched.
  assert.match(result.stdout, /Nothing to do/);

  assert.equal(host.run(['--yes']).status, 0);
  const back = host.run(['--check', '--back']);
  assert.equal(back.status, 0, back.output);
  assert.match(
    host.log(),
    /curl https:\/\/get\.roomote\.dev\/raw\/v1\.25\.3\/packages\/.*\ncurl https:\/\/raw\.githubusercontent\.com\/RooCodeInc\/Roomote\/v1\.25\.3\/packages\//,
  );
});

test('files of an older develop build come from GitHub by commit', (t) => {
  const host = createHost(t);
  for (const [path, content] of Object.entries(forkFiles)) {
    write(resolve(host.web, 'github/12345678', path), content);
  }
  const result = host.run(['--check', '--version', 'develop-12345678']);
  assert.equal(result.status, 0, result.output);
  assert.match(
    host.log(),
    /raw\.githubusercontent\.com\/kongyo2\/Roomote\/12345678\/deploy\/host\/roomote/,
  );

  host.write(
    '.env',
    upstreamEnv.replace(
      /^ROOMOTE_VERSION=.*/m,
      'ROOMOTE_VERSION=develop-4db204e6',
    ),
  );
  write(resolve(host.root, 'bin/roomote'), '#!/bin/bash\nexit 1\n', 0o755);
  const old = host.run(['--check']);
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /\/Roomote\/4db204e6\/deploy\/host\/roomote -o /);
});

test('ROOMOTE_FETCH_BASE replaces the site', (t) => {
  const host = createHost(t);
  const result = host.run(['--check'], {
    ROOMOTE_FETCH_BASE: 'http://mirror.test/',
  });
  assert.equal(result.status, 0, result.output);
  assert.match(host.log(), /curl http:\/\/mirror\.test\/latest-version/);
  assert.match(
    host.log(),
    /curl http:\/\/mirror\.test\/raw\/develop-4db204e6\//,
  );
});

test('settings that keep the old images are pointed out', (t) => {
  const host = createHost(t, {
    env: `${upstreamEnv
      .replace(
        /^MODAL_BASE_IMAGE_REF=.*/m,
        'MODAL_BASE_IMAGE_REF=ghcr.io/roocodeinc/roomote-worker:v1.20.0',
      )
      .replace(
        /^DOCKER_WORKER_IMAGE=.*/m,
        'DOCKER_WORKER_IMAGE=registry.test/custom:1',
      )}GBRAIN_IMAGE=ghcr.io/roocodeinc/roomote-gbrain:v1.25.3\n`,
  });
  const result = host.run(['--check']);
  assert.equal(result.status, 0, result.output);
  assert.match(
    result.stderr,
    /are not changed: MODAL_BASE_IMAGE_REF GBRAIN_IMAGE/,
  );
  assert.match(
    result.stderr,
    /DOCKER_WORKER_IMAGE is set to registry\.test\/custom:1 and will be replaced/,
  );
});

test('exported variables do not override the configured deployment', (t) => {
  const host = createHost(t);
  const probe = resolve(host.work, 'probe');
  const docker = resolve(host.work, 'bin/docker');
  writeFileSync(
    docker,
    readFileSync(docker, 'utf8').replace(
      '\n',
      `\ncase "$*" in *'up -d'*) echo "\${COMPOSE_PROJECT_NAME-unset} \${IMAGE_NAMESPACE-unset}" >>'${probe}' ;; esac\n`,
    ),
  );
  const result = host.run(['--yes'], {
    COMPOSE_PROJECT_NAME: 'other',
    IMAGE_NAMESPACE: 'other',
  });
  assert.equal(result.status, 0, result.output);
  assert.match(readFileSync(probe, 'utf8'), /^(unset unset\n)+$/);
});

test('a roomote command that is older than the release is refused', (t) => {
  const host = createHost(t);
  write(resolve(host.root, 'bin/roomote'), '#!/bin/bash\nexit 1\n', 0o755);
  const before = host.snapshot();
  const result = host.run(['--yes']);
  assertUntouched(host, before, result);
  assert.match(
    result.stderr,
    /raw\.githubusercontent\.com\/RooCodeInc\/Roomote\/v1\.25\.3\/deploy\/host\/roomote -o /,
  );
});

test('a damaged configuration is refused', (t) => {
  for (const [key, value] of [
    ['IMAGE_NAMESPACE', '"roocodeinc"'],
    ['ROOMOTE_REPO', 'RooCodeInc/Roomote/../x'],
    ['ROOMOTE_VERSION', ''],
    ['ROOMOTE_VERSION', 'v1 x'],
    ['GBRAIN_DATABASE_NAME', "x'; drop table users; --"],
  ]) {
    const env = upstreamEnv.replace(new RegExp(`^${key}=.*\n`, 'm'), '');
    const host = createHost(t, { env: `${env}${key}=${value}\n` });
    const before = host.snapshot();
    assertUntouched(host, before, host.run(['--yes']));
  }
});

test('hosts without an installer deployment are left alone', (t) => {
  const host = createHost(t);
  rmSync(resolve(host.root, '.env'));

  const checkout = host.run(['--yes'], { CHECKOUT: '/srv/roomote' });
  assert.equal(checkout.status, 1);
  assert.match(checkout.stderr, /source checkout in\n\n {2}\/srv\/roomote\n/);
  assert.match(checkout.stderr, /SELF_HOSTING\.md#move-a-source-checkout/);

  const lostEnv = host.run(['--yes'], { CHECKOUT: host.root });
  assert.equal(lostEnv.status, 1);
  assert.match(lostEnv.stderr, /Put the file back from a backup/);

  // A checkout can be in the installer's directory, too.
  host.write('docker-compose.self-host.yml', 'name: roomote\n');
  const inRoot = host.run(['--yes'], { CHECKOUT: host.root });
  assert.equal(inRoot.status, 1);
  assert.match(inRoot.stderr, /SELF_HOSTING\.md#move-a-source-checkout/);

  const nothing = host.run(['--yes']);
  assert.equal(nothing.status, 1);
  assert.match(nothing.stderr, /is Roomote installed on this host/);
  assert.doesNotMatch(host.log(), /docker compose/);
});
