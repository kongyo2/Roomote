import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

/**
 * Keeps the visual refresh in place across syncs with upstream: it fails when
 * patterns of the old lime accent return, when an icon bypasses the icon set,
 * or when a theme colour changes without its contrast being checked again.
 */

const SRC_ROOT = resolve(__dirname, '../..');

const sourceFiles = readdirSync(SRC_ROOT, {
  recursive: true,
  withFileTypes: true,
})
  .filter(
    (entry) =>
      entry.isFile() &&
      /\.(?:[jt]sx?|css)$/.test(entry.name) &&
      !/\.(?:test|stories)\./.test(entry.name),
  )
  .map((entry) => resolve(entry.parentPath, entry.name))
  .filter((path) => !path.includes(`${sep}__tests__${sep}`))
  .map((path) => ({
    path: relative(SRC_ROOT, path).split(sep).join('/'),
    source: readFileSync(path, 'utf8'),
  }))
  .sort((a, b) => a.path.localeCompare(b.path));

const globalsCss = readFileSync(resolve(SRC_ROOT, 'app/globals.css'), 'utf8');

function lineOf(source: string, index: number) {
  return source.slice(0, index).split('\n').length;
}

/** Runs a pattern over every source file and lists the accepted matches. */
function findViolations(
  pattern: RegExp,
  isViolation: (match: RegExpMatchArray) => boolean = () => true,
) {
  return sourceFiles.flatMap(({ path, source }) =>
    [...source.matchAll(pattern)]
      .filter(isViolation)
      .map((match) => `${path}:${lineOf(source, match.index)}`),
  );
}

/** One string literal. Plain strings do not span lines; templates may. */
const STRING_LITERAL = /'(?:[^'\\\n]|\\.)*'|"[^"\n]*"|`(?:[^`\\]|\\.)*`/g;

/** A utility class with any variants, `!` and opacity, but no longer name. */
function hasUtility(classes: string, names: string) {
  return new RegExp(
    `(?<![\\w-])(?:${names})(?:/[\\w.[\\]%-]+)?(?![\\w-])`,
  ).test(classes);
}

function setsFixedTextOnThemeFill(classes: string) {
  return (
    hasUtility(classes, 'text-black|text-white') &&
    hasUtility(classes, 'bg-accent-foreground|bg-primary|bg-warning')
  );
}

const ICON_SET_FILES = new Set([
  'components/system/primitives/icons.ts',
  'components/system/primitives/kit-icons.generated.ts',
]);

const LUCIDE_IMPORT =
  /\b(?:import|export)\s+(?!type\s)([^;]*?)\s*from\s*['"]lucide-react['"]/g;

function importsValue(clause: string) {
  const named = clause.trim().match(/^\{([\s\S]*)\}$/);

  if (!named) {
    return true;
  }

  return named[1]!
    .split(',')
    .map((specifier) => specifier.trim())
    .some((specifier) => specifier !== '' && !/^type\s/.test(specifier));
}

/**
 * The colours whose contrast was checked, as [light, dark]. Check every pair a
 * colour takes part in again (4.5:1 for text, 3:1 for control edges, focus and
 * chart series) before changing a value here.
 */
const CHECKED_COLORS: Record<string, [light: string, dark: string]> = {
  background: ['#f8f3ea', '#201e1b'],
  foreground: ['#2a2724', '#f6eee1'],
  card: ['#fffdf9', '#2b2825'],
  'card-foreground': ['#2a2724', '#f6eee1'],
  popover: ['#fffdf9', '#35312c'],
  'popover-foreground': ['#2a2724', '#f6eee1'],
  primary: ['#964a35', '#e39c86'],
  'primary-foreground': ['#fffaf3', '#2a1610'],
  secondary: ['#eee4d4', '#3b3631'],
  'secondary-foreground': ['#3d5580', '#a9bddf'],
  muted: ['#f1e9dc', '#34302b'],
  'muted-foreground': ['#625a50', '#bbb0a1'],
  accent: ['#ebe1d0', '#413b34'],
  'accent-foreground': ['#2a2724', '#f6eee1'],
  'accent-bright-foreground': ['#f2e5cf', '#7b3a28'],
  warning: ['#7a530e', '#dfb765'],
  'warning-foreground': ['#fffaf3', '#2b2008'],
  destructive: ['#a92b3f', '#f7929f'],
  'destructive-foreground': ['#fffaf3', '#2b0f14'],
  border: ['#e2d8c6', '#474039'],
  input: ['#867a68', '#93887a'],
  ring: ['#3c5a92', '#b4c6ea'],
  'chart-1': ['#3f609a', '#6785cd'],
  'chart-2': ['#1d9b84', '#53b291'],
  'chart-3': ['#7e487d', '#9e67a2'],
  'chart-4': ['#748f3d', '#859d4a'],
  'chart-5': ['#807bc0', '#8b84d0'],
  'chart-6': ['#972d3d', '#e87682'],
  'chart-7': ['#9b742b', '#967423'],
  sidebar: ['#eadfcd', '#161513'],
  'sidebar-foreground': ['#2a2724', '#f6eee1'],
  'sidebar-primary': ['#fffdf9', '#2b2825'],
  'sidebar-primary-foreground': ['#964a35', '#e39c86'],
  'sidebar-accent': ['#e1d5c0', '#24221f'],
  'sidebar-accent-foreground': ['#2a2724', '#f6eee1'],
  'sidebar-border': ['#d3c5ae', '#3a352f'],
  'sidebar-ring': ['#3c5a92', '#b4c6ea'],
  'primary-hover': ['#7b3a28', '#eeb5a3'],
  selected: ['#f5e1d6', '#46302a'],
  success: ['#3a643c', '#9dc08f'],
  'success-foreground': ['#fffaf3', '#16210f'],
  'success-soft': ['#e0ebda', '#2f3c2c'],
  'warning-soft': ['#f6e8c6', '#43381f'],
  'destructive-soft': ['#f8e0df', '#4a2a2e'],
  info: ['#3d5580', '#a9bddf'],
  'info-foreground': ['#fffaf3', '#131b2b'],
  'info-soft': ['#e1e8f3', '#2f3a4f'],
  setup: ['#f2e5cf', '#2d261c'],
  'secondary-hover': ['#dfd1ba', '#4c453d'],
  overlay: ['#2a272480', '#0c0b0aa6'],
  'shadow-color': ['#47341f', '#000000'],
  'shiki-dark-bg': ['#282623', '#282623'],
};

/** The declarations of one theme block, without the nested `@supports`. */
function readTheme(pattern: RegExp) {
  const block = globalsCss.match(pattern)?.[1];

  if (block === undefined) {
    throw new Error(`No block matches ${pattern} in globals.css`);
  }

  return block;
}

const lightTheme = readTheme(/^:root,\n\.light \{\n([\s\S]*?)^\}/m);
const darkTheme = readTheme(/^\.dark \{\n([\s\S]*?)^\}/m);

function readHexTokens(block: string) {
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[\da-f]+);/gi)].map(
      ([, name, value]) => [name, value!.toLowerCase()],
    ),
  );
}

describe('design guard', () => {
  it('does not put fixed black or white text on a theme fill', () => {
    expect(
      findViolations(STRING_LITERAL, ([literal]) =>
        setsFixedTextOnThemeFill(literal),
      ),
    ).toEqual([]);
  });

  it('takes every icon from the icon set', () => {
    expect(
      findViolations(LUCIDE_IMPORT, ([, clause]) =>
        importsValue(clause!),
      ).filter((violation) => !ICON_SET_FILES.has(violation.split(':')[0]!)),
    ).toEqual([]);
  });

  it('has no literal of the old lime', () => {
    expect(findViolations(/d6ee26|d8fb2b|d9f52b/gi)).toEqual([]);
  });

  it('keeps the old corners and white glow out of the dark theme', () => {
    expect(darkTheme).not.toContain('0.3rem');
    expect(darkTheme).not.toMatch(/hsl\(0 0% 100%/);
  });

  it.each([
    ['light', lightTheme, 0],
    ['dark', darkTheme, 1],
  ] as const)('uses the checked colours in the %s theme', (_, block, index) => {
    expect(readHexTokens(block)).toEqual(
      Object.fromEntries(
        Object.entries(CHECKED_COLORS).map(([name, values]) => [
          name,
          values[index],
        ]),
      ),
    );
  });

  it('themes the fill and the text of the Streamdown error box together', () => {
    const steps = Object.fromEntries(
      [...globalsCss.matchAll(/--color-red-(\d+): var\(--([\w-]+)\);/g)].map(
        ([, step, token]) => [step, token],
      ),
    );

    expect(steps).toEqual({
      50: 'destructive-soft',
      100: 'destructive-soft',
      500: 'destructive',
      600: 'destructive',
      700: 'destructive',
      800: 'destructive',
    });
  });

  it('recognises the patterns it guards against', () => {
    expect(
      [
        'focus:bg-accent-foreground focus:text-black',
        'bg-warning text-black/80',
        'bg-primary/90 text-white',
        'bg-primary! text-white!',
      ].filter((classes) => !setsFixedTextOnThemeFill(classes)),
    ).toEqual([]);
    expect(
      [
        'bg-primary text-primary-foreground',
        'bg-primary-hover text-white',
        'bg-warning-soft text-black',
      ].filter(setsFixedTextOnThemeFill),
    ).toEqual([]);
    expect(importsValue('{ Plug, type LucideIcon }')).toBe(true);
    expect(importsValue('{ type LucideIcon }')).toBe(false);
  });
});
