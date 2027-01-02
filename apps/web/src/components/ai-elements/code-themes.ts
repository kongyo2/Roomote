import type { BundledTheme, ThemedToken } from 'shiki';

/** Shiki themes of every code surface. */
export const CODE_THEMES = {
  light: 'github-light-high-contrast',
  dark: 'github-dark-high-contrast',
} as const satisfies Record<'light' | 'dark', BundledTheme>;

const LIGHT_COMMENT_COLOR = '#66707b';
// The theme's own colour for brackets. Comments keep less contrast than code,
// but stay above 4.5:1 on tinted diff rows and in message bubbles.
const READABLE_LIGHT_COMMENT_COLOR = '#4b535d';

/** Darkens light-theme comments in place, so cached results keep identity. */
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
