import { CommandExecutor } from '../command-executor';

export interface ServiceContext {
  runId?: number;
  taskId?: string;
  publicKey?: string;
  workspaceRoot?: string;
  proxyPorts?: Record<string, number>;
  appPorts?: Record<string, number>;
  unauthenticatedPorts?: Set<string>;
  subdomains?: Record<string, string>;
  primaryPortName?: string | null;
  wildcardPrefixPorts?: Set<string>;
  authCookieName?: string;
  authBypassPaths?: Record<string, string[]>;
  authBypassHeaderValue?: string;
  authBypassHeaderName?: string;
}

export interface ServiceDefinition {
  defaultPort: number;
  install: (executor: CommandExecutor) => Promise<void>;
  start: (
    executor: CommandExecutor,
    port: number,
    context?: ServiceContext,
  ) => Promise<void>;
  healthCheck: (port: number) => Promise<boolean>;
  verifyManagedInstance?: (port: number) => Promise<boolean>;
  getConnectionInfo: (port: number) => {
    connectionString: string;
    envVars: Record<string, string>;
  };
}
