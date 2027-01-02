import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const ASSET_DIRECTORY = join(process.cwd(), 'public', 'elements');

const SIZES = {
  'about.png': [480, 480],
  'integrations.png': [1400, 550],
  'not-found-graphite.png': [960, 619],
  'not-found-sand.png': [960, 619],
  'sandboxes.png': [640, 640],
  'welcome-peek.png': [748, 464],
  'welcome.png': [800, 800],
};

describe('illustration assets', () => {
  it('has no illustration without an expected size', async () => {
    expect((await readdir(ASSET_DIRECTORY)).sort()).toEqual(
      Object.keys(SIZES).sort(),
    );
  });

  it.each(Object.entries(SIZES))(
    '%s is transparent and has its expected size',
    async (file, [width, height]) => {
      const image = sharp(join(ASSET_DIRECTORY, file));

      expect(await image.metadata()).toMatchObject({
        format: 'png',
        width,
        height,
      });
      expect((await image.stats()).isOpaque).toBe(false);
    },
  );

  // The character leans on the composer's edge, so a transparent last row
  // would show as a gap.
  it('draws the Home picture down to its bottom edge', async () => {
    const { data, info } = await sharp(
      join(ASSET_DIRECTORY, 'welcome-peek.png'),
    )
      .extract({ left: 0, top: 463, width: 748, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const middle = Math.floor(info.width / 2) * info.channels;

    expect(data[middle + 3]).toBe(255);
  });
});
