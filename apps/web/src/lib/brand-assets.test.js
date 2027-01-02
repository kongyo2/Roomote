import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const PUBLIC_DIRECTORY = join(process.cwd(), 'public');

const readPublicFile = (path) => readFile(join(PUBLIC_DIRECTORY, path));

describe('brand assets', () => {
  it.each([
    ['favicon-16x16.png', 16],
    ['favicon-32x32.png', 32],
    ['favicon-preview-16x16.png', 16],
    ['favicon-preview-32x32.png', 32],
    ['favicon-dev-16x16.png', 16],
    ['favicon-dev-32x32.png', 32],
    ['teams-app-icon-outline.png', 32],
  ])('%s is a transparent %ipx square', async (file, size) => {
    const image = sharp(join(PUBLIC_DIRECTORY, file));

    expect(await image.metadata()).toMatchObject({ width: size, height: size });
    expect((await image.stats()).isOpaque).toBe(false);
  });

  it.each([
    ['apple-touch-icon.png', 180],
    ['apple-touch-icon-preview.png', 180],
    ['apple-touch-icon-dev.png', 180],
    ['android-chrome-192x192.png', 192],
    ['teams-app-icon-color.png', 192],
    ['roomote-logo.png', 1024],
  ])('%s is an opaque %ipx square', async (file, size) => {
    const image = sharp(join(PUBLIC_DIRECTORY, file));

    expect(await image.metadata()).toMatchObject({ width: size, height: size });
    expect((await image.stats()).isOpaque).toBe(true);
  });

  // Consumers mask or invert these files, so a fixed colour would break them.
  it.each(['logos/r.svg', 'logos/roomote-wordmark.svg'])(
    '%s has one colour, taken from its context',
    async (file) => {
      const svg = (await readPublicFile(file)).toString();

      expect(svg.match(/(?:fill|stroke)="[^"]*"/g)).toEqual([
        'fill="currentColor"',
      ]);
      expect(svg).not.toContain('<style');
    },
  );

  it('keeps the wordmark files and the component in the same proportions', async () => {
    const svg = (await readPublicFile('logos/roomote-wordmark.svg')).toString();
    const png = await sharp(
      join(PUBLIC_DIRECTORY, 'logos/roomote-wordmark.png'),
    ).metadata();
    const component = await readFile(
      join(process.cwd(), 'src/components/layout/RoomoteWordmark.tsx'),
      'utf8',
    );

    expect(svg).toContain('width="1226" height="230" viewBox="0 114 1226 230"');
    expect(png).toMatchObject({ width: 1226, height: 230 });
    expect(component).toContain('aspect-[1226/230]');
  });
});
