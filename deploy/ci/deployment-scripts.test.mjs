import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import {
  chmodSync,
  existsSync,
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
  const installCommand = (repository) =>
    `https://raw.githubusercontent.com/${repository}/develop/deploy/install.sh | sudo bash`;

  for (const [args, repository] of [
    [[], distributionRepository],
    [['--repo', 'RooCodeInc/Roomote'], 'RooCodeInc/Roomote'],
  ]) {
    const result = runInstaller(...args);
    assert.equal(result.status, 1);
    assert.ok(
      result.stderr.includes(installCommand(repository)),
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
