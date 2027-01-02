import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const AB = process.env.AGENT_BROWSER_BIN || 'agent-browser';
const OUT_DIR = process.env.OUT_DIR || '/tmp/feature-demo/work';

const SCRIPT_PATH = process.env.SCRIPT;

if (!SCRIPT_PATH) {
  console.error('Set SCRIPT to the demo-script JSON path.');
  process.exit(1);
}

const script = JSON.parse(readFileSync(SCRIPT_PATH, 'utf8'));

if (!script.url || !Array.isArray(script.beats)) {
  console.error('Demo script must have { url, beats: [...] }.');
  process.exit(1);
}

const SUPPORTED_ACTIONS = new Set([
  'show',
  'wait',
  'hold',
  'scrollTo',
  'click',
  'type',
]);
const unsupportedBeat = script.beats.find(
  (beat) => !SUPPORTED_ACTIONS.has(beat.a),
);

if (unsupportedBeat) {
  console.error(`unknown beat action: ${unsupportedBeat.a}`);
  process.exit(1);
}

const VIEWPORT = script.viewport || { w: 1280, h: 800 };
const FPS = script.fps === undefined ? 30 : script.fps;
const RAW_PATH = `${OUT_DIR}/raw.${FPS > 30 ? 'mp4' : 'webm'}`;

if (!Number.isInteger(FPS) || FPS < 1 || FPS > 60) {
  console.error('Demo script fps must be an integer from 1 to 60.');
  process.exit(1);
}

const NARRATION_PATH =
  process.env.NARRATION || `${dirname(SCRIPT_PATH)}/narration.json`;
const narration = existsSync(NARRATION_PATH)
  ? JSON.parse(readFileSync(NARRATION_PATH, 'utf8'))
  : null;

const captionedBeatCount = script.beats.filter((b) => b.caption).length;

if (narration && narration.clips.length !== captionedBeatCount) {
  console.error(
    `narration.json has ${narration.clips.length} clips but the script has ` +
      `${captionedBeatCount} captioned beats; they must match 1:1 in order.`,
  );
  process.exit(1);
}

const LINE_GAP = 0.35;

function estimateSpokenSeconds(text) {
  const words = String(text).trim().split(/\s+/).length;
  return Math.min(10, Math.max(1.8, words / 2.8));
}

const ab = (...args) =>
  execFileSync(AB, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const sleep = (ms) => execFileSync('sleep', [String(ms / 1000)]);

let t0 = 0;
const now = () => (Date.now() - t0) / 1000;

function rect(sel) {
  const selB64 = Buffer.from(String(sel), 'utf8').toString('base64');
  if (!/^[A-Za-z0-9+/=]*$/.test(selB64)) {
    throw new Error(`unencodable selector: ${sel}`);
  }
  const js =
    `(function(){var e=document.querySelector(atob("${selB64}"));` +
    `if(!e)return null;var r=e.getBoundingClientRect();` +
    `return{x:r.x,y:r.y,w:r.width,h:r.height};})()`;
  const out = ab('eval', js).trim();
  const r = JSON.parse(out);
  if (!r) throw new Error(`element not found: ${sel}`);
  return r;
}

const centerNorm = (r) => ({
  x: (r.x + r.w / 2) / VIEWPORT.w,
  y: (r.y + r.h / 2) / VIEWPORT.h,
});

const timeline = {
  video: { path: 'recording.mp4', width: VIEWPORT.w, height: VIEWPORT.h },
  fps: FPS,
  durationSeconds: 0,
  cursorKeys: [{ t: 0, v: { x: 0.5, y: 1.1 } }],
  clicks: [],
  captions: [],
  ...(script.captionStyle ? { captionStyle: script.captionStyle } : {}),
};

let lineIndex = 0;
let prevLineEnd = 0;
let curCursor = { x: 0.5, y: 1.1 };
const pushCursorMove = (startT, endT, target) => {
  timeline.cursorKeys.push({ t: startT, v: curCursor });
  timeline.cursorKeys.push({ t: endT, v: target });
  curCursor = target;
};

async function run() {
  mkdirSync(OUT_DIR, { recursive: true });
  try {
    ab('close');
  } catch {
  }
  let recording = false;
  try {
    ab('open', script.url);
    ab('set', 'viewport', String(VIEWPORT.w), String(VIEWPORT.h));
    ab('record', 'start', RAW_PATH, '--fps', String(FPS));
    recording = true;

    t0 = Date.now();
    sleep(300);

    for (const beat of script.beats) {
      if (beat.a === 'hold' || beat.a === 'wait') {
        sleep(beat.ms);
        continue;
      }

      if (beat.a === 'scrollTo') {
        ab('scrollintoview', beat.sel);
        sleep(beat.ms ?? 650);
        continue;
      }

      if (beat.a === 'show') {
        ab('scrollintoview', beat.sel);
        sleep(beat.settleMs ?? 600);
        const settled = now();

        if (beat.caption) {
          const lineSeconds = narration
            ? narration.clips[lineIndex].durationSeconds
            : estimateSpokenSeconds(beat.caption);
          const lineStart =
            Math.round(
              Math.max(0.1, prevLineEnd + 0.1, settled - 0.15) * 1000,
            ) / 1000;
          const lineEnd = lineStart + lineSeconds;
          prevLineEnd = lineEnd;

          timeline.captions.push({
            start: lineStart,
            end: Math.round((lineEnd + 0.25) * 1000) / 1000,
            text: beat.caption,
          });
          if (narration) {
            narration.clips[lineIndex].startSeconds = lineStart;
          }
          lineIndex += 1;

          const holdSeconds = Math.max(0.5, lineEnd + LINE_GAP - now());
          sleep(holdSeconds * 1000);
        } else {
          sleep(beat.holdMs ?? 900);
        }
        continue;
      }

      if (beat.a === 'click') {
        const c = centerNorm(rect(beat.sel));
        const t = now();
        timeline.clicks.push({ t, at: c });
        if (curCursor.x !== c.x || curCursor.y !== c.y) {
          pushCursorMove(Math.max(0, t - 0.25), t, c);
        }
        ab('click', beat.sel);
        sleep(beat.holdMs ?? 300);
        continue;
      }

      if (beat.a === 'type') {
        const c = centerNorm(rect(beat.sel));
        const moveStart = now();
        ab(
          'mouse',
          'move',
          String((c.x * VIEWPORT.w) | 0),
          String((c.y * VIEWPORT.h) | 0),
        );
        sleep(beat.moveMs ?? 450);
        const moveEnd = now();
        pushCursorMove(moveStart, moveEnd, c);
        ab('type', beat.sel, beat.text);
        continue;
      }

      throw new Error(`unknown beat action: ${beat.a}`);
    }

    timeline.durationSeconds = now();
    const captureOutput = ab('record', 'stop', '--json');
    recording = false;
    const captureResult = JSON.parse(captureOutput);
    writeFileSync(
      `${OUT_DIR}/capture-stats.json`,
      JSON.stringify(
        { ...captureResult, wallSeconds: timeline.durationSeconds },
        null,
        2,
      ),
    );
  } finally {
    if (recording) {
      try {
        ab('record', 'stop');
      } catch {
      }
    }
    try {
      ab('close');
    } catch {
    }
  }

  const recordedSeconds = parseFloat(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      RAW_PATH,
    ])
      .toString()
      .trim(),
  );

  if (
    !Number.isFinite(recordedSeconds) ||
    recordedSeconds < timeline.durationSeconds * 0.75
  ) {
    throw new Error(
      `recording is ${recordedSeconds}s but the interaction ran ` +
        `${timeline.durationSeconds.toFixed(2)}s — screencast frames were ` +
        `sparse or the recorder stalled. A GPU-backed surface (WebGL/WebGPU, ` +
        `3D, games) does not present frames to the headless compositor and ` +
        `cannot be recorded here; report the surface as unrecordable. If ` +
        `\`record stop\` also reported an ffmpeg error, the sandbox runtime ` +
        `is likely a stale snapshot with an outdated ffmpeg. Either way this ` +
        `is a blocker; do not render.`,
    );
  }

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      RAW_PATH,
      ...(FPS > 30
        ? ['-c', 'copy']
        : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast']),
      '-movflags',
      '+faststart',
      `${OUT_DIR}/recording.mp4`,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  writeFileSync(`${OUT_DIR}/timeline.json`, JSON.stringify(timeline, null, 2));
  if (narration) {
    writeFileSync(
      `${OUT_DIR}/narration.json`,
      JSON.stringify(narration, null, 2),
    );
  }
  console.log(
    `captured: duration=${timeline.durationSeconds.toFixed(2)}s ` +
      `clicks=${timeline.clicks.length} captions=${timeline.captions.length} ` +
      `pacing=${narration ? 'narrated' : 'captions-only (estimated)'}`,
  );
}

run().catch((e) => {
  console.error('capture failed:', e.message);
  process.exit(1);
});
