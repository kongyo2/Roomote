import { randomUUID } from 'node:crypto';

import { db, inArray, taskFactory, taskRuns } from '@roomote/db/server';
import { RunStatus, TaskPayloadKind } from '@roomote/types';

import { isDockerContainerStillNeeded } from '../sleep-check';

/**
 * A resumed run works in the container of the run it resumed, so a finished
 * run's container can belong to standby retention or to another live run.
 */
describe('Docker containers of finished runs that are still needed (real database)', () => {
  const createdRunIds: number[] = [];

  async function insertRun(values: Partial<typeof taskRuns.$inferInsert>) {
    const task = await taskFactory.create();
    const [run] = await db
      .insert(taskRuns)
      .values({
        taskId: task.id,
        payloadKind: TaskPayloadKind.StandardTask,
        payload: { repo: 'acme/repo', description: 'shared-container test' },
        status: RunStatus.Completed,
        vendor: 'docker',
        ...values,
      })
      .returning({ id: taskRuns.id, machineId: taskRuns.machineId });
    createdRunIds.push(run!.id);
    return run!;
  }

  const newHandle = () => `roomote-worker-${randomUUID()}`;
  const insertFailedRun = (handle: string) =>
    insertRun({ status: RunStatus.Failed, machineId: handle });

  afterAll(async () => {
    if (createdRunIds.length > 0) {
      await db.delete(taskRuns).where(inArray(taskRuns.id, createdRunIds));
    }
  });

  it('protects a stopped container that another run retains on standby', async () => {
    const handle = newHandle();
    await insertRun({ machineId: handle, snapshotId: handle });
    const failedResume = await insertFailedRun(handle);

    expect(await isDockerContainerStillNeeded(failedResume, 'stopped')).toBe(
      true,
    );
    // Standby retention owns stopped containers only.
    expect(await isDockerContainerStillNeeded(failedResume, 'running')).toBe(
      false,
    );
  });

  it('protects nothing on behalf of the run itself, finished runs, or other providers', async () => {
    const handle = newHandle();
    const failed = await insertRun({
      status: RunStatus.Failed,
      machineId: handle,
      sourceSnapshotId: handle,
      snapshotId: handle,
    });
    await insertRun({ machineId: handle, sourceSnapshotId: handle });
    await insertRun({ vendor: 'box', machineId: handle, snapshotId: handle });
    await insertRun({
      vendor: 'box',
      status: RunStatus.Running,
      machineId: handle,
    });

    expect(await isDockerContainerStillNeeded(failed, 'stopped')).toBe(false);
    expect(await isDockerContainerStillNeeded(failed, 'running')).toBe(false);
  });

  it.each(['stopped', 'running'])(
    'protects a %s container that an active run is about to resume',
    async (instanceStatus) => {
      const handle = newHandle();
      const failed = await insertFailedRun(handle);
      await insertRun({
        status: RunStatus.Pending,
        sourceSnapshotId: handle,
      });

      expect(await isDockerContainerStillNeeded(failed, instanceStatus)).toBe(
        true,
      );
    },
  );

  it.each(['stopped', 'running'])(
    'protects a %s container that an active run works in',
    async (instanceStatus) => {
      const handle = newHandle();
      const failed = await insertFailedRun(handle);
      await insertRun({ status: RunStatus.Idle, machineId: handle });

      expect(await isDockerContainerStillNeeded(failed, instanceStatus)).toBe(
        true,
      );
    },
  );
});
