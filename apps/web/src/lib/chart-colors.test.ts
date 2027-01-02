import { getChartCategoryColor } from './chart-colors';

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
});
