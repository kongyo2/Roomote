import { describe, expect, it, vi } from 'vitest';

import { destroyDockerInstance, getDockerInstanceStatus } from './docker';

/** The shape `execFile` rejects with when the docker CLI exits non-zero. */
function dockerError(stderr: string) {
  return Object.assign(new Error(`Command failed: docker\n${stderr}`), {
    code: 1,
    stderr,
  });
}

describe('destroyDockerInstance', () => {
  it('disconnects every remaining endpoint before removing the task network', async () => {
    const runDocker = vi.fn(async (args: string[]) => {
      if (args[0] === 'network' && args[1] === 'inspect') {
        return JSON.stringify([
          {
            Containers: {
              api123: { Name: 'roomote-api' },
              preview456: { Name: 'roomote-preview-proxy' },
            },
          },
        ]);
      }
      return '';
    });

    await destroyDockerInstance({ instanceId: 'roomote-worker-42' }, runDocker);

    expect(runDocker).toHaveBeenCalledWith(
      ['network', 'disconnect', '-f', 'roomote-task-42', 'api123'],
      { signal: undefined, allowFailure: true },
    );
    expect(runDocker).toHaveBeenCalledWith(
      ['network', 'disconnect', '-f', 'roomote-task-42', 'preview456'],
      { signal: undefined, allowFailure: true },
    );
    expect(runDocker).toHaveBeenCalledWith(
      ['network', 'rm', 'roomote-task-42'],
      { signal: undefined, allowFailure: true },
    );

    const calls = runDocker.mock.calls.map(([args]) => args);
    const disconnectIndex = calls.findIndex((args) => args[1] === 'disconnect');
    const removeIndex = calls.findIndex(
      (args) => args[0] === 'network' && args[1] === 'rm',
    );
    expect(removeIndex).toBeGreaterThan(disconnectIndex);
  });

  it('keeps repeated teardown idempotent when resources are already gone', async () => {
    const runDocker = vi.fn().mockResolvedValue('');

    await expect(
      destroyDockerInstance({ instanceId: 'roomote-worker-43' }, runDocker),
    ).resolves.toEqual({});

    expect(runDocker).toHaveBeenCalledWith(
      ['network', 'rm', 'roomote-task-43'],
      { signal: undefined, allowFailure: true },
    );
    expect(runDocker).toHaveBeenLastCalledWith(
      ['volume', 'rm', '-f', 'roomote-worker-43-workspace'],
      { signal: undefined, allowFailure: true },
    );
  });

  /** Fails the matching command the way `docker` does, honouring allowFailure. */
  const failingDocker = (failingArgs: string[], error: Error) =>
    vi.fn(async (args: string[], options?: { allowFailure?: boolean }) => {
      if (args.join(' ') === failingArgs.join(' ') && !options?.allowFailure) {
        throw error;
      }
      return '';
    });

  it('reports a worker container that could not be removed', async () => {
    const runDocker = failingDocker(
      ['rm', '-f', 'roomote-worker-44'],
      dockerError('Cannot connect to the Docker daemon'),
    );

    await expect(
      destroyDockerInstance({ instanceId: 'roomote-worker-44' }, runDocker),
    ).rejects.toThrow('Cannot connect to the Docker daemon');
  });

  it('removes the network and volume of a worker container that is already gone', async () => {
    const runDocker = failingDocker(
      ['rm', '-f', 'roomote-worker-45'],
      dockerError(
        'Error response from daemon: No such container: roomote-worker-45',
      ),
    );

    await expect(
      destroyDockerInstance({ instanceId: 'roomote-worker-45' }, runDocker),
    ).resolves.toEqual({});

    expect(runDocker).toHaveBeenCalledWith(
      ['network', 'rm', 'roomote-task-45'],
      { signal: undefined, allowFailure: true },
    );
    expect(runDocker).toHaveBeenLastCalledWith(
      ['volume', 'rm', '-f', 'roomote-worker-45-workspace'],
      { signal: undefined, allowFailure: true },
    );
  });
});

describe('getDockerInstanceStatus', () => {
  const input = { instanceId: 'roomote-worker-46' };

  it.each([
    ['running', 'running'],
    ['created', 'pending'],
    ['restarting', 'pending'],
    ['exited', 'stopped'],
    ['dead', 'stopped'],
    ['paused', 'unknown'],
  ])('maps container state %s to %s', async (state, status) => {
    await expect(
      getDockerInstanceStatus(input, vi.fn().mockResolvedValue(state)),
    ).resolves.toEqual({ status });
  });

  it('reports unknown for a missing container behind the Docker socket proxy', async () => {
    // The proxy denies /plugins, which a bare `docker inspect` falls through to.
    const runDocker = vi.fn(async (args: string[]): Promise<string> => {
      throw dockerError(
        args[0] === 'container'
          ? 'Error response from daemon: No such container: roomote-worker-46'
          : 'Error response from daemon: <html><body><h1>403 Forbidden</h1></body></html>',
      );
    });

    await expect(getDockerInstanceStatus(input, runDocker)).resolves.toEqual({
      status: 'unknown',
    });
    expect(runDocker).toHaveBeenCalledExactlyOnceWith(
      [
        'container',
        'inspect',
        '--format',
        '{{.State.Status}}',
        'roomote-worker-46',
      ],
      { signal: undefined },
    );
  });

  it('reports unknown when the docker CLI is not installed', async () => {
    const error = Object.assign(new Error('spawn docker ENOENT'), {
      code: 'ENOENT',
    });

    await expect(
      getDockerInstanceStatus(input, vi.fn().mockRejectedValue(error)),
    ).resolves.toEqual({ status: 'unknown' });
  });

  it('rejects when the daemon cannot be asked', async () => {
    await expect(
      getDockerInstanceStatus(
        input,
        vi
          .fn()
          .mockRejectedValue(
            dockerError(
              'dial unix /var/run/docker.sock: connect: no such file or directory',
            ),
          ),
      ),
    ).rejects.toThrow('docker.sock');
  });
});
