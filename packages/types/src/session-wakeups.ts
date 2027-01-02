import { z } from 'zod';

export const SESSION_WAKEUP_NAME_MAX_LENGTH = 80;
export const SESSION_WAKEUP_NAME_MIN_LENGTH = 3;
export const SESSION_WAKEUP_PROMPT_MAX_LENGTH = 4_000;
export const SESSION_WAKEUP_PROMPT_MIN_LENGTH = 10;
export const SESSION_WAKEUP_SCHEDULE_MAX_LENGTH = 160;
export const MAX_ACTIVE_SESSION_WAKEUPS = 10;
export const SESSION_WAKEUP_MIN_INTERVAL_MINUTES = 1 / 60;
export const SESSION_WAKEUP_MAX_INTERVAL_MINUTES = 7 * 24 * 60;
export const SESSION_WAKEUP_UNCAPPED_MIN_INTERVAL_MINUTES = 5;
export const SESSION_WAKEUP_MAX_ONCE_HORIZON_MINUTES = 30 * 24 * 60;
export const SESSION_WAKEUP_MAX_RUNS_LIMIT = 1_000;
export const SESSION_WAKEUP_MAX_CONSECUTIVE_FAILURES = 5;

export const SESSION_WAKEUP_STATUSES = [
  'active',
  'completed',
  'cancelled',
  'failed',
] as const;
export type SessionWakeupStatus = (typeof SESSION_WAKEUP_STATUSES)[number];

export const SESSION_WAKEUP_REPORT_POLICIES = [
  'always',
  'only_when_notable',
] as const;
export type SessionWakeupReportPolicy =
  (typeof SESSION_WAKEUP_REPORT_POLICIES)[number];

const durationMinutesSchema = (maximum: number) =>
  z
    .number()
    .finite()
    .min(SESSION_WAKEUP_MIN_INTERVAL_MINUTES)
    .max(maximum)
    .refine(
      (minutes) => minutes === Math.round(minutes * 60) / 60,
      'Duration must be a whole number of seconds.',
    );

export const sessionWakeupScheduleSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('once'),
      at: z.string(),
      inMinutes: durationMinutesSchema(
        SESSION_WAKEUP_MAX_ONCE_HORIZON_MINUTES,
      ).optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal('interval'),
      everyMinutes: durationMinutesSchema(SESSION_WAKEUP_MAX_INTERVAL_MINUTES),
    })
    .strict(),
  z
    .object({
      mode: z.literal('cron'),
      expression: z.string(),
      timezone: z.string(),
    })
    .strict(),
]);

export type SessionWakeupSchedule = z.infer<typeof sessionWakeupScheduleSchema>;

export function isSessionWakeupRecurring(
  schedule: Pick<SessionWakeupSchedule, 'mode'>,
): boolean {
  return schedule.mode !== 'once';
}

export const SESSION_WAKEUP_SCHEDULE_GRAMMAR = `One of:
- "in <n>s|m|h|d" for a one-shot delay with a positive whole number, e.g. "in 30s", "in 2m", "in 90m", "in 3h" (preferred for reminders and delayed follow-ups; use "in 30s", not "in 0.5m")
- "at <ISO 8601 date-time with UTC offset>" for a one-shot at an absolute time, e.g. "at 2026-09-04T15:00:00-04:00"
- "every <n>s|m|h|d" for a repeating interval with a positive whole number, e.g. "every 10m", "every 6h"; add "x<count>" to stop after that many runs ("every 30s x3") or "until <ISO 8601>" to stop after a time ("every 10m until 2026-09-04T18:00:00Z"); intervals under 5 minutes require one of these bounds
- "cron <five-field expression> [IANA timezone]" for a calendar schedule, e.g. "cron 0 9 * * 1-5 America/New_York" (timezone defaults to the deployment timezone); "x<count>" and "until <ISO 8601>" work here too, and a cron that fires more often than every 5 minutes requires one of them
For ongoing-process monitoring, always include "x<count>" or "until <ISO 8601>" on recurring schedules, regardless of cadence. Unbounded schedules remain available for explicitly requested recurring reminders or reports, not ongoing-process monitors.`;

export const MANAGE_WAKEUPS_ACTIONS = [
  'create',
  'list',
  'get',
  'cancel',
] as const;
export type ManageWakeupsAction = (typeof MANAGE_WAKEUPS_ACTIONS)[number];

export const manageWakeupsFieldSchemas = {
  action: z
    .enum(MANAGE_WAKEUPS_ACTIONS)
    .describe(
      'create schedules a new wakeup; list shows the active wakeups in this conversation; get shows one by id; cancel stops one. Cancel is the only stop action.',
    ),
  wakeupId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Required for get and cancel. Omit otherwise.'),
  name: z
    .string()
    .trim()
    .min(SESSION_WAKEUP_NAME_MIN_LENGTH)
    .max(SESSION_WAKEUP_NAME_MAX_LENGTH)
    .optional()
    .describe(
      '[create] Short label for the wakeup, for example "Check PR #85 for merge".',
    ),
  prompt: z
    .string()
    .trim()
    .min(SESSION_WAKEUP_PROMPT_MIN_LENGTH)
    .max(SESSION_WAKEUP_PROMPT_MAX_LENGTH)
    .optional()
    .describe(
      '[create] What to do when the wakeup fires. This conversation will still be in context, so keep it short and concrete. Say what to check, what counts as done, and what to tell the user.',
    ),
  schedule: z
    .string()
    .trim()
    .min(1)
    .max(SESSION_WAKEUP_SCHEDULE_MAX_LENGTH)
    .optional()
    .describe(`[create] ${SESSION_WAKEUP_SCHEDULE_GRAMMAR}`),
  reportPolicy: z
    .enum(SESSION_WAKEUP_REPORT_POLICIES)
    .optional()
    .describe(
      '[create] "always" replies to the user on every run (default for one-shots). "only_when_notable" stays silent unless there is news or the condition resolved (default for repeating schedules). Omit to use the default.',
    ),
  internal: z
    .boolean()
    .optional()
    .describe(
      '[create] Set true only for automatic housekeeping required by system instructions. Internal wakeups are hidden from the session timer list but still count toward the active limit and remain listable, gettable, and cancellable. Omit or set false for user-requested reminders and monitors.',
    ),
} satisfies z.ZodRawShape;

export const manageWakeupsInputSchema = z.object(manageWakeupsFieldSchemas);

export type ManageWakeupsInput = z.infer<typeof manageWakeupsInputSchema>;

export const MANAGE_WAKEUPS_TOOL_NAME = 'manage_wakeups' as const;

export const MANAGE_WAKEUPS_TOOL_DESCRIPTION = `Schedule this conversation to wake itself up later, once or on a cadence. When a wakeup fires, you receive a scheduled_wakeup platform event in this same conversation with the full history still in context, so the prompt can be brief and refer to things discussed here. Use it for reminders ("remind me in 20 minutes", "ping me at 3pm") and for monitors ("check every 10 minutes whether CI is green", "every weekday at 9am summarize open PRs").

The schedule is one short string with positive whole-number s/m/h/d durations. Reminders and delayed follow-ups use "in 30s" or "in 20m", not fractional units such as "in 0.5m"; use "at <ISO date-time with offset>" only for an explicit absolute time. Ongoing-process monitors must use a one-shot or a recurring schedule with "x<count>" or "until <ISO date-time>", such as "every 10m x12" or "cron 0 9 * * 1-5 x5". Pick an interval that matches how fast the monitored thing actually changes, not how soon you want an answer. Unbounded schedules are for explicitly requested recurring reminders or reports, not ongoing-process monitors; intervals under ${SESSION_WAKEUP_UNCAPPED_MIN_INTERVAL_MINUTES} minutes always need "x<count>" or "until".

- Stop monitoring at the agreed finite bound without automatic renewal, or earlier on resolution, irrelevance, capability loss or user cancellation. A run that finds nothing new stays quiet under "only_when_notable". When a monitored condition resolves, tell the user and cancel the wakeup; a finished wakeup needs no cancel. Reaching the bound without evidence of resolution is not success.
- Results arrive automatically as a new turn in this conversation. Delivery is best effort, not an exact-time guarantee. Never poll, sleep, or wait for a wakeup inside a turn.
- When the user says stop, cancel, remove, delete, or end a wakeup, use cancel. There is no pause.
- Creating a wakeup that matches an active one (same prompt, schedule, and internal value) returns the existing wakeup instead of a duplicate. At most ${MAX_ACTIVE_SESSION_WAKEUPS} wakeups may be active per conversation.
- Only send the fields the action needs; omit the rest. After creating a user-requested wakeup, confirm what will happen and when in one short sentence using the returned nextRunAt. Automatic wakeups required by system instructions follow their stated communication policy.`;

export const MANAGE_WAKEUPS_TOOL = {
  name: MANAGE_WAKEUPS_TOOL_NAME,
  title: 'Manage Wakeups',
  description: MANAGE_WAKEUPS_TOOL_DESCRIPTION,
  inputSchema: manageWakeupsFieldSchemas,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
} as const;

export type SessionWakeupSummary = {
  id: string;
  name: string;
  prompt: string;
  schedule: SessionWakeupSchedule;
  scheduleDescription: string;
  reportPolicy: SessionWakeupReportPolicy;
  internal: boolean;
  status: SessionWakeupStatus;
  runCount: number;
  maxRuns: number | null;
  until: string | null;
  nextRunAt: string | null;
  lastFiredAt: string | null;
  lastError: string | null;
  createdAt: string;
};

export const FAST_AGENT_SCHEDULED_WAKEUP_EVENT_TYPE =
  'scheduled_wakeup' as const;

export const fastAgentScheduledWakeupEventSchema = z.object({
  type: z.literal(FAST_AGENT_SCHEDULED_WAKEUP_EVENT_TYPE),
  eventId: z.string().min(1),
  wakeupId: z.string().min(1),
  name: z.string().min(1),
  prompt: z.string().min(1),
  runNumber: z.number().int().min(1),
  maxRuns: z.number().int().nullable(),
  firedAt: z.string().min(1),
  nextRunAt: z.string().nullable(),
  reportPolicy: z.enum(SESSION_WAKEUP_REPORT_POLICIES),
  createdByUserId: z.string().min(1),
});

export type FastAgentScheduledWakeupEvent = z.infer<
  typeof fastAgentScheduledWakeupEventSchema
>;
