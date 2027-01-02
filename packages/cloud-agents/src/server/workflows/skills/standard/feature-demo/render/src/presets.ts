export type CaptionStyle = {
  fontSize: number;
  bottom: number;
  maxWidthPct: number;
};

export type Preset = {
  id: 'wide' | 'vertical';
  width: number;
  height: number;
  pad: number;
  caption: CaptionStyle;
  centerPull: number;
  baseScale: number;
};

export const PRESETS: Record<Preset['id'], Preset> = {
  wide: {
    id: 'wide',
    width: 1920,
    height: 1080,
    pad: 120,
    caption: { fontSize: 34, bottom: 70, maxWidthPct: 74 },
    centerPull: 0.9,
    baseScale: 1,
  },
  vertical: {
    id: 'vertical',
    width: 1080,
    height: 1920,
    pad: 90,
    caption: { fontSize: 46, bottom: 300, maxWidthPct: 86 },
    centerPull: 0,
    baseScale: 1.25,
  },
};

export const BACKDROP =
  'radial-gradient(120% 120% at 20% 0%, #eceef1 0%, #d9dde2 55%, #c3c8d0 100%)';
