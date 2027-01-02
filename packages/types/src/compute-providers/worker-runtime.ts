export const SANDBOX_TIMEOUT_MS = 5 * 60 * 60 * 1_000;

export const SANDBOX_DEFAULT_VCPUS = 8;

export const SANDBOX_MEMORY_MIB_PER_VCPU = 2_048;

export const SANDBOX_DEFAULT_MEMORY_MIB =
  SANDBOX_DEFAULT_VCPUS * SANDBOX_MEMORY_MIB_PER_VCPU;

export const TASK_SANDBOX_DEFAULT_MEMORY_MIB = 4_096;

export const TASK_SANDBOX_DOCKER_MEMORY_MIB = 8_192;

export const SANDBOX_FILES_DIR = '/sandbox';

export const SNAPSHOT_JOB_RETRY_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5_000 },
} as const;

export const DOCKER_VALIDATION_QUEUE_NAME = 'docker-validation-jobs';
