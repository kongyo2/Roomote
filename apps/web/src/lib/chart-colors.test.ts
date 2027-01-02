import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { getChartCategoryColor } from './chart-colors';

type Oklab = [number, number, number];

const globalsCss = readFileSync(
  resolve(__dirname, '../app/globals.css'),
  'utf8',
);

function hexToOklab(hex: string): Oklab {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  }) as Oklab;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Resolves a series color with the tokens of one theme, as a browser would. */
function resolveSeriesColor(index: number, themeCss: string): Oklab {
  const token = (name: string) => {
    const hex = themeCss.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1];
    if (!hex) throw new Error(`No hex value for --${name}`);
    return hexToOklab(hex);
  };
  const value = getChartCategoryColor(index);
  const base = token(value.match(/--color-(chart-\d)/)![1]!);
  const share = Number(value.match(/--color-foreground\) (\d+)%/)?.[1] ?? 0);
  const text = token('foreground');

  return base.map(
    (part, axis) => part + ((text[axis]! - part) * share) / 100,
  ) as Oklab;
}

describe('getChartCategoryColor', () => {
  it('never repeats a color', () => {
    const colors = Array.from({ length: 30 }, (_, index) =>
      getChartCategoryColor(index),
    );

    expect(new Set(colors).size).toBe(colors.length);
  });

  it('leaves out the red used for failure', () => {
    const colors = Array.from({ length: 30 }, (_, index) =>
      getChartCategoryColor(index),
    );

    expect(colors.filter((color) => color.includes('chart-6'))).toEqual([]);
  });

  it.each([
    ['light', '\n.light {'],
    ['dark', '\n.dark {'],
  ])('keeps twelve series apart to the eye in %s', (_theme, selector) => {
    const start = globalsCss.indexOf(selector);
    const themeCss = globalsCss.slice(start, globalsCss.indexOf('\n}', start));
    const colors = Array.from({ length: 12 }, (_, index) =>
      resolveSeriesColor(index, themeCss),
    );
    // The palette itself has pairs at 0.049; repeats must not come closer.
    const tooClose = colors.flatMap((color, a) =>
      colors.slice(a + 1).flatMap((other, offset) => {
        const distance = Math.hypot(
          ...color.map((part, axis) => part - other[axis]!),
        );
        return distance < 0.048
          ? [`${a + 1} and ${a + offset + 2}: ${distance.toFixed(3)}`]
          : [];
      }),
    );

    expect(tooClose).toEqual([]);
  });
});
