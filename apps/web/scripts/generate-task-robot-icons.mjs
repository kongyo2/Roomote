// Writes public/task-robots/robot-NNN.png from task-robot-avatars/agent-NN.svg.
// Run by hand with `pnpm --filter @roomote/web task-robot:icons`.
//
// The animated versions in public/task-robots/animated/ are committed as built,
// and this script leaves them alone. Each robot-NNN.webp was made from the
// 512px animated original of the same agent with:
//   sharp(original, { animated: true })
//     .resize(96, 96)
//     .webp({ quality: 80 })
//     .toFile(output)
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const SOURCE_DIRECTORY = join(SCRIPT_DIRECTORY, 'task-robot-avatars');
const OUTPUT_DIRECTORY = join(SCRIPT_DIRECTORY, '..', 'public', 'task-robots');
const ICON_COUNT = 25;
const OUTPUT_SIZE = 96;

await mkdir(OUTPUT_DIRECTORY, { recursive: true });

for (let index = 1; index <= ICON_COUNT; index += 1) {
  const source = `agent-${String(index).padStart(2, '0')}.svg`;
  const output = `robot-${String(index).padStart(3, '0')}.png`;

  await sharp(join(SOURCE_DIRECTORY, source))
    .resize(OUTPUT_SIZE, OUTPUT_SIZE)
    .removeAlpha()
    .png({ compressionLevel: 9, palette: true, colours: 256, dither: 0 })
    .toFile(join(OUTPUT_DIRECTORY, output));
}

console.log(`Generated ${ICON_COUNT} task robot icons in ${OUTPUT_DIRECTORY}`);
