import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const SCRIPT_PATH = process.env.SCRIPT || '/tmp/feature-demo/demo-script.json';
const OUT_DIR = dirname(SCRIPT_PATH);

const rawBaseUrl =
  process.env.ROOMOTE_PLATFORM_API_URL ||
  process.env.TRPC_URL ||
  'http://localhost:13001';
const baseUrl = rawBaseUrl.replace(/\/$/, '');
const token = process.env.ROOMOTE_CLOUD_TOKEN || process.env.AUTH_TOKEN;

if (!token) {
  console.error('No run token in the environment (ROOMOTE_CLOUD_TOKEN).');
  process.exit(1);
}

const script = JSON.parse(readFileSync(SCRIPT_PATH, 'utf8'));
const lines = (script.beats ?? [])
  .filter((beat) => beat.caption)
  .map((beat) => beat.caption);

if (lines.length === 0) {
  console.error('No narration lines (script has no captioned beats).');
  process.exit(1);
}

function wordTimingsFromAlignment(text, alignment) {
  if (
    !alignment ||
    !Array.isArray(alignment.characters) ||
    !Array.isArray(alignment.character_start_times_seconds)
  ) {
    return null;
  }

  const words = [];
  let current = null;

  for (let i = 0; i < alignment.characters.length; i++) {
    const ch = alignment.characters[i];
    if (/\s/.test(ch)) {
      if (current) {
        words.push(current);
        current = null;
      }
      continue;
    }
    const start = alignment.character_start_times_seconds[i];
    const end = alignment.character_end_times_seconds?.[i] ?? start;
    if (current) {
      current.text += ch;
      current.end = end;
    } else {
      current = { text: ch, start, end };
    }
  }
  if (current) {
    words.push(current);
  }

  const expected = String(text).trim().split(/\s+/);
  if (words.length !== expected.length) {
    return null;
  }

  return words.map((w) => ({
    text: w.text,
    start: Math.round(w.start * 1000) / 1000,
    end: Math.round(w.end * 1000) / 1000,
  }));
}

function ffprobeDuration(file) {
  const out = execFileSync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=nw=1:nk=1',
    file,
  ]);
  return parseFloat(out.toString().trim());
}

const run = async () => {
  const response = await fetch(`${baseUrl}/api/tts/narration`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ lines }),
  });

  if (response.status === 404) {
    console.error(
      'Narration TTS is not configured on this deployment; ' +
        'proceed captions-only (capture paces beats from caption text).',
    );
    process.exit(3);
  }

  if (!response.ok) {
    throw new Error(`TTS request failed with status ${response.status}`);
  }

  const { clips } = await response.json();

  if (!Array.isArray(clips) || clips.length !== lines.length) {
    throw new Error('TTS response did not include one clip per line');
  }

  mkdirSync(`${OUT_DIR}/vo`, { recursive: true });

  const manifest = [];

  for (let i = 0; i < clips.length; i++) {
    const file = `vo/${i}.mp3`;

    writeFileSync(
      `${OUT_DIR}/${file}`,
      Buffer.from(clips[i].audioBase64, 'base64'),
    );
    manifest.push({
      file,
      startSeconds: 0,
      durationSeconds:
        Math.round(ffprobeDuration(`${OUT_DIR}/${file}`) * 1000) / 1000,
      words: wordTimingsFromAlignment(lines[i], clips[i].alignment ?? null),
    });
  }

  writeFileSync(
    `${OUT_DIR}/narration.json`,
    JSON.stringify({ clips: manifest }, null, 2),
  );

  const total = manifest.reduce((s, c) => s + c.durationSeconds, 0);
  console.log(
    `narration: ${manifest.length} clips (${total.toFixed(1)}s spoken) ` +
      `ready in ${OUT_DIR}/vo — capture will pace beats to them`,
  );
};

run().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
