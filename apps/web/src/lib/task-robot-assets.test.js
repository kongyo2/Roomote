import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const ASSET_DIRECTORY = join(process.cwd(), 'public', 'task-robots');
const ANIMATED_DIRECTORY = join(ASSET_DIRECTORY, 'animated');
const NAMES = Array.from(
  { length: 25 },
  (_, index) => `robot-${String(index + 1).padStart(3, '0')}`,
);

async function listFiles(directory, extension) {
  return (await readdir(directory))
    .filter((file) => file.endsWith(extension))
    .sort();
}

describe('generated task robot assets', () => {
  it('contains 25 different 96px characters on an opaque square', async () => {
    const files = await listFiles(ASSET_DIRECTORY, '.png');
    expect(files).toEqual(NAMES.map((name) => `${name}.png`));

    const contents = new Set();
    for (const file of files) {
      const buffer = await readFile(join(ASSET_DIRECTORY, file));
      contents.add(buffer.toString('base64'));

      const { data, info } = await sharp(buffer)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([info.width, info.height], file).toEqual([96, 96]);

      const alphaAt = (x, y) =>
        data[(y * info.width + x) * info.channels + info.channels - 1];
      expect(
        [alphaAt(0, 0), alphaAt(95, 0), alphaAt(0, 95), alphaAt(95, 95)],
        `${file} corners`,
      ).toEqual([255, 255, 255, 255]);
    }
    expect(contents.size).toBe(25);
  });

  it('contains one 96px animation for every character', async () => {
    const files = await listFiles(ANIMATED_DIRECTORY, '.webp');
    expect(files).toEqual(NAMES.map((name) => `${name}.webp`));

    for (const file of files) {
      const metadata = await sharp(join(ANIMATED_DIRECTORY, file), {
        animated: true,
      }).metadata();
      expect([metadata.width, metadata.pageHeight], file).toEqual([96, 96]);
      expect(metadata.pages, `${file} frames`).toBeGreaterThan(1);
    }
  });
});
