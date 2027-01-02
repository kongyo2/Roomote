import type { UserAuthSuccess } from '@/types';

import {
  findAccessibleFastSession,
  getFastSessionSuggestableMessages,
  getFastSessionTasks,
} from '@/lib/server/fast-sessions';
import {
  type ComposerSuggestionResult,
  suggestNextComposerMessage,
} from '@/lib/server/composer-suggestion';
import { computeTaskStateRevision } from '@/lib/composer-suggestion-task-state';

const MAX_CONTEXT_TASKS = 20;

async function buildSessionTaskContext(
  auth: UserAuthSuccess,
  sessionId: string,
): Promise<{ context: string | null; revision: string | null }> {
  try {
    const tasks = await getFastSessionTasks(auth, sessionId);

    if (!tasks || tasks.length === 0) {
      return { context: null, revision: null };
    }

    const contextTasks = tasks.slice(0, MAX_CONTEXT_TASKS);
    const lines = contextTasks.map((task) => {
      const title = task.title?.trim() || 'Untitled task';
      const state = [task.latestRun.status, task.latestRun.taskPhase]
        .filter(Boolean)
        .join(', ');
      const artifacts =
        task.artifacts.length > 0
          ? `, ${task.artifacts.length} artifact${task.artifacts.length === 1 ? '' : 's'}`
          : '';
      return `- ${title} (${state}${artifacts})`;
    });

    return {
      context: [
        'Tasks the agent has delegated in this session, with their current status:',
        ...lines,
      ].join('\n'),
      revision: computeTaskStateRevision(contextTasks),
    };
  } catch (error) {
    console.error(
      'Error loading session tasks for composer suggestion:',
      error,
    );
    return { context: null, revision: null };
  }
}

export async function getFastSessionComposerSuggestionCommand(
  auth: UserAuthSuccess,
  input: { sessionId: string },
): Promise<ComposerSuggestionResult> {
  try {
    const session = await findAccessibleFastSession(auth, input.sessionId);

    if (!session) {
      return { suggestion: null, messageCount: 0 };
    }

    const [messages, taskContext] = await Promise.all([
      getFastSessionSuggestableMessages(session.id),
      buildSessionTaskContext(auth, session.id),
    ]);

    return await suggestNextComposerMessage({
      messages,
      cacheScope: `session:${session.id}`,
      userId: auth.userId ?? null,
      fastConversationId: session.id,
      context: taskContext.context,
      contextRevision: taskContext.revision,
    });
  } catch (error) {
    console.error(
      'Error loading session history for composer suggestion:',
      error,
    );
    return { suggestion: null, messageCount: 0 };
  }
}
