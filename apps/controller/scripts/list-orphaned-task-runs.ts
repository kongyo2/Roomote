import { getOrphanedTaskRun } from '../src/orphaned-task-runs';

async function main(): Promise<void> {
  console.log(await getOrphanedTaskRun());
  process.exit(0);
}

main();
