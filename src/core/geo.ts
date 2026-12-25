import type { Area, Line, Point } from './types';

const EARTH_CIRCUMFERENCE = 40075016.686;
/** OpenMapTiles publishes no more geometry detail beyond this zoom. */
const MAX_ZOOM = 14;
const MAX_TILES = 64;

export interface TileId {
  z: number;
  x: number;
  y: number;
}

export function mercatorX(lng: number): number {
  return (lng + 180) / 360;
}

export function mercatorY(lat: number): number {
  const sin = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

export function latitudeAt(y: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
}

/** Real width of the area measured at its central latitude. */
export function areaWidthMeters(area: Area): number {
  const lat = latitudeAt(area.y + area.height / 2);
  return area.width * EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180);
}

/** Tiles covering the area at the most detailed zoom that keeps the download reasonable. */
export function tilesFor(area: Area): TileId[] {
  for (let z = MAX_ZOOM; ; z--) {
    const n = 2 ** z;
    const x0 = Math.floor(area.x * n);
    const x1 = Math.ceil((area.x + area.width) * n) - 1;
    const y0 = Math.max(0, Math.floor(area.y * n));
    const y1 = Math.min(n - 1, Math.ceil((area.y + area.height) * n) - 1);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES && z > 0) continue;
    const tiles: TileId[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ z, x, y });
    return tiles;
  }
}

/** Ramer–Douglas–Peucker simplification. */
export function simplifyLine(line: Line, tolerance: number): Line {
  if (line.length < 3) return line;
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    let worst = tolerance;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(line[i], line[first], line[last]);
      if (d > worst) {
        worst = d;
        index = i;
      }
    }
    if (index < 0) continue;
    keep[index] = 1;
    stack.push([first, index], [index, last]);
  }
  return line.filter((_, i) => keep[i]);
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq
    ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq))
    : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
