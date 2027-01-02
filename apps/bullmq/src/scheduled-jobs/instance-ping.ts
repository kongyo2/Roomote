import {
  collectInstanceReportStats,
  recordLatestKnownVersion,
} from '@roomote/db/server';
import {
  checkLatestVersion,
  isAnonymousAnalyticsEnabled,
  isTelemetryEnvAllowed,
  sendInstanceReport,
} from '@roomote/telemetry/server';

const LOG_PREFIX = '[instancePing]';

export async function instancePingJob(): Promise<void> {
  if (!isTelemetryEnvAllowed()) {
    console.log(
      `${LOG_PREFIX} skipped: telemetry is not allowed in this environment`,
    );
    return;
  }

  const versionCheck = await checkLatestVersion();
  if (versionCheck) {
    await recordLatestKnownVersion(versionCheck.latestVersion);
    console.log(
      `${LOG_PREFIX} latest known version: ${versionCheck.latestVersion ?? 'none'}`,
    );
  }

  if (!(await isAnonymousAnalyticsEnabled())) {
    console.log(
      `${LOG_PREFIX} instance report skipped: anonymous analytics is not enabled`,
    );
    return;
  }

  const stats = await collectInstanceReportStats();
  const sent = await sendInstanceReport(stats);
  console.log(`${LOG_PREFIX} instance report ${sent ? 'sent' : 'not sent'}`);

  if (!sent) {
    throw new Error('Instance report delivery failed');
  }
}
