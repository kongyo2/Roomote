import type { UserAuthSuccess } from '@/types';
import { getTasks } from '@/lib/server';

export async function getTasksCommand(
  auth: UserAuthSuccess,
  input: {
    limit?: number;
    cursor?: string | number;
    filters?: Parameters<typeof getTasks>[0]['filters'];
    timePeriod?: Parameters<typeof getTasks>[0]['timePeriod'];
  },
) {
  const allowTaskTypeFilter = false;

  const filters = input.filters ?? [];
  const userFilter = filters.find((f) => f.type === 'userId');
  const hasCategoryFilter = filters.some((f) => f.type === 'category');

  let effectiveFilters: typeof filters;

  if (!userFilter && !hasCategoryFilter) {
    effectiveFilters = [
      ...filters,
      { type: 'userId', value: auth.userId, label: auth.userId },
    ];
  } else if (userFilter?.value === 'all') {
    effectiveFilters = filters.filter((f) => f.type !== 'userId');
  } else {
    effectiveFilters = filters;
  }

  if (!allowTaskTypeFilter) {
    effectiveFilters = effectiveFilters.filter(
      (filter) => filter.type !== 'taskType',
    );
  }

  return getTasks({
    userId: auth.userId,
    isAdmin: auth.isAdmin,
    allowTaskTypeFilter,
    ...input,
    filters: effectiveFilters,
  });
}
