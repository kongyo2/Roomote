const CATEGORY_COLORS = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
  'var(--color-chart-5)',
  'var(--color-chart-7)',
];

export function getChartCategoryColor(index: number): string {
  const position = index % CATEGORY_COLORS.length;
  const color = CATEGORY_COLORS[position]!;
  const round = Math.floor(index / CATEGORY_COLORS.length);

  if (round === 0) {
    return color;
  }

  const slowness = position < CATEGORY_COLORS.length / 2 ? 1.2 : 4;
  const textShare = Math.round((100 * round) / (round + slowness));

  return `color-mix(in oklab, ${color}, var(--color-foreground) ${textShare}%)`;
}
