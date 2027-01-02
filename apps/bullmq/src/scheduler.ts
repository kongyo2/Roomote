import { Queue, QueueEvents, Worker, Job } from 'bullmq';

import {
  announcerJob,
  codeQualityAuditorJob,
  codeqlTriageJob,
  conflictScanJob,
  customAutomationsJob,
  dependabotTriageJob,
  vulnerabilityWatchJob,
  managerStatsJob,
  providerUsageLimitJob,
  securityAuditorJob,
  sentryTriageJob,
  suggesterJob,
  notifyWebTaskInitiatorOnSettle,
  processSessionAttentionNotificationJob,
  type SessionAttentionNotificationJob,
  type WebTaskInitiatorSettleNotificationJob,
  type AutomationJobResult,
  type AutomationRunOpts,
  SCHEDULED_AUTOMATION_RUN_CONTEXT,
} from '@roomote/sdk/server';
import {
  processSessionTitleRefreshJob,
  type SessionTitleRefreshJob,
} from '@roomote/cloud-agents/server';

import { removeSchedulersWithStaleOffsets } from './job-scheduler-repair';
import { getRedis } from './redis';
import {
  ScheduledJobName,
  type ScheduledAutomationJobName,
  type SchedulerJobName,
} from './types';
import {
  heartbeatJob,
  sleepCheckJob,
  refreshSnapshotsJob,
  rebuildRetiredSnapshotsJob,
  pullRequestAnalyticsSyncJob,
  instancePingJob,
  webhookCleanupJob,
  standbyRetentionJob,
  prReviewNotificationDispatchJob,
  brainOutboxDrainJob,
  brainCollectorsJob,
  brainMaintenanceJob,
  sessionsReconcileJob,
  threadFooterRefreshJob,
  releaseAnnouncementsJob,
} from './scheduled-jobs';

const QUEUE_NAME = 'scheduled-jobs';

const RETIRED_JOB_SCHEDULER_NAMES = [
  'SnapshotCheck',
  'QueueConsumer',
  'Coach',
  'ConflictScan',
  'Announcer',
  'Suggester',
  'ManagerStats',
  'SentryTriage',
  'DependabotTriage',
  'SecurityAuditor',
  'CodeQualityAuditor',
  'CiFailureTriage',
  'ProviderUsageLimitCheck',
  'SessionDoneWebhookDelivery',
  'LicenseUsageSync',
  'LicenseUsageHeartbeat',
] as const;

type ScheduledJob = Job<unknown, void, string>;
type SchedulerOptions = {
  onSessionDoneApplied?: (event: {
    sessionId: string;
    judgmentId: string;
  }) => void;
};

const AUTOMATION_JOBS: Record<
  ScheduledAutomationJobName,
  (opts: AutomationRunOpts) => Promise<AutomationJobResult>
> = {
  conflict_resolver: conflictScanJob,
  suggester: suggesterJob,
  announcer: announcerJob,
  manager_stats: managerStatsJob,
  provider_usage_limit: providerUsageLimitJob,
  sentry_triage: sentryTriageJob,
  dependabot_triage: dependabotTriageJob,
  vulnerability_watch: vulnerabilityWatchJob,
  codeql_triage: codeqlTriageJob,
  security_auditor: securityAuditorJob,
  code_quality_auditor: codeQualityAuditorJob,
};

function isAutomationJobName(name: string): name is ScheduledAutomationJobName {
  return name in AUTOMATION_JOBS;
}

async function createJobs(queue: Queue): Promise<void> {
  for (const retiredName of RETIRED_JOB_SCHEDULER_NAMES) {
    await queue.removeJobScheduler(retiredName);
  }

  const staleSchedulers = await removeSchedulersWithStaleOffsets(queue);
  if (staleSchedulers.length > 0) {
    console.warn(
      `[scheduler] Re-creating job schedulers with stale offsets: ${staleSchedulers.join(', ')}`,
    );
  }

  await queue.upsertJobScheduler(
    ScheduledJobName.Heartbeat,
    { every: 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.SleepCheck,
    { every: 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.StandbyRetention,
    { every: 5 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.RefreshSnapshots,
    { every: 24 * 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.RebuildRetiredSnapshots,
    { every: 5 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'vulnerability_watch' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );
  await queue.upsertJobScheduler(
    'conflict_resolver' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'announcer' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'suggester' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'manager_stats' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'provider_usage_limit' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'sentry_triage' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'dependabot_triage' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'codeql_triage' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'security_auditor' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    'code_quality_auditor' satisfies ScheduledAutomationJobName,
    { every: 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.CustomAutomations,
    { every: 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.PullRequestAnalyticsSync,
    { every: 15 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.InstancePing,
    { every: 24 * 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.PrReviewNotificationDispatch,
    { every: 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.WebhookCleanup,
    { every: 24 * 60 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.BrainOutboxDrain,
    { every: 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.BrainCollectors,
    { every: 15 * 60 * 1000 },
  );

  await queue.upsertJobScheduler(
    ScheduledJobName.BrainMaintenance,
    { pattern: '0 7 * * *' },
  );

  await queue.upsertJobScheduler(ScheduledJobName.SessionsReconcile, {
    every: 60 * 1000,
  });
  await queue.upsertJobScheduler(ScheduledJobName.ThreadFooterRefresh, {
    every: 30 * 1000,
  });
  await queue.upsertJobScheduler(ScheduledJobName.ReleaseAnnouncements, {
    every: 60 * 1000,
  });

  const schedulers = await queue.getJobSchedulers();
  console.log('[createJobs] getJobSchedulers ->', schedulers);
}

const QUIET_JOB_NAMES: ReadonlySet<string> = new Set([
  ScheduledJobName.PrReviewNotificationDispatch,
  ScheduledJobName.Heartbeat,
]);

const runJobs = async (
  job: ScheduledJob,
  options: SchedulerOptions,
): Promise<void> => {
  if (!QUIET_JOB_NAMES.has(job.name)) {
    console.log(`[runJobs] processing job ${job.id} of type ${job.name}`);
  }

  if (isAutomationJobName(job.name)) {
    await AUTOMATION_JOBS[job.name]({
      context: SCHEDULED_AUTOMATION_RUN_CONTEXT,
    });
    return;
  }

  if ((RETIRED_JOB_SCHEDULER_NAMES as readonly string[]).includes(job.name)) {
    return;
  }

  switch (job.name) {
    case ScheduledJobName.Heartbeat:
      return heartbeatJob();
    case ScheduledJobName.SleepCheck:
      return sleepCheckJob();
    case ScheduledJobName.RefreshSnapshots:
      return refreshSnapshotsJob();
    case ScheduledJobName.RebuildRetiredSnapshots:
      return rebuildRetiredSnapshotsJob();
    case ScheduledJobName.PullRequestAnalyticsSync:
      return pullRequestAnalyticsSyncJob(job.data ?? {});
    case ScheduledJobName.InstancePing:
      return instancePingJob();
    case ScheduledJobName.WebhookCleanup:
      return webhookCleanupJob();
    case ScheduledJobName.StandbyRetention:
      return standbyRetentionJob();
    case ScheduledJobName.PrReviewNotificationDispatch:
      return prReviewNotificationDispatchJob();
    case ScheduledJobName.BrainOutboxDrain:
      return brainOutboxDrainJob();
    case ScheduledJobName.BrainCollectors:
      return brainCollectorsJob();
    case ScheduledJobName.BrainMaintenance:
      return brainMaintenanceJob();
    case ScheduledJobName.SessionsReconcile:
      return sessionsReconcileJob({
        onDoneApplied: options.onSessionDoneApplied,
      });
    case ScheduledJobName.ThreadFooterRefresh:
      return threadFooterRefreshJob();
    case ScheduledJobName.ReleaseAnnouncements:
      return releaseAnnouncementsJob();
    case ScheduledJobName.WebTaskInitiatorSettleNotification: {
      const data = job.data as WebTaskInitiatorSettleNotificationJob;
      const result = await notifyWebTaskInitiatorOnSettle(
        { id: data.runId, taskId: data.taskId },
        data.status,
      );
      if (result === 'failed') {
        throw new Error(
          `Personal settlement notification failed for run ${data.runId}`,
        );
      }
      return;
    }
    case ScheduledJobName.SessionAttentionNotification: {
      const result = await processSessionAttentionNotificationJob(
        job.data as SessionAttentionNotificationJob,
      );
      if (result === 'failed') {
        throw new Error('Session attention notification failed');
      }
      return;
    }
    case ScheduledJobName.SessionTitleRefresh:
      return processSessionTitleRefreshJob(job.data as SessionTitleRefreshJob);
    case ScheduledJobName.CustomAutomations:
      await customAutomationsJob({
        context: SCHEDULED_AUTOMATION_RUN_CONTEXT,
      });
      return;
    default:
      throw new Error(`Unknown job type: ${job.name}`);
  }
};

export async function startScheduler(options: SchedulerOptions = {}) {
  const connection = getRedis();

  const queue = new Queue<unknown, void, SchedulerJobName>(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 3600, count: 100 },
      removeOnFail: { age: 24 * 3600 },
    },
  });

  try {
    await createJobs(queue);
  } catch (error) {
    await queue.close().catch(() => {});
    throw error;
  }

  const worker = new Worker<unknown, void, string>(
    QUEUE_NAME,
    (job) => runJobs(job, options),
    {
      connection,
      concurrency: 5,
      autorun: true,
    },
  );

  worker.on('completed', (job) => {
    if (!QUIET_JOB_NAMES.has(job.name)) {
      console.log(
        `[Worker#on(completed)] job ${job.id} completed successfully`,
      );
    }
  });

  worker.on('failed', (job, err) =>
    console.error(`[Worker#on(failed)] job ${job?.id} failed:`, err),
  );

  worker.on('error', (err) =>
    console.error('[Worker#on(error)] error ->', err),
  );

  const queueEvents = new QueueEvents(QUEUE_NAME, { connection });

  queueEvents.on('failed', ({ jobId, failedReason }) =>
    console.error(
      `[QueueEvents#on(failed)] job ${jobId} failed: ${failedReason}`,
    ),
  );

  return {
    schedulerQueue: queue,
    schedulerWorker: worker,
    schedulerQueueEvents: queueEvents,
  };
}
