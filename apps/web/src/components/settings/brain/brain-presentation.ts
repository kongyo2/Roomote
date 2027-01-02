import { BRAIN_NAMESPACES } from '@roomote/types';

import type {
  BrainNamespaceSummary,
  BrainSourceStatus,
  BrainStatus,
} from '@/trpc/commands/brain';
import { getChartCategoryColor } from '@/lib/chart-colors';

const OTHER_NAMESPACE_COLOR = 'var(--color-muted-foreground)';

export function brainNamespaceColor(id: string): string {
  const index = BRAIN_NAMESPACES.findIndex((namespace) => namespace.id === id);

  return index === -1 ? OTHER_NAMESPACE_COLOR : getChartCategoryColor(index);
}

type BrainNamespaceSegment = BrainNamespaceSummary & {
  color: string;
  percent: number;
};

export function buildNamespaceSegments(
  namespaces: BrainNamespaceSummary[],
): BrainNamespaceSegment[] {
  const total = namespaces.reduce((sum, namespace) => sum + namespace.pages, 0);

  if (total === 0) {
    return [];
  }

  return namespaces.map((namespace) => ({
    ...namespace,
    color: brainNamespaceColor(namespace.id),
    percent: (namespace.pages / total) * 100,
  }));
}

type BrainStatusPresentation = {
  label: string;
  dotClassName: string;
  tone: 'ok' | 'warning' | 'neutral';
};

export function describeBrainStatus(
  status: BrainStatus,
): BrainStatusPresentation {
  switch (status) {
    case 'connected':
      return {
        label: 'Connected',
        dotClassName: 'bg-success',
        tone: 'ok',
      };
    case 'unreachable':
      return {
        label: 'Unreachable',
        dotClassName: 'bg-destructive',
        tone: 'warning',
      };
    case 'incomplete':
      return {
        label: 'Needs attention',
        dotClassName: 'bg-warning',
        tone: 'warning',
      };
    case 'not_configured':
    default:
      return {
        label: 'Not configured',
        dotClassName: 'bg-muted-foreground',
        tone: 'neutral',
      };
  }
}

type BrainSourceStatusPresentation = {
  label: string;
  dotClassName: string;
};

export function describeSourceStatus(
  status: BrainSourceStatus,
): BrainSourceStatusPresentation {
  switch (status) {
    case 'ingesting':
      return { label: 'Connected', dotClassName: 'bg-success' };
    case 'backfilling':
      return {
        label: 'Backfilling',
        dotClassName: 'bg-info',
      };
    case 'idle':
      return {
        label: 'Waiting',
        dotClassName: 'bg-muted-foreground',
      };
    case 'not_connected':
    default:
      return {
        label: 'Not connected',
        dotClassName: 'bg-muted-foreground',
      };
  }
}

export const BRAIN_INFERENCE_PROVIDER_LABELS: Record<
  'openrouter' | 'openai' | 'helper',
  string
> = {
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  helper: 'Helper model',
};
