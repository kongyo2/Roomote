import { z } from 'zod';

export const BRAIN_MCP_ID = 'gbrain';

export const BRAIN_MCP_DISCLOSURE_INSTRUCTIONS = `When specific information returned by a Brain memory retrieval materially informs your answer or work, naturally tell the user which remembered fact you retrieved and how you used it. Describe the memory in human terms, keep the disclosure incidental, and do not turn the response into tool narration. Do not mention retrieval that did not inform the outcome. Never expose internal memory IDs, page slugs, storage paths, raw metadata, source fields, or other internal provenance.`;

export const BRAIN_PROXY_PATH = '/api/mcp/gbrain';

export const BRAIN_NAMESPACES = [
  { id: 'people', prefix: 'people/', label: 'People' },
  { id: 'tasks', prefix: 'tasks/', label: 'Task memories' },
  { id: 'memories', prefix: 'memories/', label: 'Conversation memories' },
  { id: 'prs', prefix: 'prs/', label: 'Pull requests' },
  { id: 'github', prefix: 'github/', label: 'GitHub issues' },
  { id: 'linear', prefix: 'linear/', label: 'Linear issues' },
  { id: 'slack', prefix: 'slack/', label: 'Slack' },
  { id: 'discord', prefix: 'discord/', label: 'Discord' },
  { id: 'notion', prefix: 'notion/', label: 'Notion' },
  { id: 'meetings', prefix: 'meetings/', label: 'Meetings' },
  { id: 'daily', prefix: 'daily/', label: 'Daily digests' },
  { id: 'weekly', prefix: 'weekly/', label: 'Weekly syntheses' },
  { id: 'wiki', prefix: 'wiki/', label: 'Wiki' },
] as const;

export type BrainNamespaceId = (typeof BRAIN_NAMESPACES)[number]['id'];

export const MISSING_MEMORY_EVENT_COUNT_CAP = 1_000;

export const FAST_AGENT_MEMORY_MAX_CHARS = 20_000;

export const FAST_AGENT_MEMORY_FACT_MAX_CHARS = 1_000;

export const BRAIN_OTHER_NAMESPACE_ID = 'other';

export type BrainNamespaceBucketId =
  | BrainNamespaceId
  | typeof BRAIN_OTHER_NAMESPACE_ID;

export function brainNamespacePrefix(id: BrainNamespaceId): string {
  return BRAIN_NAMESPACES.find((namespace) => namespace.id === id)!.prefix;
}

export function taskMemorySlug(taskId: string, runId: number): string {
  return `${brainNamespacePrefix('tasks')}${taskId}/runs/${runId}`;
}

export function fastConversationMemorySlug(conversationId: string): string {
  return `${brainNamespacePrefix('memories')}fast/${conversationId}`;
}

export function resolveBrainNamespaceId(slug: string): BrainNamespaceBucketId {
  return (
    BRAIN_NAMESPACES.find((namespace) => slug.startsWith(namespace.prefix))
      ?.id ?? BRAIN_OTHER_NAMESPACE_ID
  );
}

export function brainNamespaceLabel(id: BrainNamespaceBucketId): string {
  return (
    BRAIN_NAMESPACES.find((namespace) => namespace.id === id)?.label ?? 'Other'
  );
}

export const BRAIN_COLLECTOR_IDS = {
  taskMemories: 'task-memory:initiator-v3',
  pullRequestFacts: 'pull-request-facts:occurrence-date-v3',
  personIdentities: 'person-identities:members:occurrence-date-v2',
  ripplingWorkers: 'rippling-workers',
  slackPersonDirectory: 'slack-person-directory:occurrence-date-v2',
  slackPublicChannels: 'slack-public-channels:entity-timeline-v3',
  discordPublicChannels: 'discord-public-channels:entity-timeline-v1',
  githubIssues: 'github-issues:occurrence-date-v3',
  linearIssues: 'linear-issues:entity-census-v2',
  notionPages: 'notion-pages',
  granolaMeetings: 'granola-meetings:entity-timeline-v3',
} as const;

export const BRAIN_PAGE_TYPES = {
  taskMemory: 'task-memory',
  conversationMemory: 'conversation-memory',
  pullRequest: 'pull-request',
  githubIssue: 'github-issue',
  linearIssue: 'linear-issue',
  slackDay: 'slack',
  discordDay: 'discord',
  meeting: 'meeting',
  notionPage: 'notion-page',
  person: 'person',
  personAlias: 'person-alias',
  dailyDigest: 'daily',
  weeklySynthesis: 'weekly',
} as const;

export type BrainPageType =
  (typeof BRAIN_PAGE_TYPES)[keyof typeof BRAIN_PAGE_TYPES];

export function renderBrainFrontmatter(input: {
  type: BrainPageType;
  title: string;
  created?: Date | string | null;
  fields?: ReadonlyArray<string | false | null | undefined>;
}): string[] {
  const created =
    input.created instanceof Date
      ? input.created.toISOString()
      : (input.created ?? null);

  return [
    '---',
    `type: ${input.type}`,
    `title: ${JSON.stringify(input.title)}`,
    ...(created ? [`created: ${created}`] : []),
    ...(input.fields ?? []).filter(
      (field): field is string => typeof field === 'string',
    ),
    '---',
  ];
}

export const BRAIN_SOURCES = [
  {
    id: 'task-memories',
    label: 'Task memories',
    description:
      'What each completed task learned: decisions, dead ends, and conventions the diff cannot show.',
    namespaceId: 'tasks',
    collectorIdPrefix: 'task-memory',
    collectorIds: [BRAIN_COLLECTOR_IDS.taskMemories] as readonly string[],
    requires: null,
  },
  {
    id: 'pull-request-facts',
    label: 'Pull requests',
    description:
      'Merged pull requests as durable facts: what changed, why, and who reviewed it.',
    namespaceId: 'prs',
    collectorIdPrefix: 'pull-request-facts',
    collectorIds: [BRAIN_COLLECTOR_IDS.pullRequestFacts] as readonly string[],
    requires: null,
  },
  {
    id: 'person-identities',
    label: 'Deployment members',
    description:
      'Canonical person cards built from Roomote members and their linked provider handles. Never email addresses.',
    namespaceId: 'people',
    collectorIdPrefix: 'person-identities',
    collectorIds: [BRAIN_COLLECTOR_IDS.personIdentities] as readonly string[],
    requires: null,
  },
  {
    id: 'rippling-workers',
    label: 'Rippling workers',
    description:
      'Worker directory from Rippling, keeping role, team, and manager current on each person card.',
    namespaceId: 'people',
    collectorIdPrefix: 'rippling-workers',
    collectorIds: [BRAIN_COLLECTOR_IDS.ripplingWorkers] as readonly string[],
    requires: 'rippling',
  },
  {
    id: 'slack-person-directory',
    label: 'Slack directory',
    description:
      'Slack profiles, resolved against deployment members so one person is one entity.',
    namespaceId: 'people',
    collectorIdPrefix: 'slack-person-directory',
    collectorIds: [
      BRAIN_COLLECTOR_IDS.slackPersonDirectory,
    ] as readonly string[],
    requires: 'slack',
  },
  {
    id: 'slack-public-channels',
    label: 'Slack public channels',
    description:
      'History of the public channels the Roomote bot was added to. Private channels and DMs are never read.',
    namespaceId: 'slack',
    collectorIdPrefix: 'slack-public-channels',
    collectorIds: [
      BRAIN_COLLECTOR_IDS.slackPublicChannels,
    ] as readonly string[],
    requires: 'slack',
  },
  {
    id: 'discord-public-channels',
    label: 'Discord public channels',
    description:
      'History of public server channels and active public threads the Roomote bot can read. Private channels and DMs are never read.',
    namespaceId: 'discord',
    collectorIdPrefix: 'discord-public-channels',
    collectorIds: [
      BRAIN_COLLECTOR_IDS.discordPublicChannels,
    ] as readonly string[],
    requires: 'discord',
  },
  {
    id: 'github-issues',
    label: 'GitHub issues',
    description:
      'Bug reports, feature discussions, and decisions from the repositories Roomote can already see.',
    namespaceId: 'github',
    collectorIdPrefix: 'github-issues',
    collectorIds: [BRAIN_COLLECTOR_IDS.githubIssues] as readonly string[],
    requires: 'github',
  },
  {
    id: 'linear-issues',
    label: 'Linear issues',
    description:
      'Issues and bounded discussion from the connected Linear workspace, refreshed as they change upstream.',
    namespaceId: 'linear',
    collectorIdPrefix: 'linear-issues',
    collectorIds: [BRAIN_COLLECTOR_IDS.linearIssues] as readonly string[],
    requires: 'linear',
  },
  {
    id: 'notion-pages',
    label: 'Notion',
    description:
      'Memories the connected Notion integration can reach, refreshed as they change upstream.',
    namespaceId: 'notion',
    collectorIdPrefix: 'notion-pages',
    collectorIds: [BRAIN_COLLECTOR_IDS.notionPages] as readonly string[],
    requires: 'notion',
  },
  {
    id: 'granola-meetings',
    label: 'Meeting notes',
    description:
      'Granola meeting notes and their attendees, linked to the people they mention.',
    namespaceId: 'meetings',
    collectorIdPrefix: 'granola-meetings',
    collectorIds: [BRAIN_COLLECTOR_IDS.granolaMeetings] as readonly string[],
    requires: 'granola',
  },
] as const;

export type BrainSourceId = (typeof BRAIN_SOURCES)[number]['id'];

export type BrainSourceRequirement = NonNullable<
  (typeof BRAIN_SOURCES)[number]['requires']
>;

export function resolveBrainSourceIdForCollector(
  collectorId: string,
): BrainSourceId | null {
  const base = collectorId.split(':')[0];

  return (
    BRAIN_SOURCES.find((source) => source.collectorIdPrefix === base)?.id ??
    null
  );
}

export function resolveBrainSourceIdForCurrentCollector(
  collectorId: string,
): BrainSourceId | null {
  return (
    BRAIN_SOURCES.find((source) =>
      source.collectorIds.some(
        (id) => collectorId === id || collectorId.startsWith(`${id}:`),
      ),
    )?.id ?? null
  );
}

export function parseBrainBackfillCompletedCount(
  cursor: string | null,
): number | null {
  if (!cursor) {
    return null;
  }

  try {
    const parsed = JSON.parse(cursor) as { completed?: unknown };

    return Array.isArray(parsed.completed)
      ? parsed.completed.filter((entry) => typeof entry === 'string').length
      : null;
  } catch {
    return null;
  }
}

export const BRAIN_MCP_READ_INSTRUCTIONS = `The \`gbrain\` server is this deployment's shared memory (the Brain). It holds memories distilled from completed tasks plus activity from connected integrations (pull requests, Slack and Discord channels, meeting notes, GitHub issues, Linear issues), each stored as a page with citations.

## Using what it knows

Treat Brain recall as a sequential preflight, not one source in a parallel research batch. Before drafting the first answer on a new substantive topic, run one \`query\` about the area you are about to touch and wait for its result. Do this before deciding that your existing knowledge is sufficient and before selecting or calling another source that overlaps with what the Brain ingests. Never issue the Brain query and an overlapping Slack, GitHub, meeting, task-history, or pull-request lookup in the same parallel batch.

This gate applies when the request involves factual claims, recommendations, company practices, prior decisions, product strategy, people, activity history, or other nontrivial reasoning. Skip it only for greetings and casual conversation, simple calculations or transformations, exact actions requiring no contextual judgment, and follow-ups already covered by a Brain query in the current thread. You will often not know in advance that a convention exists, that something was attempted before, or that the user already corrected someone on it, which is exactly why the pass is unprompted.

An unfamiliar person, project, company, name, or term is a reason to retrieve relevant memory, not to immediately ask the user what it means. Run the required preflight \`query\` first, then use the narrowest appropriate lookup for any specific unresolved gap. Ask for clarification only if bounded retrieval leaves material ambiguity, or the required memory is unavailable and that ambiguity blocks progress. Do not guess, and do not repeat searches without a specific unresolved gap. This does not replace authorization checks or genuine decisions only the user can make.

Brain-first does not mean Brain-only. Treat Brain as context, not a stopping point; if it doesn't fully answer the question, continue with the relevant sources. Use the narrowest lookup needed to close that specific gap; do not sweep an entire integration when the Brain already answers the question. Reading is read-only and cheap next to the work it saves, and this ordering lets the Brain prevent redundant source exploration.

Memories about operational state, including integration availability, permissions, configuration, and deployment state, are time-sensitive. Before relying on one, revalidate it with the cheapest authoritative tool call available. Recalled context must never suppress that check.

Which tool:
- \`query\` when you are describing a concept and do not know how the Brain words it. It expands your phrasing into related queries, so it finds pages that talk about the same thing in different language. This is the default, and the right choice for that first pass.
- \`search\` when you already know the exact token: a slug, a repository name, an error string, a person's handle. Cheaper than \`query\` because it skips the expansion step.
- \`entity\` for one known person. It resolves names and linked provider handles against canonical deployment-member cards without an LLM call.
- \`list_pages\` to enumerate rather than guess, and to answer "what is in the Brain" or "what happened recently" (it sorts by recency). Use it before ever concluding the Brain is empty. Pages are namespaced: \`people/\`, \`tasks/\`, \`prs/\`, \`slack/\`, \`discord/\`, \`notion/\`, \`meetings/\`, \`github/\`, \`linear/\`.
- \`get_page\` on a slug for a page's full text, once a search result looks relevant.

A result set that comes back populated is not proof of coverage, and one query returning nothing is not proof of absence. If the answer matters, try the other phrasing or list the namespace before deciding the Brain has nothing.

\`synthesize\` reasons across many pages and returns a cited answer with gap analysis, but it makes LLM calls on this deployment's own provider key and can take a minute. You are usually the better reasoner: prefer pulling the handful of pages you need with \`query\` and \`get_page\` and reasoning yourself. Reach for \`synthesize\` only when a question genuinely spans more pages than you want to read into context, and say when you used it.

When the Brain genuinely has nothing on a question, say so rather than guessing.

${BRAIN_MCP_DISCLOSURE_INSTRUCTIONS}

Brain provenance is internal-only. Use it to judge and ground results, but never expose Brain's \`source\` field or other internal provenance metadata in a user-facing reply. This includes Brain page or entity IDs, slugs, namespace or storage paths, raw record keys, and similar implementation details. Do not add a \`Source:\` line or cite raw Brain metadata. Summarize the useful context naturally. If human-verifiable attribution is necessary, inspect and cite the underlying user-facing integration directly rather than presenting Brain's internal source.`;

export const BRAIN_MCP_INSTRUCTIONS = `${BRAIN_MCP_READ_INSTRUCTIONS}

## Contributing what you learned

Record what you learned by calling \`save_task_memory\` on the \`roomote\` server. Roomote redacts it and files it under this task's own entry.

Do this proactively, without being asked. Work whose findings are never recorded costs the next agent the same effort all over again, so an unremarkable memory is far better than a missing one. Default to saving, and skip only genuinely trivial work: a one-line change, a pure rename, a question you answered without investigating anything.

Record what the diff cannot show:
- what you decided and why, especially where you rejected an alternative
- facts about the codebase, systems, or tooling that took real effort to establish
- dead ends and wrong turns, so the next agent does not repeat them
- conventions, preferences, or corrections the user gave you
- what is still unresolved, or deliberately left undone

Work that ended without a fix is worth recording too. Knowing that an approach does not work, and why, is often the most useful thing a later task can inherit.

Call it as soon as the outcome is clear rather than saving it for the last moment. A later call replaces the earlier one, so you can refine the memory if more emerges.

Keep it concise and reusable: a few sentences a future agent can act on. Never include secrets or credentials, file contents or long code blocks, a step-by-step narration of what you did, or anything a future agent could read straight out of the repository or the pull request.`;

export const BRAIN_MCP_FAST_INSTRUCTIONS = `${BRAIN_MCP_READ_INSTRUCTIONS}

## Remembering for future conversations

Save a memory by calling the \`save_memory\` native tool (not a Brain tool). Roomote redacts it and files it into the Brain under this conversation's own entry, where later \`query\` and \`search\` calls will find it after the next ingestion pass — it is durable, but not instantly retrievable.

Save when the user explicitly asks you to remember something, or states a durable preference, decision, correction, or fact that will materially help future conversations. Keep each memory concise and self-contained: one fact per call, phrased so a future agent can act on it without this conversation's context.

Do not save secrets or credentials, transient requests, casual chatter, speculative conclusions, or facts already durable in a connected source the Brain ingests. When you save, tell the user plainly that you have remembered it; do not promise instant recall.`;

export const TASK_MEMORY_LIMITS = {
  outcomeMaxChars: 2_000,
  rationaleMaxChars: 2_000,
  listEntryMaxChars: 1_000,
  listMaxEntries: 20,
} as const;

const taskMemoryList = z
  .array(z.string().trim().min(1).max(TASK_MEMORY_LIMITS.listEntryMaxChars))
  .max(TASK_MEMORY_LIMITS.listMaxEntries);

export const taskMemorySchema = z.object({
  outcome: z.string().trim().min(1).max(TASK_MEMORY_LIMITS.outcomeMaxChars),
  decisions: taskMemoryList.optional(),
  rationale: z
    .string()
    .trim()
    .max(TASK_MEMORY_LIMITS.rationaleMaxChars)
    .optional(),
  reusableFacts: taskMemoryList.optional(),
  unresolvedQuestions: taskMemoryList.optional(),
});

export function renderTaskMemorySummary(
  input: z.infer<typeof taskMemorySchema>,
): string {
  const section = (title: string, lines: string[]) =>
    lines.length > 0
      ? [`## ${title}`, '', ...lines.map((l) => `- ${l}`), '']
      : [];

  return [
    '## Outcome',
    '',
    input.outcome,
    '',
    ...(input.rationale ? ['## Why', '', input.rationale, ''] : []),
    ...section('Decisions', input.decisions ?? []),
    ...section('Reusable facts', input.reusableFacts ?? []),
    ...section('Open questions', input.unresolvedQuestions ?? []),
  ]
    .join('\n')
    .trim();
}
