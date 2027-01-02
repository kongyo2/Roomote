import type { BundledTheme, ThemedToken } from 'shiki';

export const CODE_THEMES = {
  light: 'github-light-high-contrast',
  dark: 'github-dark-high-contrast',
} as const satisfies Record<'light' | 'dark', BundledTheme>;

const LIGHT_COMMENT_COLOR = '#66707b';
const READABLE_LIGHT_COMMENT_COLOR = '#4b535d';

export function makeCommentsReadable<
  T extends { tokens: Pick<ThemedToken, 'htmlStyle'>[][] },
>(result: T): T {
  for (const line of result.tokens) {
    for (const { htmlStyle } of line) {
      if (htmlStyle?.color?.toLowerCase() === LIGHT_COMMENT_COLOR) {
        htmlStyle.color = READABLE_LIGHT_COMMENT_COLOR;
      }
    }
  }

  return result;
}
