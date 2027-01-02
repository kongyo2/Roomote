import { format, formatDistanceToNowStrict } from 'date-fns';
import { enUS } from 'date-fns/locale';

import { ALL_REPOSITORIES } from '@roomote/types';

export function formatNumber(value: number | undefined): string {
  if (value === undefined || value === null) {
    return '';
  }

  if (value === 0) {
    return '0';
  }

  const absValue = Math.abs(value);

  if (absValue < 1000) {
    return value.toString();
  } else if (absValue < 1000000) {
    return `${(value / 1000).toFixed(1)}K`;
  } else if (absValue < 1000000000) {
    return `${(value / 1000000).toFixed(1)}M`;
  } else if (absValue < 1000000000000) {
    return `${(value / 1000000000).toFixed(1)}B`;
  } else {
    return `${(value / 1000000000000).toFixed(1)}T`;
  }
}

export function formatCurrency(
  value: number | undefined,
  options?: {
    currency?: string;
    locale?: string;
    compact?: boolean;
  },
): string {
  if (value === undefined || value === null) {
    return '';
  }

  const { currency = 'USD', locale = 'en-US', compact = false } = options ?? {};
  const digits = compact && value % 1 === 0 ? 0 : 2;

  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

type FormatDistanceToNowCompactOptions = NonNullable<
  Parameters<typeof formatDistanceToNowStrict>[1]
>;

type EnUsFormatDistance = typeof enUS.formatDistance;
type FormatDistanceToken = Parameters<EnUsFormatDistance>[0];
type FormatDistanceOptions = Parameters<EnUsFormatDistance>[2];

const COMPACT_DISTANCE_UNITS: Partial<Record<FormatDistanceToken, string>> = {
  xSeconds: 's',
  xMinutes: 'min',
  xHours: 'h',
  xDays: 'd',
  xWeeks: 'w',
  xMonths: 'mo',
  xYears: 'y',
};

const compactLocale: typeof enUS = {
  ...enUS,
  formatDistance: (
    token: FormatDistanceToken,
    count: number,
    options?: FormatDistanceOptions,
  ): string => {
    const compactUnit = COMPACT_DISTANCE_UNITS[token];

    if (!compactUnit) {
      return enUS.formatDistance(token, count, options);
    }

    const compactDistance = `${count}${compactUnit}`;

    if (options?.addSuffix) {
      return options.comparison && options.comparison > 0
        ? `in ${compactDistance}`
        : `${compactDistance} ago`;
    }

    return compactDistance;
  },
};

export function formatShortDate(date: Date): string {
  return format(date, 'MMM d');
}

export function formatDistanceToNowCompact(
  date: Date | number,
  options?: FormatDistanceToNowCompactOptions,
): string {
  return formatDistanceToNowStrict(date, {
    ...options,
    locale: compactLocale,
  });
}

export function formatInferenceCost(
  costMicroUsd: number | null | undefined,
): string {
  const normalizedCostMicroUsd = Math.max(0, Number(costMicroUsd ?? 0));

  if (
    !Number.isFinite(normalizedCostMicroUsd) ||
    normalizedCostMicroUsd === 0
  ) {
    return '0.00';
  }

  const costUsd = normalizedCostMicroUsd / 1_000_000;

  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(costUsd);
}

export function formatTimeZone(timeZone: string): string {
  return timeZone.replaceAll('_', ' ');
}

export function formatTokens(tokens: number): string {
  if (tokens < 1000) {
    return tokens.toString();
  }

  const formatCompact = (value: number, suffix: string) =>
    `${value.toFixed(2).replace(/\.0+$|(?<=\.[0-9])0$/, '')}${suffix}`;

  if (tokens < 1000000) {
    return formatCompact(tokens / 1000, 'K');
  }

  if (tokens < 1000000000) {
    return formatCompact(tokens / 1000000, 'M');
  }

  return formatCompact(tokens / 1000000000, 'B');
}

export function formatRepositoryName(name: string): string {
  return name.replaceAll(ALL_REPOSITORIES, 'All Repositories');
}
