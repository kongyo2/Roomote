import type { UserAuthSuccess } from '@/types';
import { requireTaskAccess } from '@/lib/server/custom-automation-task-access';

import { getTaskSuggestableMessages } from '@/lib/server/task-messages';
import {
  type ComposerSuggestionResult,
  suggestNextComposerMessage,
} from '@/lib/server/composer-suggestion';

export async function getComposerSuggestionCommand(
  auth: UserAuthSuccess,
  input: { taskId: string },
): Promise<ComposerSuggestionResult> {
  try {
    await requireTaskAccess(auth, input.taskId);
    const messages = await getTaskSuggestableMessages(input.taskId);

    return await suggestNextComposerMessage({
      messages,
      cacheScope: `task:${input.taskId}`,
      userId: auth.userId ?? null,
      taskId: input.taskId,
    });
  } catch (error) {
    console.error('Error loading task history for composer suggestion:', error);
    return { suggestion: null, messageCount: 0 };
  }
}
