import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

const validationRunner = resolve(
  import.meta.dirname,
  'validate-domain-subprocess.sh',
);

function validateDomain(domain) {
  // Pass the runner script and the candidate domain as explicit positional
  // arguments to `bash` rather than interpolating either into a `-c` shell
  // string, so no value here is parsed as shell command text.
  return spawnSync('bash', [validationRunner, domain], { encoding: 'utf8' });
}

test('deployment domains use valid DNS labels', () => {
  const maximumLengthDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;

  for (const domain of [
    'roomote.example.com',
    'a',
    'a.example',
    `${'a'.repeat(63)}.example`,
    maximumLengthDomain,
  ]) {
    const result = validateDomain(domain);
    assert.equal(result.status, 0, `${domain}: ${result.stderr}`);
  }

  for (const domain of [
    '',
    '.example.com',
    'example.com.',
    'foo..example.com',
    '-foo.example.com',
    'foo-.example.com',
    `${'a'.repeat(64)}.example`,
    `${maximumLengthDomain}e`,
    'roomote.example.com\nnot-a-domain',
    'roomote.example.com\rnot-a-domain',
    'roomote.example.com\r',
    'roomote.example.com\r\nnot-a-domain',
  ]) {
    const result = validateDomain(domain);
    assert.equal(result.status, 1, `${domain} was accepted`);
    assert.match(result.stderr, /error: invalid domain:/);
  }
});

test('successful deploys record the installed release after readiness', () => {
  for (const script of ['deploy.sh', 'upgrade.sh']) {
    const source = readFileSync(
      resolve(import.meta.dirname, '..', 'scripts', script),
      'utf8',
    );
    const readiness = source.indexOf('up -d --wait --wait-timeout 600');
    const announcement = source.indexOf(
      '/roomote/.docker/app/entrypoint.sh release-announcement',
    );

    assert.notEqual(readiness, -1, `${script} must wait for readiness`);
    assert.ok(
      announcement > readiness,
      `${script} must record the release only after readiness`,
    );
  }
});

test('the app entrypoint re-execs under an init when it runs as PID 1', (t) => {
  const entrypoint = resolve(
    import.meta.dirname,
    '..',
    '..',
    '.docker',
    'app',
    'entrypoint.sh',
  );
  const probe = spawnSync(
    'unshare',
    ['--user', '--map-root-user', '--pid', '--fork', 'true'],
    { encoding: 'utf8' },
  );
  if (probe.error || probe.status !== 0) {
    t.skip('unprivileged PID namespaces are unavailable here');
    return;
  }

  const fakeInit = resolve(import.meta.dirname, 'fake-init.sh');
  const asPid1 = spawnSync(
    'unshare',
    ['--user', '--map-root-user', '--pid', '--fork', 'sh', entrypoint, 'api'],
    {
      encoding: 'utf8',
      env: { ...process.env, ROOMOTE_INIT_BIN: fakeInit },
    },
  );
  assert.equal(asPid1.status, 0, asPid1.stderr);
  assert.equal(asPid1.stdout.trim(), `init: -- ${entrypoint} api`);

  // Not PID 1 (already under an init): no re-exec, so the fake init is
  // never reached and the script proceeds to its own dispatch.
  const notPid1 = spawnSync('sh', [entrypoint, 'no-such-service'], {
    encoding: 'utf8',
    env: { ...process.env, ROOMOTE_INIT_BIN: fakeInit },
  });
  assert.doesNotMatch(notPid1.stdout, /^init:/);
});

const distributionRepository = 'kongyo2/Roomote';
const distributionNamespace = 'kongyo2';
const deployRoot = resolve(import.meta.dirname, '..');
const readDeployFile = (path) =>
  readFileSync(resolve(deployRoot, path), 'utf8');

test('the installer defaults to this distribution', (t) => {
  // An unsupported kernel makes the installer stop before it touches the host.
  const fakeBin = mkdtempSync(resolve(tmpdir(), 'roomote-installer-'));
  t.after(() => rmSync(fakeBin, { recursive: true, force: true }));
  const fakeUname = resolve(fakeBin, 'uname');
  writeFileSync(fakeUname, '#!/bin/sh\necho FreeBSD\n');
  chmodSync(fakeUname, 0o755);

  const runInstaller = (...args) =>
    spawnSync('bash', [resolve(deployRoot, 'install.sh'), ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` },
    });
  for (const [args, site] of [
    [[], distributionSite],
    [['--repo', 'RooCodeInc/Roomote'], 'https://get.roomote.dev'],
  ]) {
    const result = runInstaller(...args);
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(`curl -fsSL ${site}/install.sh | sudo bash\n`),
      result.stderr,
    );
  }

  const help = runInstaller('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.ok(help.stdout.includes(`(default: ${distributionRepository})`));
});

test('the installer derives the image namespace from the repository owner', () => {
  const derivation = readDeployFile('install.sh').match(
    /^if \[ -z "\$image_namespace" \]; then\n[\s\S]*?^fi$/m,
  )?.[0];
  assert.ok(derivation, 'install.sh must derive an unset image namespace');

  for (const [repo, explicitNamespace, expected] of [
    [distributionRepository, '', distributionNamespace],
    ['RooCodeInc/Roomote', '', 'roocodeinc'],
    ['RooCodeInc/Roomote', 'mirror/roomote', 'mirror/roomote'],
  ]) {
    const result = spawnSync(
      'bash',
      ['-euc', `${derivation}\nprintf '%s' "$image_namespace"`],
      {
        encoding: 'utf8',
        env: { ...process.env, repo, image_namespace: explicitNamespace },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test('deployment fallbacks select the images of this distribution', () => {
  for (const [path, pattern] of [
    ['compose/docker-compose.prod.yml', /\$\{IMAGE_NAMESPACE:-([^}]*)\}/g],
    ['host/roomote', /\$\{image_namespace:-([^}]*)\}/g],
    ['scripts/deploy.sh', /^image_namespace='([^']*)'/gm],
    ['scripts/upgrade.sh', /\$\{image_namespace:-([^}]*)\}/g],
    ['scripts/prune-release-images.sh', /\$\{image_namespace:-([^}]*)\}/g],
    [
      'providers/digitalocean/variables.tf',
      /variable "image_namespace" \{[^}]*default\s*=\s*"([^"]*)"/g,
    ],
  ]) {
    const fallbacks = [...readDeployFile(path).matchAll(pattern)].map(
      (match) => match[1],
    );
    assert.ok(fallbacks.length > 0, `${path} must define a namespace fallback`);
    assert.deepEqual(
      [...new Set(fallbacks)],
      [distributionNamespace],
      `${path} must fall back to this distribution's images`,
    );
  }
  assert.ok(
    readDeployFile('host/roomote').includes(
      `repo="\${repo:-${distributionRepository}}"`,
    ),
    'host/roomote must fall back to the repository of this distribution',
  );
});

test('the deployer requires an image tag before it changes anything', (t) => {
  const workDir = mkdtempSync(resolve(tmpdir(), 'roomote-deploy-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const envFile = resolve(workDir, 'customer.env');
  writeFileSync(envFile, '');

  // Without a token the script can never reach Terraform, even if the version
  // check regresses.
  const env = { ...process.env, ROOMOTE_DEPLOY_STATE_DIR: workDir };
  delete env.ROOMOTE_VERSION;
  delete env.DIGITALOCEAN_TOKEN;
  delete env.DIGITALOCEAN_ACCESS_TOKEN;
  const deploy = (extraArgs, extraEnv = {}) =>
    spawnSync(
      'bash',
      [
        resolve(deployRoot, 'scripts/deploy.sh'),
        '--customer',
        'test-customer',
        '--domain',
        'roomote.example.com',
        '--env',
        envFile,
        '--ssh-key-fingerprint',
        'aa:bb',
        ...extraArgs,
      ],
      { encoding: 'utf8', env: { ...env, ...extraEnv } },
    );

  const missing = deploy([]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--version is required/);
  assert.equal(existsSync(resolve(workDir, 'test-customer')), false);

  for (const result of [
    deploy(['--version', 'develop-01234567']),
    deploy([], { ROOMOTE_VERSION: 'develop-01234567' }),
  ]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /set DIGITALOCEAN_TOKEN/);
  }
});

test('every Compose file passes the upstream service opt-ins to the app', () => {
  // These files use no env_file, so a variable without a line here never
  // reaches the containers.
  for (const path of [
    'compose/docker-compose.prod.yml',
    'coolify/docker-compose.yaml',
    '../docker-compose.production.yml',
    '../docker-compose.self-host.yml',
  ]) {
    const source = readDeployFile(path);
    for (const name of ['ROOMOTE_REPO', 'R_PING_BASE_URL']) {
      assert.ok(
        source.includes(`\n  ${name}: \${${name}:-}\n`),
        `${path} must pass ${name} through`,
      );
    }
  }

  // Only these files can run a development or preview app environment, where
  // the Ping endpoint also needs the force flag.
  for (const path of [
    'compose/docker-compose.prod.yml',
    '../docker-compose.self-host.yml',
  ]) {
    assert.ok(
      readDeployFile(path).includes(
        '\n  ROOMOTE_FORCE_TELEMETRY: ${ROOMOTE_FORCE_TELEMETRY:-}\n',
      ),
      `${path} must pass ROOMOTE_FORCE_TELEMETRY through`,
    );
  }
});

test('the installer keeps a customized preview TLS snippet until the TLS mode changes', () => {
  const installer = readDeployFile('install.sh');
  const readSavedEnvValue = installer.match(
    /^read_saved_env_value\(\) \{[\s\S]*?^\}$/m,
  )?.[0];
  const envAssembly = installer.match(
    /^# --- Env assembly[\s\S]*?(?=^chown root:root "\$env_file"$)/m,
  )?.[0];
  assert.ok(readSavedEnvValue, 'install.sh must define read_saved_env_value');
  assert.ok(envAssembly, 'install.sh must assemble the env file');

  const script = `set -euo pipefail\nlog() { :; }\n${readSavedEnvValue}\n${envAssembly}`;
  const onDemand = 'import roomote_on_demand_wildcard_tls';

  for (const { name, savedEnv, tlsMode, snippet } of [
    { name: 'fresh acme install', tlsMode: 'acme', snippet: onDemand },
    { name: 'fresh internal install', tlsMode: 'internal', snippet: '' },
    {
      name: 'env file without Caddy settings',
      savedEnv: { ROOMOTE_TLS_MODE: 'acme' },
      tlsMode: 'acme',
      snippet: onDemand,
    },
    {
      name: 'acme rerun with an emptied snippet',
      savedEnv: {
        ROOMOTE_TLS_MODE: 'acme',
        ROOMOTE_CADDY_LOCAL_CERTS: '',
        ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET: '',
      },
      tlsMode: 'acme',
      snippet: '',
    },
    {
      name: 'acme rerun with a custom snippet',
      savedEnv: {
        ROOMOTE_TLS_MODE: 'acme',
        ROOMOTE_CADDY_LOCAL_CERTS: '',
        ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET: 'tls internal',
      },
      tlsMode: 'acme',
      snippet: 'tls internal',
    },
    {
      name: 'internal rerun with a custom snippet',
      savedEnv: {
        ROOMOTE_TLS_MODE: 'internal',
        ROOMOTE_CADDY_LOCAL_CERTS: 'local_certs',
        ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET: onDemand,
      },
      tlsMode: 'internal',
      snippet: onDemand,
    },
    {
      name: 'switch from internal to acme',
      savedEnv: {
        ROOMOTE_TLS_MODE: 'internal',
        ROOMOTE_CADDY_LOCAL_CERTS: 'local_certs',
        ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET: '',
      },
      tlsMode: 'acme',
      snippet: onDemand,
    },
    {
      name: 'switch from internal to acme by editing ROOMOTE_TLS_MODE',
      savedEnv: {
        ROOMOTE_TLS_MODE: 'acme',
        ROOMOTE_CADDY_LOCAL_CERTS: 'local_certs',
        ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET: '',
      },
      tlsMode: 'acme',
      snippet: onDemand,
    },
    {
      name: 'switch from acme to internal',
      savedEnv: {
        ROOMOTE_TLS_MODE: 'acme',
        ROOMOTE_CADDY_LOCAL_CERTS: '',
        ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET: onDemand,
      },
      tlsMode: 'internal',
      snippet: '',
    },
  ]) {
    const installRoot = mkdtempSync(resolve(tmpdir(), 'roomote-install-env-'));
    try {
      const envFile = resolve(installRoot, '.env');
      if (savedEnv) {
        writeFileSync(
          envFile,
          Object.entries(savedEnv)
            .map(([key, value]) => `${key}=${value}\n`)
            .join(''),
        );
      }

      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          install_root: installRoot,
          tls_mode: tlsMode,
          domain: 'roomote.example.com',
          preview_domain: 'roomote.example.com',
          preview_subdomain_suffix: 'preview',
          roomote_version: 'v0.0.0',
          repo: distributionRepository,
          image_registry: 'ghcr.io',
          image_namespace: distributionNamespace,
          worker_platform: 'linux/amd64',
        },
      });
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);

      const caddySettings = readFileSync(envFile, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('ROOMOTE_CADDY_'))
        .sort();
      assert.deepEqual(
        caddySettings,
        [
          `ROOMOTE_CADDY_LOCAL_CERTS=${tlsMode === 'internal' ? 'local_certs' : ''}`,
          `ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET=${snippet}`,
        ],
        name,
      );
    } finally {
      rmSync(installRoot, { recursive: true, force: true });
    }
  }
});

test('an unpublished upgrade baseline is skipped with a visible warning', (t) => {
  const fakeBin = mkdtempSync(resolve(tmpdir(), 'roomote-baseline-'));
  t.after(() => rmSync(fakeBin, { recursive: true, force: true }));
  const fakeDocker = resolve(fakeBin, 'docker');
  writeFileSync(
    fakeDocker,
    `#!/bin/sh
case "$*" in
  "manifest inspect $MISSING_IMAGE") echo "$REGISTRY_ERROR" >&2; exit 1 ;;
  'manifest inspect '*) echo '{}' ;;
  *) exit 64 ;;
esac
`,
  );
  chmodSync(fakeDocker, 0o755);

  const resolveBaseline = (baseline, missingImage = '', registryError = '') =>
    spawnSync(
      'bash',
      [
        resolve(import.meta.dirname, 'resolve-published-baseline.sh'),
        'ghcr.io/example',
        baseline,
        'roomote-app',
        'roomote-worker',
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH}`,
          MISSING_IMAGE: missingImage,
          REGISTRY_ERROR: registryError,
        },
      },
    );

  const published = resolveBaseline('develop');
  assert.equal(published.status, 0, published.stderr);
  assert.equal(published.stdout, 'develop\n');
  assert.equal(published.stderr, '');

  // No candidate baseline at all needs neither a lookup nor a warning.
  const none = resolveBaseline('', 'ghcr.io/example/roomote-app:', 'denied');
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.stdout, '\n');
  assert.equal(none.stderr, '');

  const missingImage = 'ghcr.io/example/roomote-worker:develop';
  const missing = resolveBaseline('develop', missingImage, 'manifest unknown');
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(missing.stdout, '\n');
  assert.match(
    missing.stderr,
    /^::warning::ghcr\.io\/example\/roomote-worker:develop is not published/m,
  );

  // GHCR answers "denied" both for a package that does not exist yet and for
  // one this token may not read, so the warning must name both causes.
  for (const error of [
    'Get "https://ghcr.io/v2/example/roomote-worker/manifests/develop": denied',
    'unauthorized: authentication required',
  ]) {
    const denied = resolveBaseline('develop', missingImage, error);
    assert.equal(denied.status, 0, denied.stderr);
    assert.equal(denied.stdout, '\n');
    assert.match(
      denied.stderr,
      /^::warning::.*ghcr\.io\/example\/roomote-worker:develop.*package/m,
    );
  }

  const outage = resolveBaseline(
    'develop',
    missingImage,
    'received unexpected HTTP status: 503 Service Unavailable',
  );
  assert.notEqual(outage.status, 0);
  assert.equal(outage.stdout, '');
  assert.match(outage.stderr, /503 Service Unavailable/);
});

// The same rules live in the installer and in the host CLI, which ships alone.
const scriptFunction = (path, name) => {
  const source = readDeployFile(path).match(
    new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$`, 'm'),
  )?.[0];
  assert.ok(source, `${path} must define ${name}`);
  return source;
};

const distributionSite = 'https://kongyo2.github.io/Roomote';

// Logs every URL and answers only the ones listed in AVAILABLE_URLS with the
// URL itself, or with LATEST_VERSION for a version pointer.
const fakeCurl = `#!/usr/bin/env bash
set -euo pipefail
output=/dev/stdout
url=''
auth=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2 ;;
    -H) auth=' with token'; shift 2 ;;
    http*) url="$1"; shift ;;
    *) shift ;;
  esac
done
printf '%s%s\\n' "$url" "$auth" >>"$CURL_LOG"
grep -Fxq -- "$url" <<<"$AVAILABLE_URLS" || exit 22
case "$url" in
  */latest-version) printf '%s\\n' "$LATEST_VERSION" >"$output" ;;
  */releases/latest) printf '{\\n  "tag_name": "v9.9.9"\\n}\\n' >"$output" ;;
  *) printf '%s\\n' "$url" >"$output" ;;
esac
`;

function fakeHost(t) {
  const workDir = mkdtempSync(resolve(tmpdir(), 'roomote-host-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const bin = resolve(workDir, 'bin');
  const curlLog = resolve(workDir, 'curl.log');
  mkdirSync(bin);
  const addCommand = (name, source) => {
    writeFileSync(resolve(bin, name), source);
    chmodSync(resolve(bin, name), 0o755);
  };
  addCommand('curl', fakeCurl);
  return {
    workDir,
    addCommand,
    run(command, { available = [], ...extraEnv } = {}) {
      writeFileSync(curlLog, '');
      const result = spawnSync('bash', command, {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          TMPDIR: workDir,
          CURL_LOG: curlLog,
          AVAILABLE_URLS: available.join('\n'),
          LATEST_VERSION: '',
          ...extraEnv,
        },
      });
      const urls = readFileSync(curlLog, 'utf8').split('\n').filter(Boolean);
      return { ...result, urls };
    },
  };
}

test('deployment files come from the site of the selected repository', (t) => {
  const host = fakeHost(t);
  const installerBase = readDeployFile('install.sh').match(
    /^fetch_base="\$\{ROOMOTE_FETCH_BASE[^\n]*$/m,
  )?.[0];
  assert.ok(installerBase, 'install.sh must select a fetch base');

  const scripts = {
    'install.sh': `set -euo pipefail
${scriptFunction('install.sh', 'site_for_repo')}
repo="$1"
${installerBase}
printf '%s' "$fetch_base"`,
    'host/roomote': `set -euo pipefail
${scriptFunction('host/roomote', 'fetch_base_for_repo')}
fetch_base_for_repo "$1"`,
  };

  for (const [path, script] of Object.entries(scripts)) {
    for (const [repo, fetchBase, expected] of [
      [distributionRepository, '', distributionSite],
      ['RooCodeInc/Roomote', '', 'https://get.roomote.dev'],
      ['Some-Org/My.Fork', '', 'https://some-org.github.io/My.Fork'],
      [distributionRepository, 'https://mirror.test', 'https://mirror.test'],
      ['RooCodeInc/Roomote', 'https://mirror.test', 'https://mirror.test'],
      // Not an owner/name pair: no site, so only GitHub is asked.
      ['example.com/x/../y', '', ''],
      ['no-slash', '', ''],
    ]) {
      const result = host.run(['-c', script, 'test', repo], {
        ROOMOTE_FETCH_BASE: fetchBase,
      });
      assert.equal(result.status, 0, `${path} ${repo}: ${result.stderr}`);
      assert.equal(result.stdout, expected, `${path} ${repo}`);
    }
  }
});

test('the version pointer accepts a release or a published develop build', (t) => {
  const host = fakeHost(t);
  const installer = `set -euo pipefail
repo='${distributionRepository}'
fetch_base='${distributionSite}'
${scriptFunction('install.sh', 'github_curl')}
${scriptFunction('install.sh', 'resolve_latest_version')}
resolve_latest_version`;
  const hostCli = `set -euo pipefail
${scriptFunction('host/roomote', 'github_curl')}
${scriptFunction('host/roomote', 'fetch_base_for_repo')}
${scriptFunction('host/roomote', 'resolve_latest_version')}
resolve_latest_version '${distributionRepository}'`;
  const pointer = `${distributionSite}/latest-version`;
  const release = `https://api.github.com/repos/${distributionRepository}/releases/latest`;

  for (const script of [installer, hostCli]) {
    for (const [served, expected] of [
      ['v1.25.3', 'v1.25.3'],
      ['develop-4db204e6', 'develop-4db204e6'],
      ['develop', 'v9.9.9'],
      ['develop-xyz', 'v9.9.9'],
      ['develop-4db204e', 'v9.9.9'],
      ['develop-4db204e61', 'v9.9.9'],
      ['develop-4db204e6/../x', 'v9.9.9'],
      ['v1.25.3<br>', 'v9.9.9'],
      ['<!doctype html><title>develop-4db204e6</title>', 'v9.9.9'],
      ['', 'v9.9.9'],
    ]) {
      const result = host.run(['-c', script], {
        available: [pointer, release],
        LATEST_VERSION: served,
        GITHUB_TOKEN: 'secret',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, expected, `served: ${served}`);
      assert.equal(result.urls[0], pointer, 'the site never gets the token');
    }
    const unreachable = host.run(['-c', script], { available: [release] });
    assert.equal(unreachable.stdout, 'v9.9.9', unreachable.stderr);
  }
});

test('deployment files match the image they are fetched for', (t) => {
  const host = fakeHost(t);
  const installerFetch = readDeployFile('install.sh').match(
    /^fetch_ref="\$roomote_version"\n[\s\S]*?^fetch_file\(\) \{[\s\S]*?^\}$/m,
  )?.[0];
  assert.ok(installerFetch, 'install.sh must resolve a ref and fetch files');
  const installer = `set -euo pipefail
${scriptFunction('install.sh', 'github_curl')}
${scriptFunction('install.sh', 'warn')}
repo='${distributionRepository}' fetch_base='${distributionSite}'
source_dir='' roomote_version="$1"
${installerFetch}
fetch_file deploy/caddy/Caddyfile "$2"`;

  const installRoot = resolve(host.workDir, 'install');
  mkdirSync(installRoot);
  const target = resolve(installRoot, 'docker-compose.prod.yml');
  const hostRef = readDeployFile('host/roomote').match(
    /^  fetch_ref="\$version"\n[^\n]*$/m,
  )?.[0];
  assert.ok(hostRef, 'host/roomote must resolve a ref');
  const hostCli = `set -euo pipefail
${['github_curl', 'warn', 'fetch_base_for_repo', 'fetch_deploy_file']
  .map((name) => scriptFunction('host/roomote', name))
  .join('\n')}
version="$1"
${hostRef}
fetch_deploy_file '${distributionRepository}' "$fetch_ref" deploy/caddy/Caddyfile "$2"`;

  const file = 'deploy/caddy/Caddyfile';
  const site = (ref) => `${distributionSite}/raw/${ref}/${file}`;
  const github = (ref) =>
    `https://raw.githubusercontent.com/${distributionRepository}/${ref}/${file}`;

  for (const script of [installer, hostCli]) {
    for (const [version, urls, warning] of [
      ['v1.25.3', [site('v1.25.3'), github('v1.25.3')]],
      [
        'develop-4db204e6',
        [
          site('develop-4db204e6'),
          github('4db204e6'),
          site('develop'),
          github('develop'),
        ],
        /develop-4db204e6.*may not match/,
      ],
      ['develop', [site('develop'), github('develop')]],
      ['develop-xyz', [site('develop'), github('develop')]],
      ['missing-tag', [site('develop'), github('develop')]],
    ]) {
      // Each place answers in turn; the ones before it answer 404.
      for (const [index, url] of urls.entries()) {
        const result = host.run(['-c', script, 'test', version, target], {
          available: [url],
          GITHUB_TOKEN: 'secret',
        });
        assert.equal(result.status, 0, `${version}: ${result.stderr}`);
        assert.equal(readFileSync(target, 'utf8'), `${url}\n`);
        assert.deepEqual(
          result.urls,
          urls
            .slice(0, index + 1)
            .map((asked) =>
              asked.startsWith(distributionSite)
                ? asked
                : `${asked} with token`,
            ),
        );
        if (warning && index >= 2) {
          assert.match(result.stderr, warning);
        } else {
          assert.doesNotMatch(result.stderr, /may not match/);
        }
      }
      const gone = host.run(['-c', script, 'test', version, target]);
      assert.notEqual(gone.status, 0, `${version} must not continue`);
      assert.deepEqual(gone.urls, urls);
    }
  }
});

// "Nothing was changed" is true only for a guard that runs before any write.
const assertBeforeFirstWrite = (guard) => {
  const source = readDeployFile('install.sh');
  const firstWrite = source.indexOf('log "Writing deployment files to');
  assert.notEqual(firstWrite, -1);
  assert.ok(source.indexOf(guard) < firstWrite, 'the guard runs too late');
};

test('the installer does not attach new secrets to existing data', (t) => {
  const host = fakeHost(t);
  const guard = readDeployFile('install.sh').match(
    /^if \[ ! -f "\$install_root\/\.env" \]; then\n[\s\S]*?^fi$/m,
  )?.[0];
  assert.ok(guard, 'install.sh must check a host without an .env file');
  assertBeforeFirstWrite(guard);
  host.addCommand('ss', '#!/bin/sh\n[ -z "$PORT_IN_USE" ] || echo LISTEN\n');
  host.addCommand(
    'docker',
    `#!/bin/sh
case "$*" in
  'ps -aq --filter label=com.docker.compose.project=roomote')
    [ -z "$DOCKER_DOWN" ] || exit 1
    printf '%s' "$CONTAINERS" ;;
  'volume inspect roomote_pg_data') [ -n "$VOLUME" ] ;;
  'volume ls -q --filter label=com.docker.compose.project=roomote')
    printf '%s' "$OTHER_VOLUMES" ;;
  *) exit 64 ;;
esac
`,
  );
  const installRoot = resolve(host.workDir, 'install');
  mkdirSync(installRoot);
  const check = (env) =>
    host.run(
      [
        '-c',
        `set -euo pipefail
${scriptFunction('install.sh', 'die')}
default_repo='${distributionRepository}' install_root="$1"
${guard}
echo passed`,
        'test',
        installRoot,
      ],
      {
        CONTAINERS: '',
        VOLUME: '',
        OTHER_VOLUMES: '',
        DOCKER_DOWN: '',
        PORT_IN_USE: '',
        ...env,
      },
    );

  assert.equal(check({}).stdout, 'passed\n');
  const port = check({ PORT_IN_USE: '1' });
  assert.equal(port.status, 1);
  assert.match(port.stderr, /port 80 is already in use/);

  // A running source checkout also holds the ports; its message must win.
  for (const env of [
    { VOLUME: '1' },
    // An external database, and a stack that was taken down.
    { OTHER_VOLUMES: 'roomote_minio_data' },
    { CONTAINERS: 'abc', PORT_IN_USE: '1' },
  ]) {
    const result = check(env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already has Roomote data/);
    assert.match(result.stderr, /SELF_HOSTING\.md#move-a-source-checkout/);
    assert.match(result.stderr, /docker volume rm/);
    assert.match(result.stderr, /deletes/i);
  }

  const unknown = check({ DOCKER_DOWN: '1' });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /could not ask Docker/);

  writeFileSync(resolve(installRoot, '.env'), '');
  assert.equal(
    check({ VOLUME: '1', CONTAINERS: 'abc', PORT_IN_USE: '1' }).stdout,
    'passed\n',
    'a rerun on an installed host passes',
  );
});

test('the installer refuses to change the image namespace of a deployment', (t) => {
  const host = fakeHost(t);
  const guard = readDeployFile('install.sh').match(
    /^saved_image_namespace=''\n[\s\S]*?^fi\n[\s\S]*?^fi$/m,
  )?.[0];
  assert.ok(guard, 'install.sh must check the saved image namespace');
  assertBeforeFirstWrite(guard);
  const installRoot = resolve(host.workDir, 'install');
  mkdirSync(installRoot);
  const check = (savedEnv, repo, namespace, version = '') => {
    rmSync(resolve(installRoot, '.env'), { force: true });
    if (savedEnv !== null)
      writeFileSync(resolve(installRoot, '.env'), savedEnv);
    return host.run([
      '-c',
      `set -euo pipefail
${['die', 'site_for_repo', 'read_saved_env_value', 'read_plain_env_value']
  .map((name) => scriptFunction('install.sh', name))
  .join('\n')}
default_repo='${distributionRepository}'
install_root="$1" repo="$2" image_namespace="$3" requested_version="$4"
${guard}
echo passed`,
      'test',
      installRoot,
      repo,
      namespace,
      version,
    ]);
  };
  const upstreamEnv =
    'ROOMOTE_REPO=RooCodeInc/Roomote\nIMAGE_NAMESPACE=roocodeinc\n';
  const forkEnv = `ROOMOTE_REPO=${distributionRepository}\nIMAGE_NAMESPACE=${distributionNamespace}\n`;

  for (const [savedEnv, repo, namespace] of [
    [null, distributionRepository, distributionNamespace],
    ['', distributionRepository, distributionNamespace],
    [forkEnv, distributionRepository, distributionNamespace],
    [upstreamEnv, 'RooCodeInc/Roomote', 'roocodeinc'],
    // The same namespace to Compose, after an edit by hand.
    ...['"kongyo2"', "'kongyo2'", 'kongyo2\r', ' "kongyo2" \r'].map((value) => [
      `IMAGE_NAMESPACE=${value}\n`,
      distributionRepository,
      distributionNamespace,
    ]),
  ]) {
    const result = check(savedEnv, repo, namespace);
    assert.equal(result.status, 0, result.stderr);
  }

  // Following the hint must change neither the release nor the registry.
  for (const [extraEnv, options] of [
    ['', ''],
    ['ROOMOTE_VERSION=v1.25.3\nIMAGE_REGISTRY=ghcr.io\n', ' --version v1.25.3'],
    [
      'ROOMOTE_VERSION="v1.25.3"\nIMAGE_REGISTRY="registry.test:5000"\n',
      ' --image-registry registry.test:5000 --version v1.25.3',
    ],
  ]) {
    const result = check(
      `${upstreamEnv}${extraEnv}`,
      distributionRepository,
      distributionNamespace,
    );
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(
        `  --repo RooCodeInc/Roomote --image-namespace roocodeinc${options}\n`,
      ),
      result.stderr,
    );
  }

  const toFork = check(
    upstreamEnv,
    distributionRepository,
    distributionNamespace,
  );
  assert.equal(toFork.status, 1);
  assert.equal(toFork.stdout, '');
  assert.match(toFork.stderr, /roocodeinc.*kongyo2/s);
  assert.ok(
    toFork.stderr.includes(
      `curl -fsSL ${distributionSite}/migrate.sh | sudo bash\n`,
    ),
    toFork.stderr,
  );
  assert.ok(
    toFork.stderr.includes(
      '--repo RooCodeInc/Roomote --image-namespace roocodeinc',
    ),
  );

  // A named version must not silently become the newest one.
  const toUpstream = check(
    forkEnv,
    'RooCodeInc/Roomote',
    'roocodeinc',
    'v1.25.3',
  );
  assert.equal(toUpstream.status, 1);
  assert.ok(
    toUpstream.stderr.includes(
      `curl -fsSL ${distributionSite}/migrate.sh | sudo bash -s -- --repo RooCodeInc/Roomote --version v1.25.3\n`,
    ),
    toUpstream.stderr,
  );
});

test('the installer refuses to finish an interrupted switch', (t) => {
  const host = fakeHost(t);
  const guard = readDeployFile('install.sh').match(
    /^if \[ -f "\$install_root\/backups\/\.switch-in-progress" \]; then\n[\s\S]*?^fi$/m,
  )?.[0];
  assert.ok(guard, 'install.sh must look for an interrupted switch');
  assertBeforeFirstWrite(guard);
  const installRoot = resolve(host.workDir, 'install');
  mkdirSync(resolve(installRoot, 'backups'), { recursive: true });
  const check = () =>
    host.run([
      '-c',
      `set -euo pipefail
${['die', 'site_for_repo'].map((name) => scriptFunction('install.sh', name)).join('\n')}
default_repo='${distributionRepository}' install_root="$1"
${guard}
echo passed`,
      'test',
      installRoot,
    ]);

  assert.equal(check().stdout, 'passed\n');
  writeFileSync(resolve(installRoot, 'backups/.switch-in-progress'), 'x\n');
  const refused = check();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /was interrupted/);
  assert.ok(
    refused.stderr.includes(
      `curl -fsSL ${distributionSite}/migrate.sh | sudo bash\n`,
    ),
    refused.stderr,
  );
});

test('an installer rerun loads a changed Caddyfile', (t) => {
  const host = fakeHost(t);
  const installer = readDeployFile('install.sh');
  const fetchCaddyfile = installer.match(
    /^caddyfile_before=''\n[\s\S]*?^fi$/m,
  )?.[0];
  const start = installer.match(/^log "Starting Roomote"\n[\s\S]*?^fi$/m)?.[0];
  assert.ok(fetchCaddyfile && start, 'install.sh must compare the Caddyfile');
  // Run below for real, so it must not reach the lines that install the command.
  assert.doesNotMatch(fetchCaddyfile, /\/usr\/local/);
  const installRoot = resolve(host.workDir, 'install');
  const target = resolve(installRoot, 'caddy/Caddyfile');
  mkdirSync(resolve(installRoot, 'caddy'), { recursive: true });
  host.addCommand(
    'docker',
    '#!/bin/sh\necho "docker $*"\ncase "$*" in *" up -d "*) exit "${UP_STATUS:-0}" ;; esac\n',
  );

  for (const [before, restarted, upStatus] of [
    [null, false],
    ['new\n', false],
    ['old\n', true],
    // The run that brings the new file fails, and the next one finds it there.
    ['old\n', false, 1],
    [undefined, true],
    [undefined, false],
  ]) {
    if (before !== undefined) rmSync(target, { force: true });
    if (before) writeFileSync(target, before);
    const result = host.run(
      [
        '-c',
        `set -euo pipefail
log() { :; }
fetch_file() { echo new >"$2"; }
install_root="$1"
${fetchCaddyfile}
${start}`,
        'test',
        installRoot,
      ],
      { UP_STATUS: `${upStatus ?? 0}` },
    );
    assert.equal(result.status, upStatus ?? 0, result.stderr);
    assert.equal(
      / up -d [^\n]*\ndocker [^\n]* restart caddy\n$/.test(result.stdout),
      restarted,
      result.stdout,
    );
    assert.equal(/restart/.test(result.stdout), restarted);
  }
});

test('the installer asks for a first admin only on a new deployment', (t) => {
  const host = fakeHost(t);
  const installer = readDeployFile('install.sh');
  const ending = installer.match(
    /^if \[ "\$existing_deployment" = 'true' \]; then\n[\s\S]*?^fi$/m,
  )?.[0];
  assert.ok(ending, 'install.sh must tell an existing deployment apart');
  assert.match(
    installer,
    /^existing_deployment='false'\nif \[ -f "\$env_file" \]; then\n  existing_deployment='true'$/m,
  );
  writeFileSync(resolve(host.workDir, '.env'), 'SETUP_TOKEN=token\n');
  const end = (existing, printSetupUrl) => {
    const result = host.run([
      '-c',
      `set -euo pipefail
cd "$1"
existing_deployment="$2" print_setup_url="$3" domain=roomote.example.com
${ending}`,
      'test',
      host.workDir,
      existing,
      printSetupUrl,
    ]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };

  assert.match(end('false', 'true'), /setup\?token=token/);
  assert.match(end('false', 'false'), /create the first admin account/);
  for (const printSetupUrl of ['true', 'false']) {
    const output = end('true', printSetupUrl);
    assert.match(
      output,
      /up at https:\/\/roomote\.example\.com with its exist/,
    );
    assert.match(output, /Only if nobody .*`sudo roomote setup-url`/s);
    assert.doesNotMatch(output, /One step left|token=/);
  }
});

test('downloads do not follow a redirect to http', () => {
  for (const path of ['install.sh', 'host/roomote', 'migrate.sh']) {
    const source = readDeployFile(path);
    const wrapper = source.indexOf(
      '\ncurl() { command curl --proto-redir =https "$@"; }\n',
    );
    assert.notEqual(wrapper, -1, `${path} must restrict redirects`);
    // `command -v curl` would find the function instead of the program.
    assert.ok(
      source.lastIndexOf('command -v curl') < wrapper &&
        source.lastIndexOf('for command in docker curl') < wrapper,
      `${path} must look for curl before it defines the function`,
    );
  }
});

test('upgrade and rollback of the host CLI follow the published builds', (t) => {
  const host = fakeHost(t);
  const dockerLog = resolve(host.workDir, 'docker.log');
  host.addCommand(
    'docker',
    `#!/bin/sh\necho "$*" >>'${dockerLog}'\ncase "$*" in *" up -d "*) exit "\${UP_STATUS:-0}" ;; esac\n`,
  );
  host.addCommand('systemctl', '#!/bin/sh\nexit 0\n');
  const installRoot = resolve(host.workDir, 'install');
  mkdirSync(resolve(installRoot, 'caddy'), { recursive: true });
  const envFile = resolve(installRoot, '.env');
  const composeFile = resolve(installRoot, 'docker-compose.prod.yml');
  writeFileSync(composeFile, 'original\n');
  const writeEnv = (extra) =>
    writeFileSync(
      envFile,
      [
        `ROOMOTE_REPO=${distributionRepository}`,
        'ROOMOTE_APP_DOMAIN=roomote.example.com',
        ...extra,
        '',
      ].join('\n'),
    );
  const roomote = (args, env) => {
    writeFileSync(dockerLog, '');
    return host.run([resolve(deployRoot, 'host/roomote'), ...args], {
      ROOMOTE_TEST_MODE: 'true',
      ROOMOTE_INSTALL_ROOT: installRoot,
      ...env,
    });
  };
  const paths = [
    'deploy/compose/docker-compose.prod.yml',
    'deploy/caddy/Caddyfile',
  ];

  writeEnv(['ROOMOTE_VERSION=develop-11111111']);
  const upgrade = roomote(['upgrade', '--skip-backup'], {
    LATEST_VERSION: 'develop-22222222',
    available: [
      `${distributionSite}/latest-version`,
      ...paths.map(
        (path) => `${distributionSite}/raw/develop-22222222/${path}`,
      ),
    ],
  });
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.match(
    upgrade.stdout,
    /Moving from develop-11111111 to develop-22222222, which is named/,
  );
  // There was no Caddyfile before, so Caddy has just read this one.
  assert.doesNotMatch(readFileSync(dockerLog, 'utf8'), /restart/);
  let saved = readFileSync(envFile, 'utf8');
  assert.match(saved, /^ROOMOTE_VERSION=develop-22222222$/m);
  assert.match(saved, /^ROOMOTE_PREVIOUS_VERSION=develop-11111111$/m);

  // The older build has left the site and its short commit id is not served.
  const rollback = roomote(['rollback'], {
    available: paths.map(
      (path) =>
        `https://raw.githubusercontent.com/${distributionRepository}/develop/${path}`,
    ),
  });
  assert.equal(rollback.status, 0, rollback.stderr);
  assert.match(rollback.stderr, /develop-11111111.*may not match/);
  assert.doesNotMatch(rollback.stdout, /Moving from/);
  assert.match(
    readFileSync(dockerLog, 'utf8'),
    / up -d [^\n]*\n[^\n]* restart caddy\n/,
  );
  assert.match(readFileSync(composeFile, 'utf8'), /\/develop\/deploy\/compose/);
  saved = readFileSync(envFile, 'utf8');
  assert.match(saved, /^ROOMOTE_VERSION=develop-11111111$/m);

  // The same version again brings the same Caddyfile.
  const repeat = (env) =>
    roomote(['upgrade', 'develop-11111111', '--skip-backup'], {
      available: paths.map(
        (path) =>
          `https://raw.githubusercontent.com/${distributionRepository}/develop/${path}`,
      ),
      ...env,
    });
  const repeated = repeat();
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.doesNotMatch(readFileSync(dockerLog, 'utf8'), /restart/);

  // A run that fails to start leaves the new file to the next one.
  writeFileSync(resolve(installRoot, 'caddy/Caddyfile'), 'old\n');
  assert.equal(repeat({ UP_STATUS: '1' }).status, 1);
  assert.doesNotMatch(readFileSync(dockerLog, 'utf8'), /restart/);
  for (const restarted of [true, false]) {
    assert.equal(repeat().status, 0);
    assert.equal(
      / restart caddy\n/.test(readFileSync(dockerLog, 'utf8')),
      restarted,
    );
  }

  for (const [record, hint] of [
    ['', false],
    ['ROOMOTE_SWITCHED_FROM=', false],
    [
      'ROOMOTE_SWITCHED_FROM=RooCodeInc/Roomote|ghcr.io|roocodeinc|v1.25.3',
      true,
    ],
  ]) {
    writeEnv([
      'ROOMOTE_VERSION=develop-22222222',
      'ROOMOTE_PREVIOUS_VERSION=',
      record,
    ]);
    const before = readFileSync(envFile, 'utf8');
    const result = roomote(['rollback']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no previous release recorded/);
    assert.equal(
      result.stderr.includes(
        `to return to RooCodeInc/Roomote v1.25.3, run: curl -fsSL ${distributionSite}/migrate.sh | sudo bash -s -- --back\n`,
      ),
      hint,
      result.stderr,
    );
    assert.equal(readFileSync(envFile, 'utf8'), before);
  }
});

test('an upgrade looks for its images before the backup stops anything', (t) => {
  const host = fakeHost(t);
  const installRoot = resolve(host.workDir, 'install');
  const dockerLog = resolve(host.workDir, 'docker.log');
  mkdirSync(installRoot);
  const files = {
    '.env': `ROOMOTE_REPO=${distributionRepository}\nROOMOTE_VERSION=develop-11111111\nROOMOTE_APP_DOMAIN=roomote.example.com\n`,
    'docker-compose.prod.yml': 'original\n',
  };
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(resolve(installRoot, name), content);
  }
  // The backup's first step fails, which is enough to see that it began.
  host.addCommand(
    'docker',
    `#!/bin/sh
echo "$*" >>'${dockerLog}'
case "$*" in
  "manifest inspect ghcr.io/${distributionNamespace}/$MISSING") echo "$ANSWER" >&2; exit 1 ;;
  'manifest inspect '*) exit 0 ;;
esac
exit 1
`,
  );
  const upgrade = (version, missing = '', answer = '') => {
    writeFileSync(dockerLog, '');
    const result = host.run([resolve(deployRoot, 'host/roomote'), 'upgrade'], {
      ROOMOTE_TEST_MODE: 'true',
      ROOMOTE_INSTALL_ROOT: installRoot,
      LATEST_VERSION: version,
      available: [`${distributionSite}/latest-version`],
      MISSING: missing,
      ANSWER: answer,
    });
    assert.notEqual(result.status, 0);
    for (const [name, content] of Object.entries(files)) {
      assert.equal(readFileSync(resolve(installRoot, name), 'utf8'), content);
    }
    return {
      ...result,
      others: readFileSync(dockerLog, 'utf8')
        .split('\n')
        .filter((line) => line && !line.startsWith('manifest inspect ')),
    };
  };

  for (const [name, answer] of [
    ['roomote-app', 'manifest unknown'],
    ['roomote-worker', 'no such manifest: ghcr.io/x'],
  ]) {
    const image = `${name}:develop-22222222`;
    const missing = upgrade('develop-22222222', image, answer);
    assert.ok(
      missing.stderr.includes(`${image} is not available; nothing was changed`),
      missing.stderr,
    );
    assert.deepEqual(missing.others, []);
    assert.equal(existsSync(resolve(installRoot, 'backups')), false);
  }

  // No answer is not a missing image: the daemon can have another connection.
  const offline = upgrade(
    'develop-22222222',
    'roomote-app:develop-22222222',
    'dial tcp: i/o timeout',
  );
  assert.match(offline.stdout, /Creating a pre-upgrade backup/);
  assert.notDeepEqual(offline.others, []);

  const same = upgrade('develop-11111111');
  assert.match(same.stdout, /Already on the newest build, develop-11111111;/);
  assert.doesNotMatch(same.stdout, /Moving from/);
  assert.match(same.stdout, /Creating a pre-upgrade backup/);
});
