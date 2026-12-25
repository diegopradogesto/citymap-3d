import { parse, type Font } from 'opentype.js';
import type { Label, Line, ModelOptions, Point } from './types';

/** Space between the letters and the edge of the plaque, relative to the capital height. */
const PADDING = 0.45;
const LETTER_SPACING = 0.06;
const CURVE_STEPS = 6;
const FRAME_CLEARANCE = 2;

/** Text as printable contours, centred on the origin with y growing upwards, in mm. */
export interface LabelShape {
  contours: Line[];
  /** Outer size of the plaque. */
  width: number;
  height: number;
}

export function parseFont(data: ArrayBuffer): Font {
  return parse(data);
}

/** Characters that none of the fonts can draw. */
export function unsupportedCharacters(text: string, fonts: Font[]): string[] {
  return [...new Set(text.normalize('NFC'))].filter((char) => char.trim() && !fontFor(char, fonts));
}

function fontFor(char: string, fonts: Font[]): Font | undefined {
  return fonts.find((font) => font.charToGlyphIndex(char) > 0);
}

/** `fonts` are tried in order for each character, since web fonts split alphabets into several files. */
export function shapeLabel(text: string, capHeight: number, fonts: Font[]): LabelShape | undefined {
  const contours: Line[] = [];
  let cursor = 0;
  for (const char of text.normalize('NFC').trim()) {
    const font = fontFor(char, fonts);
    if (!font) continue;
    const fontSize = (capHeight * font.unitsPerEm) / font.tables.os2.sCapHeight;
    const glyph = font.charToGlyph(char);
    contours.push(...flatten(glyph.getPath(cursor, 0, fontSize).commands));
    cursor += ((glyph.advanceWidth ?? 0) / font.unitsPerEm) * fontSize + LETTER_SPACING * capHeight;
  }
  if (!contours.length) return undefined;

  const points = contours.flat();
  const [left, right] = range(points.map((p) => p[0]));
  const [bottom, top] = range(points.map((p) => p[1]));
  const dx = (left + right) / 2;
  const dy = (bottom + top) / 2;
  const padding = PADDING * capHeight;
  return {
    contours: contours.map((contour) => contour.map(([x, y]): Point => [x - dx, y - dy])),
    width: right - left + 2 * padding,
    height: top - bottom + 2 * padding,
  };
}

function range(values: number[]): [number, number] {
  return [Math.min(...values), Math.max(...values)];
}

/**
 * Places the label with its centre at `u`,`v` (0..1 from the top left of the piece),
 * shrinking and shifting it as needed to stay inside.
 */
export function placeLabel(
  shape: LabelShape,
  u: number,
  v: number,
  piece: Pick<ModelOptions, 'width' | 'height' | 'shape' | 'frame'>,
  frameWidth: number,
): Label {
  const inset = (piece.frame ? frameWidth : 0) + FRAME_CLEARANCE;
  const halfWidth = piece.width / 2 - inset;
  const halfHeight = piece.height / 2 - inset;
  const round = piece.shape === 'circle';
  const fill = round
    ? Math.hypot(shape.width / 2 / halfWidth, shape.height / 2 / halfHeight)
    : Math.max(shape.width / 2 / halfWidth, shape.height / 2 / halfHeight);
  const scale = Math.min(1, 1 / fill);
  const w = (shape.width / 2) * scale;
  const h = (shape.height / 2) * scale;

  // Offsets from the centre of the piece.
  let x = (u - 0.5) * piece.width;
  let y = (0.5 - v) * piece.height;
  if (round) {
    // Pull towards the centre until the farthest corner touches the edge.
    const fits = (t: number) => Math.hypot((Math.abs(x * t) + w) / halfWidth, (Math.abs(y * t) + h) / halfHeight) <= 1;
    let low = 0;
    let high = 1;
    if (fits(1)) low = 1;
    else for (let i = 0; i < 24; i++) fits((low + high) / 2) ? (low = (low + high) / 2) : (high = (low + high) / 2);
    x *= low;
    y *= low;
  } else {
    x = Math.max(w - halfWidth, Math.min(halfWidth - w, x));
    y = Math.max(h - halfHeight, Math.min(halfHeight - h, y));
  }
  return {
    contours: shape.contours.map((contour) => contour.map(([px, py]): Point => [px * scale, py * scale])),
    width: 2 * w,
    height: 2 * h,
    x: piece.width / 2 + x,
    y: piece.height / 2 + y,
  };
}

function flatten(commands: ReturnType<Font['getPath']>['commands']): Line[] {
  const contours: Line[] = [];
  let current: Line = [];
  const curve = (controls: Point[]) => {
    const start = current[current.length - 1];
    for (let i = 1; i <= CURVE_STEPS; i++) current.push(bezier([start, ...controls], i / CURVE_STEPS));
  };
  // Font paths grow downwards; the model grows upwards.
  for (const c of commands) {
    if (c.type === 'M') {
      if (current.length > 2) contours.push(current);
      current = [[c.x, -c.y]];
    } else if (c.type === 'L') current.push([c.x, -c.y]);
    else if (c.type === 'Q') curve([[c.x1, -c.y1], [c.x, -c.y]]);
    else if (c.type === 'C') curve([[c.x1, -c.y1], [c.x2, -c.y2], [c.x, -c.y]]);
  }
  if (current.length > 2) contours.push(current);
  return contours;
}

function bezier(points: Point[], t: number): Point {
  let level = points;
  while (level.length > 1) {
    level = level.slice(1).map((p, i): Point => [
      level[i][0] + (p[0] - level[i][0]) * t,
      level[i][1] + (p[1] - level[i][1]) * t,
    ]);
  }
  return level[0];
}
