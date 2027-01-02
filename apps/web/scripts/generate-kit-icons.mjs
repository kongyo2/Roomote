import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USED = { thinking: 'thinking.svg', symbol: 'symbol-animated.svg' };

const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
const iconsDirectory = path.join(scriptsDirectory, 'kit-icons');
const animatedDirectory = path.join(scriptsDirectory, 'kit-icons-animated');
const outputDirectory = path.resolve(
  scriptsDirectory,
  '../src/components/system/primitives',
);
const iconsOutput = path.join(outputDirectory, 'kit-icons.generated.ts');
const animatedOutput = path.join(
  outputDirectory,
  'kit-icons-animated.generated.ts',
);

const LUCIDE_ROOT = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
};

function toPascalCase(name) {
  return name.replace(/(?:^|-)(\w)/gu, (_, letter) => letter.toUpperCase());
}

function parseAttributes(source) {
  const attributes = {};
  const rest = source.replace(
    /\s*([a-zA-Z-]+)="([^"]*)"/gu,
    (_, name, value) => {
      const key = name.replace(/-(\w)/gu, (_match, letter) =>
        letter.toUpperCase(),
      );
      attributes[key] = value;
      return '';
    },
  );

  if (rest.trim()) {
    throw new Error(`Unexpected attribute source: ${rest}`);
  }

  return attributes;
}

async function readSvg(file) {
  const source = (await readFile(file, 'utf8')).trim();
  const match = /^<svg ([^>]*)>(.*)<\/svg>$/su.exec(source);

  if (!match) {
    throw new Error(`${file} is not a single <svg> element`);
  }

  const { xmlns: _xmlns, ...attributes } = parseAttributes(match[1]);
  return { attributes, body: match[2] };
}

async function renderIcon(file) {
  const name = path.basename(file, '.svg');
  const { attributes, body } = await readSvg(file);

  for (const [key, value] of Object.entries(LUCIDE_ROOT)) {
    if (attributes[key] !== value) {
      throw new Error(`${file}: expected ${key}="${value}" on <svg>`);
    }
  }

  const nodes = [];
  const rest = body.replace(/\s*<path ([^>]*)\/>/gu, (_, source) => {
    nodes.push([
      'path',
      { ...parseAttributes(source), key: `k${nodes.length}` },
    ]);
    return '';
  });

  if (rest.trim() || nodes.length === 0) {
    throw new Error(`${file}: only <path> elements are supported`);
  }

  return `export const ${toPascalCase(name)} = /* @__PURE__ */ createLucideIcon('${name}', ${JSON.stringify(nodes)});
`;
}

const iconFiles = (await readdir(iconsDirectory))
  .filter((file) => file.endsWith('.svg'))
  .sort();
const icons = await Promise.all(
  iconFiles.map((file) => renderIcon(path.join(iconsDirectory, file))),
);

await writeFile(
  iconsOutput,
  `import { createLucideIcon } from 'lucide-react';

${icons.join('\n')}`,
);

const animatedIcons = {};

for (const [name, file] of Object.entries(USED)) {
  const { attributes, body } = await readSvg(
    path.join(animatedDirectory, file),
  );
  const { width: _width, height: _height, ...svgProps } = attributes;
  animatedIcons[name] = { svgProps, markup: body };
}

await writeFile(
  animatedOutput,
  `export const kitAnimatedIcons = ${JSON.stringify(animatedIcons)} as const;
`,
);

execFileSync('pnpm', ['exec', 'oxfmt', iconsOutput, animatedOutput], {
  cwd: path.resolve(scriptsDirectory, '../../..'),
  stdio: 'inherit',
});

console.log(
  `Wrote ${icons.length} icons and ${Object.keys(USED).length} animated icons.`,
);
