export type HarnessLogger = Pick<Console, 'log' | 'info' | 'warn' | 'error'> & {
  runId: number;
  filePath: string;
  flush?: () => Promise<void>;
};

type LogMethods = Pick<Console, 'log' | 'info' | 'warn' | 'error'>;

type WorkerLogLevel = keyof LogMethods;

export interface WorkerLogEntry {
  timestamp: string;
  logger: 'startup' | 'harness';
  level: WorkerLogLevel;
  message: string;
  channel?: 'user' | 'debug';
  runId?: number;
  filePath?: string;
}

export interface WorkerLogSink {
  write(entry: WorkerLogEntry): void;
  flush?(): Promise<void>;
}

export interface StartupLogger {
  userLog: LogMethods;
  debug: LogMethods;
  setFilePath: (filePath: string) => void;
}
