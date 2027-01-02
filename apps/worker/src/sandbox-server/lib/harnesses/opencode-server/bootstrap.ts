import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import {
  generateOpenCodeConfig,
  OPENCODE_AUTH_FILE_NAME,
  resolveOpenCodeDataDir,
  ROOMOTE_OPENCODE_SLACK_STOP_HOOK_FILE_NAME,
  type OpenCodeConfigMcpServer,
} from '../../../../run-task/agent-home';
import type { HarnessLogger } from '../../../../logging';
import {
  DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES,
  isReservedRuntimeMcpEnvVarName,
  OPENCODE_AUTH_CONTENT_ENV_VAR_NAME,
  redactReservedOpenCodeEnvReferences,
  REFUSED_ENV_REFERENCE_PLACEHOLDER,
  type ReasoningEffort,
} from '@roomote/types';

import {
  parseDirectMcpConfig,
  resolveHeaderEnvVarNameForOpenCode,
} from './mcp-config';
import type { DirectMcpConfig } from '../direct-mcp-config';
import {
  resolveOpenCodePluginSeedVersion,
  seedOpenCodePluginDependencies,
} from './seed-opencode-plugin-deps';

const OPENCODE_BASH_ENV_FILE_NAME = 'roomote-opencode-env.sh';

function normalizeOpenCodeRuntimeEnv(
  runtimeEnv: Record<string, string>,
): Record<string, string> {
  const normalized = { ...runtimeEnv };
  const homeDir = normalized.HOME ?? process.env.HOME ?? os.homedir();

  normalized.HOME = homeDir;
  normalized.XDG_CONFIG_HOME =
    normalized.XDG_CONFIG_HOME?.trim() || path.join(homeDir, '.config');
  normalized.PATH = normalized.PATH?.trim() || process.env.PATH || '';

  return normalized;
}

function sanitizeEnvVarSegment(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();

  return sanitized || 'SERVER';
}

function createHeaderEnvVarName(
  serverName: string,
  headerName: string,
): string {
  return `ROOMOTE_DIRECT_MCP_HEADER_${sanitizeEnvVarSegment(
    serverName,
  )}_${sanitizeEnvVarSegment(headerName)}`;
}

function createBearerTokenEnvVarName(serverName: string): string {
  return `ROOMOTE_DIRECT_MCP_BEARER_TOKEN_${sanitizeEnvVarSegment(serverName)}`;
}

function operatorEnvReference(name: string): string {
  return isReservedRuntimeMcpEnvVarName(name)
    ? REFUSED_ENV_REFERENCE_PLACEHOLDER
    : `{env:${name}}`;
}

function convertHeaderEnvSubstitutions(options: {
  serverName: string;
  headerName: string;
  value: string;
  runtimeEnv: Record<string, string>;
}): string {
  const value = redactReservedOpenCodeEnvReferences(options.value);
  const bareEnvVar = resolveHeaderEnvVarNameForOpenCode(value);

  if (bareEnvVar) {
    return operatorEnvReference(bareEnvVar);
  }

  const openCodeEnvVarMatch = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(
    value.trim(),
  );

  if (openCodeEnvVarMatch?.[1]) {
    return operatorEnvReference(openCodeEnvVarMatch[1]);
  }

  const trimmedValue = value.trim();
  const bearerEnvVarMatch = /^Bearer\s+\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u.exec(
    trimmedValue,
  );

  if (bearerEnvVarMatch?.[1]) {
    return `Bearer ${operatorEnvReference(bearerEnvVarMatch[1])}`;
  }

  const bearerOpenCodeEnvVarMatch =
    /^Bearer\s+\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(trimmedValue);

  if (bearerOpenCodeEnvVarMatch?.[1]) {
    return `Bearer ${operatorEnvReference(bearerOpenCodeEnvVarMatch[1])}`;
  }

  if (options.headerName.toLowerCase() === 'authorization') {
    const bearerTokenMatch = /^Bearer\s+(.+)$/u.exec(trimmedValue);
    const bearerToken = bearerTokenMatch?.[1]?.trim();

    if (bearerToken) {
      const envVarName = createBearerTokenEnvVarName(options.serverName);
      options.runtimeEnv[envVarName] = bearerToken;
      return `Bearer {env:${envVarName}}`;
    }
  }

  const envVarName = createHeaderEnvVarName(
    options.serverName,
    options.headerName,
  );
  options.runtimeEnv[envVarName] = value;

  return `{env:${envVarName}}`;
}

function normalizeOpenCodeMcpServers(
  mcpServers: Record<string, DirectMcpConfig>,
  runtimeEnv: Record<string, string>,
): OpenCodeConfigMcpServer[] {
  return Object.entries(mcpServers).map(([rawName, config]) => {
    const name = redactReservedOpenCodeEnvReferences(rawName);

    if (config.type === 'stdio') {
      const environment = Object.fromEntries(
        Object.entries(config.env).map(([envName, envValue]) => [
          redactReservedOpenCodeEnvReferences(envName),
          redactReservedOpenCodeEnvReferences(envValue),
        ]),
      );

      return {
        type: 'local',
        name,
        command: redactReservedOpenCodeEnvReferences(config.command),
        ...(config.args.length > 0
          ? { args: config.args.map(redactReservedOpenCodeEnvReferences) }
          : {}),
        ...(Object.keys(environment).length > 0 ? { environment } : {}),
      };
    }

    const headers = Object.fromEntries(
      Object.entries(config.headers).map(([rawHeaderName, headerValue]) => {
        const headerName = redactReservedOpenCodeEnvReferences(rawHeaderName);

        return [
          headerName,
          convertHeaderEnvSubstitutions({
            serverName: name,
            headerName,
            value: headerValue,
            runtimeEnv,
          }),
        ];
      }),
    );

    return {
      type: 'remote',
      name,
      url: redactReservedOpenCodeEnvReferences(config.url),
      ...(config.roomoteManaged
        ? { roomoteManaged: config.roomoteManaged }
        : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
  });
}

export async function prepareOpenCodeCommandEnv(options: {
  runtimeEnv: Record<string, string>;
  workspacePath: string;
  mcpServers?: Record<string, unknown>;
  toolApprovalPermission?: Record<string, 'allow' | 'ask' | 'deny'>;
  model?: string;
  reasoningEffortOverride?: ReasoningEffort;
  developerInstructionsContent?: string;
  logger: HarnessLogger;
}): Promise<{
  commandEnv: Record<string, string>;
  model?: string;
  modelOverrideApplied: boolean;
}> {
  const commandEnv = normalizeOpenCodeRuntimeEnv(options.runtimeEnv);
  const parsedMcpServers = Object.fromEntries(
    Object.entries(options.mcpServers ?? {}).flatMap(([name, config]) => {
      const parsedConfig = parseDirectMcpConfig(config);

      if (!parsedConfig) {
        options.logger.info(
          `Skipping unsupported OpenCode MCP config name=${name}`,
        );
        return [];
      }

      return [[name, parsedConfig]];
    }),
  );
  const homeDir = commandEnv.HOME;

  if (!homeDir) {
    throw new Error('OpenCode command environment did not resolve HOME.');
  }

  const { configContent, openCodeConfigDir, model, modelOverrideApplied } =
    generateOpenCodeConfig({
      homeDir,
      runtimeEnv: commandEnv,
      developerInstructionsContent: options.developerInstructionsContent,
      mcpServers: normalizeOpenCodeMcpServers(parsedMcpServers, commandEnv),
      toolApprovalPermission: options.toolApprovalPermission,
      model: options.model,
      reasoningEffortOverride: options.reasoningEffortOverride,
    });
  commandEnv.OPENCODE_CONFIG_CONTENT = configContent;
  commandEnv.OPENCODE_DISABLE_PROJECT_CONFIG = '1';
  commandEnv.ROOMOTE_NODE_EXECUTABLE = process.execPath;
  commandEnv.ROOMOTE_OPENCODE_SLACK_STOP_HOOK_SCRIPT = path.join(
    openCodeConfigDir,
    ROOMOTE_OPENCODE_SLACK_STOP_HOOK_FILE_NAME,
  );
  if (
    commandEnv.ROOMOTE_SLACK_REPLY_SATISFACTION_STATE_FILE &&
    !commandEnv.ROOMOTE_SLACK_HOOK_DEBUG
  ) {
    commandEnv.ROOMOTE_SLACK_HOOK_DEBUG = '1';
  }

  delete commandEnv[OPENCODE_AUTH_CONTENT_ENV_VAR_NAME];
  await removeOpenCodeAuthJson({
    commandEnv,
    homeDir,
    logger: options.logger,
  });

  await materializeOpenCodeBashEnvOverlay({ commandEnv, homeDir });

  const pluginSeedVersion = await resolveOpenCodePluginSeedVersion({
    env: commandEnv,
    pathEnv: commandEnv.PATH,
  });
  await seedOpenCodePluginDependencies({
    configDir: openCodeConfigDir,
    version: pluginSeedVersion,
    logger: options.logger,
    env: commandEnv,
  });

  options.logger.info(
    `Prepared OpenCode config overlayDir=${openCodeConfigDir} workspace=${options.workspacePath} mcpServers=${
      Object.keys(parsedMcpServers).length
    } model=${model ?? 'roomote-model-default'} pluginSeedVersion=${pluginSeedVersion}`,
  );

  return { commandEnv, model, modelOverrideApplied };
}

function quoteForBash(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

async function materializeOpenCodeBashEnvOverlay(options: {
  commandEnv: Record<string, string>;
  homeDir: string;
}): Promise<void> {
  const { commandEnv, homeDir } = options;
  const inheritedBashEnv = commandEnv.BASH_ENV?.trim();

  if (!inheritedBashEnv) {
    return;
  }

  const dataDir = resolveOpenCodeDataDir(homeDir, commandEnv);
  await fs.mkdir(dataDir, { recursive: true });
  const overlayPath = path.join(dataDir, OPENCODE_BASH_ENV_FILE_NAME);
  await fs.writeFile(
    overlayPath,
    [
      '#!/usr/bin/env bash',
      '# Generated by Roomote. Do not edit.',
      `source ${quoteForBash(inheritedBashEnv)}`,
      ...DISABLED_MODEL_PROVIDER_ENV_VAR_NAMES.map(
        (envVarName) => `unset ${envVarName}`,
      ),
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  commandEnv.BASH_ENV = overlayPath;
}

async function removeOpenCodeAuthJson(options: {
  commandEnv: Record<string, string>;
  homeDir: string;
  logger: HarnessLogger;
}): Promise<void> {
  const dataDir = resolveOpenCodeDataDir(options.homeDir, options.commandEnv);
  const authFilePath = path.join(dataDir, OPENCODE_AUTH_FILE_NAME);

  try {
    await fs.rm(authFilePath, { force: true });
    options.logger.info(
      `Ensured OpenCode auth.json is absent from task sandbox at ${authFilePath}`,
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unknown auth.json remove error';

    throw new Error(
      `Failed to remove OpenCode auth.json from task sandbox: ${message}`,
      { cause: error },
    );
  }
}
