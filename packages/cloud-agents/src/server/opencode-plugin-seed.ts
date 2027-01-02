import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const OPENCODE_PLUGIN_PACKAGE_NAME = '@opencode-ai/plugin';
export const OPENCODE_PLUGIN_SEED_DIR_ENV = 'ROOMOTE_OPENCODE_PLUGIN_SEED_DIR';
const DEFAULT_OPENCODE_PLUGIN_SEED_DIR = '/opt/roomote/opencode-plugin-seed';

const SEED_COPY_ENTRIES = ['package-lock.json', 'node_modules'];

type OpenCodePluginSeedResult = 'already-complete' | 'copied' | 'no-seed';

type DependencyMaps = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

function readJson(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dependencyNames(maps: DependencyMaps): Set<string> {
  return new Set([
    ...Object.keys(maps.dependencies ?? {}),
    ...Object.keys(maps.devDependencies ?? {}),
    ...Object.keys(maps.peerDependencies ?? {}),
    ...Object.keys(maps.optionalDependencies ?? {}),
  ]);
}

export function isOpenCodePluginSeedComplete(configDir: string): boolean {
  const packageJson = readJson(join(configDir, 'package.json'));
  const lock = readJson(join(configDir, 'package-lock.json'));
  const installed = readJson(
    join(
      configDir,
      'node_modules',
      ...OPENCODE_PLUGIN_PACKAGE_NAME.split('/'),
      'package.json',
    ),
  );
  if (!isRecord(packageJson) || !isRecord(lock) || !isRecord(installed)) {
    return false;
  }

  const declared = dependencyNames(packageJson as DependencyMaps);
  declared.add(OPENCODE_PLUGIN_PACKAGE_NAME);
  const packages = isRecord(lock.packages) ? lock.packages : {};
  const root = isRecord(packages['']) ? packages[''] : {};
  const locked = dependencyNames(root as DependencyMaps);
  for (const name of declared) {
    if (!locked.has(name)) return false;
  }

  const declaredVersion = (packageJson as DependencyMaps).dependencies?.[
    OPENCODE_PLUGIN_PACKAGE_NAME
  ]
    ?.trim()
    .replace(/^[\^~>=<\s]+/u, '');
  return (
    typeof installed.version === 'string' &&
    installed.version.trim() !== '' &&
    (declaredVersion === undefined ||
      installed.version.trim() === declaredVersion)
  );
}

function resolveOpenCodePluginSeedSourceDir(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (
    env[OPENCODE_PLUGIN_SEED_DIR_ENV]?.trim() ||
    DEFAULT_OPENCODE_PLUGIN_SEED_DIR
  );
}

export function resolveOpenCodePluginInstallDirs(
  env: NodeJS.ProcessEnv,
): string[] {
  const xdgConfigHome =
    env.XDG_CONFIG_HOME?.trim() ||
    join(env.HOME?.trim() || homedir(), '.config');
  const globalDir = join(xdgConfigHome, 'opencode');
  const configDir = env.OPENCODE_CONFIG_DIR?.trim();
  return configDir && configDir !== globalDir
    ? [configDir, globalDir]
    : [globalDir];
}

let missingSeedWarned = false;

export function seedOpenCodePluginDependencies(
  configDir: string,
  env: NodeJS.ProcessEnv = process.env,
): OpenCodePluginSeedResult {
  if (isOpenCodePluginSeedComplete(configDir)) return 'already-complete';

  const sourceDir = resolveOpenCodePluginSeedSourceDir(env);
  if (!existsSync(sourceDir) || !isOpenCodePluginSeedComplete(sourceDir)) {
    if (!missingSeedWarned && existsSync(DEFAULT_OPENCODE_PLUGIN_SEED_DIR)) {
      missingSeedWarned = true;
      console.warn(
        `[OpenCode] Plugin seed at ${sourceDir} is incomplete; OpenCode will install ${OPENCODE_PLUGIN_PACKAGE_NAME} from the registry on first boot.`,
      );
    }
    return 'no-seed';
  }

  mkdirSync(configDir, { recursive: true });
  const existingPackageJson = readJson(join(configDir, 'package.json'));
  const seedPackageJson = readJson(join(sourceDir, 'package.json'));
  for (const entry of SEED_COPY_ENTRIES) {
    cpSync(join(sourceDir, entry), join(configDir, entry), {
      recursive: true,
      force: true,
    });
  }
  const mergedPackageJson = {
    ...(isRecord(existingPackageJson)
      ? existingPackageJson
      : isRecord(seedPackageJson)
        ? seedPackageJson
        : {}),
    dependencies: {
      ...(isRecord(existingPackageJson) &&
      isRecord(existingPackageJson.dependencies)
        ? existingPackageJson.dependencies
        : {}),
      ...(isRecord(seedPackageJson) && isRecord(seedPackageJson.dependencies)
        ? seedPackageJson.dependencies
        : {}),
    },
  };
  writeFileSync(
    join(configDir, 'package.json'),
    `${JSON.stringify(mergedPackageJson, null, 2)}\n`,
  );
  if (!isOpenCodePluginSeedComplete(configDir)) {
    throw new Error(
      `Copied the OpenCode plugin seed from ${sourceDir} into ${configDir}, but the result is still incomplete.`,
    );
  }
  return 'copied';
}

export function seedOpenCodePluginDependenciesForEnv(
  env: NodeJS.ProcessEnv,
): Record<string, OpenCodePluginSeedResult> {
  const results: Record<string, OpenCodePluginSeedResult> = {};
  for (const dir of resolveOpenCodePluginInstallDirs(env)) {
    results[dir] = seedOpenCodePluginDependencies(dir, env);
  }
  return results;
}
