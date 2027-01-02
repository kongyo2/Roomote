import path from 'node:path';

import { WorkerReleaseWatcherService } from './services/worker-release-watcher';

const rootDir = path.resolve(process.cwd(), '../..');

const watcher = new WorkerReleaseWatcherService(rootDir);
await watcher.start();

process.on('SIGINT', () => {
  watcher.stop();
  process.exit(0);
});

process.on('SIGTERM', () => {
  watcher.stop();
  process.exit(0);
});
