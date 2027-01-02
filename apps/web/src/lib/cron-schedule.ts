import { CronExpressionParser } from 'cron-parser';
import cronstrue from 'cronstrue';

import { CUSTOM_AUTOMATION_CRON_MAX_LENGTH } from '@roomote/types';

type ParsedCronSchedule = {
  cronExpression: string;
  summary: string;
  nextRunAt: Date;
};

export function tryParseCronSchedule(
  input: string,
  timeZone: string,
  now = new Date(),
): ParsedCronSchedule | null {
  const cronExpression = input.trim().replace(/\s+/g, ' ');
  if (
    !cronExpression ||
    cronExpression.length > CUSTOM_AUTOMATION_CRON_MAX_LENGTH ||
    cronExpression.split(' ').length !== 5
  ) {
    return null;
  }

  try {
    const interval = CronExpressionParser.parse(cronExpression, {
      currentDate: now,
      tz: timeZone,
    });
    return {
      cronExpression,
      summary: summarizeCronExpression(cronExpression),
      nextRunAt: interval.next().toDate(),
    };
  } catch {
    return null;
  }
}

function summarizeCronExpression(cronExpression: string): string {
  const summary = cronstrue.toString(cronExpression, { verbose: false });
  const [, , dayOfMonth, month, dayOfWeek] = cronExpression.split(' ');
  const isDaily = dayOfMonth === '*' && month === '*' && dayOfWeek === '*';
  return isDaily && summary.startsWith('At ')
    ? `Daily ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`
    : summary;
}
