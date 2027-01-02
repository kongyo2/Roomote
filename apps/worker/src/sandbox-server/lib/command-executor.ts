import * as path from 'path';

import { execa, type ExecaError } from 'execa';

import type { CommandExecutionResult, StreamChunk } from '../types';

import { DEFAULT_COMMAND_TIMEOUT } from '../trpc';
import { resolveSafeTailFilePath } from './tail-file-path';

interface ExecuteOptions {
  cwd: string;

  timeout?: number;

  signal?: AbortSignal;
}

interface ExecuteStreamOptions extends ExecuteOptions {
  onChunk: (chunk: StreamChunk) => void;
}

export interface StreamHandle {
  promise: Promise<void>;

  kill: () => void;
}

export interface GitRepo {
  name: string;

  path: string;
}

export class CommandExecutor {
  static async gitDiff(
    options: ExecuteOptions & { baseSha?: string },
  ): Promise<CommandExecutionResult> {
    const args = options.baseSha
      ? ['git', 'diff', options.baseSha]
      : ['git', 'diff'];

    return this.runCommand(args as [string, ...string[]], options);
  }

  static async gitAddIntentToAdd(
    options: ExecuteOptions,
  ): Promise<CommandExecutionResult> {
    return this.runCommand(['git', 'add', '--intent-to-add', '.'], options);
  }

  static async gitFindRepos(options: ExecuteOptions): Promise<GitRepo[]> {
    const result = await this.runCommand(
      ['find', options.cwd, '-maxdepth', '3', '-name', '.git', '-type', 'd'],
      options,
    );

    if (!result.success || !result.stdout.trim()) {
      return [];
    }

    return result.stdout
      .trim()
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((gitDir) => {
        const repoDir = path.dirname(gitDir);
        const relative = path.relative(options.cwd, repoDir);
        const name = relative === '' ? '.' : relative;
        return { name, path: repoDir };
      });
  }

  static tailStream(
    filePath: string,
    options: ExecuteStreamOptions,
  ): StreamHandle {
    const safePath = resolveSafeTailFilePath(filePath);

    return this.runCommandStream(['tail', '-f', '--', safePath], options);
  }

  private static async runCommand(
    args: [string, ...string[]],
    options: ExecuteOptions,
  ): Promise<CommandExecutionResult> {
    const { cwd, timeout = DEFAULT_COMMAND_TIMEOUT, signal } = options;
    const startTime = Date.now();
    const [command, ...commandArgs] = args;

    try {
      const result = await execa(command, commandArgs, {
        cwd,
        timeout,
        reject: false,
        cancelSignal: signal,
      });

      return {
        success: result.exitCode === 0,
        exitCode: result.exitCode ?? 0,
        stdout: typeof result.stdout === 'string' ? result.stdout : '',
        stderr: typeof result.stderr === 'string' ? result.stderr : '',
        duration: Date.now() - startTime,
      };
    } catch (e) {
      const execaError = e as ExecaError;

      return {
        success: false,
        exitCode: execaError.exitCode ?? 1,
        stdout: typeof execaError.stdout === 'string' ? execaError.stdout : '',
        stderr: typeof execaError.stderr === 'string' ? execaError.stderr : '',
        duration: Date.now() - startTime,
        error: execaError.message,
      };
    }
  }

  private static runCommandStream(
    args: [string, ...string[]],
    options: ExecuteStreamOptions,
  ): StreamHandle {
    const { cwd, timeout = DEFAULT_COMMAND_TIMEOUT, signal, onChunk } = options;
    const [command, ...commandArgs] = args;

    const subprocess = execa(command, commandArgs, {
      cwd,
      timeout,
      reject: false,
      cancelSignal: signal,
    });

    subprocess.stdout?.setEncoding('utf8').on('data', (data: string) => {
      onChunk({ type: 'stdout', data, timestamp: new Date() });
    });

    subprocess.stderr?.setEncoding('utf8').on('data', (data: string) => {
      onChunk({ type: 'stderr', data, timestamp: new Date() });
    });

    const promise = subprocess
      .then((result) => {
        onChunk({
          type: 'exit',
          exitCode: result.exitCode,
          timestamp: new Date(),
        });
      })
      .catch((e: ExecaError) => {
        onChunk({
          type: e.timedOut ? 'timeout' : 'exit',
          exitCode: e.exitCode ?? 1,
          timestamp: new Date(),
        });
      });

    return { promise, kill: () => subprocess.kill() };
  }
}
