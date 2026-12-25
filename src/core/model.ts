import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { simplifyLine } from './geo';
import type { CityModel, Line, MapFeatures, MeshData, ModelOptions, Point, RoadDetail } from './types';

export const FRAME_WIDTH = 3;
/** Thinnest wall worth printing with a 0.4 mm nozzle. */
const MIN_WALL = 0.42;
/** Loose islands smaller than this (mm²) are discarded. */
const MIN_ISLAND = 0.8;
const LINE_TOLERANCE = 0.03;
const TOUCH_TOLERANCE = 0.01;
const WATERWAY_WIDTH = 0.8;
/** Clear gap that sets the label apart from the surrounding blocks. */
const LABEL_GAP = 0.8;
/** Contours merged at once, to keep memory in check on dense cities. */
const CONTOURS_PER_BATCH = 4000;

/** Per road kind: importance (1 = highest), real width in metres and minimum printed width in mm. */
const ROADS: Record<string, { rank: number; meters: number; minMm: number }> = {
  motorway: { rank: 1, meters: 22, minMm: 1.6 },
  trunk: { rank: 1, meters: 18, minMm: 1.5 },
  primary: { rank: 1, meters: 14, minMm: 1.3 },
  secondary: { rank: 2, meters: 12, minMm: 1.1 },
  tertiary: { rank: 2, meters: 10, minMm: 0.9 },
  minor: { rank: 3, meters: 7, minMm: 0.55 },
  pedestrian: { rank: 4, meters: 4, minMm: 0.45 },
  service: { rank: 5, meters: 4, minMm: 0.45 },
};
const RAMP_FACTOR = 0.7;

/** Lowest road rank to draw. In automatic mode, blocks must stay big enough to be printed. */
export function maxRoadRank(detail: RoadDetail, metersPerMm: number): number {
  if (detail === 'avenues') return 1;
  if (detail === 'main') return 2;
  if (detail === 'all') return 4;
  if (metersPerMm <= 6) return 5;
  if (metersPerMm <= 27) return 4;
  if (metersPerMm <= 45) return 3;
  if (metersPerMm <= 150) return 2;
  return 1;
}

/**
 * Builds the piece as three nested levels: water at the bottom, streets above it and blocks on top.
 * Every level sits fully on the previous one, so it prints without supports.
 */
export function buildModel(wasm: ManifoldToplevel, features: MapFeatures, options: ModelOptions): CityModel {
  const { CrossSection, Manifold } = wasm;
  const { width, height } = options;

  const plateInset = (inset: number): CrossSection =>
    options.shape === 'circle'
      ? CrossSection.circle(0.5, 180)
          .scale([width - 2 * inset, height - 2 * inset])
          .translate([width / 2, height / 2])
      : CrossSection.square([width - 2 * inset, height - 2 * inset]).translate([inset, inset]);

  const plate = plateInset(0);
  const canvas = options.frame ? plateInset(FRAME_WIDTH) : plate;
  const frame = plate.subtract(canvas);

  const union = (contours: Line[]): CrossSection => {
    const batches: CrossSection[] = [];
    for (let i = 0; i < contours.length; i += CONTOURS_PER_BATCH) {
      batches.push(new CrossSection(contours.slice(i, i + CONTOURS_PER_BATCH)));
    }
    return batches.length ? CrossSection.union(batches) : new CrossSection([]);
  };

  const rank = maxRoadRank(options.roadDetail, features.metersPerMm);
  const roadContours: Line[] = [];
  for (const road of features.roads) {
    const style = ROADS[road.kind];
    if (!style || style.rank > rank) continue;
    const base = Math.max(style.minMm, style.meters / features.metersPerMm);
    const roadWidth = base * options.roadScale * (road.ramp ? RAMP_FACTOR : 1);
    strokeLine(road.line, roadWidth, options, roadContours);
  }
  const waterwayContours: Line[] = [];
  const waterwayWidth = Math.max(WATERWAY_WIDTH, 12 / features.metersPerMm);
  for (const line of features.waterways) strokeLine(line, waterwayWidth, options, waterwayContours);

  const roads = union(roadContours).simplify(LINE_TOLERANCE).intersect(canvas);
  // Ponds and pools too small to print would only leave pinholes.
  const water = printable(
    wasm,
    CrossSection.nonZero(features.water).add(union(waterwayContours)).simplify(LINE_TOLERANCE).intersect(canvas),
  );

  const dry = canvas.subtract(water);
  let land = printable(wasm, dry.subtract(roads)).add(frame);
  // Bridges come from joining the streets back over the water.
  let streets = printable(wasm, dry).add(roads).add(land);

  if (options.label) {
    const { contours, width: w, height: h, x, y } = options.label;
    const plaque = CrossSection.square([w, h], true).translate([x, y]);
    const surroundings = plaque.offset(LABEL_GAP, 'Miter');
    const letters = CrossSection.nonZero(contours).translate([x, y]);
    // The letters are cut down to street level, so they show in the street colour.
    land = printable(wasm, land.subtract(surroundings)).add(frame).add(plaque.subtract(letters));
    streets = streets.add(surroundings.intersect(plate));
  }

  // Dissolves blocks that touch at a single edge, which slicers report as non-manifold.
  land = land.simplify(TOUCH_TOLERANCE);

  const waterTop = options.waterThickness;
  const roadTop = waterTop + options.roadThickness;
  const landTop = roadTop + options.landThickness;

  const solid = Manifold.union([plate.extrude(waterTop), streets.extrude(roadTop), land.extrude(landTop)]);
  return {
    solid: meshOf(solid),
    water: meshOf(plate.extrude(waterTop)),
    roads: meshOf(streets.extrude(options.roadThickness).translate([0, 0, waterTop])),
    land: meshOf(land.extrude(options.landThickness).translate([0, 0, roadTop])),
  };
}

/** Removes slivers thinner than the nozzle and islands too small to stick. */
function printable({ CrossSection }: ManifoldToplevel, section: CrossSection): CrossSection {
  const opened = section
    .offset(-MIN_WALL / 2, 'Miter')
    .offset(MIN_WALL / 2, 'Miter')
    .intersect(section);
  const islands = opened.decompose().filter((island) => island.area() >= MIN_ISLAND);
  return islands.length ? CrossSection.union(islands) : new CrossSection([]);
}

/** Appends counter-clockwise contours covering a line with the given width and round joins. */
function strokeLine(line: Line, width: number, plate: { width: number; height: number }, out: Line[]): void {
  const r = width / 2;
  const xs = line.map((p) => p[0]);
  const ys = line.map((p) => p[1]);
  if (Math.max(...xs) < -r || Math.min(...xs) > plate.width + r) return;
  if (Math.max(...ys) < -r || Math.min(...ys) > plate.height + r) return;

  const points = simplifyLine(line, LINE_TOLERANCE);
  let previousAngle: number | undefined;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1e-6) continue;
    const nx = (-(by - ay) / length) * r;
    const ny = ((bx - ax) / length) * r;
    out.push([
      [ax - nx, ay - ny],
      [bx - nx, by - ny],
      [bx + nx, by + ny],
      [ax + nx, ay + ny],
    ]);
    const angle = Math.atan2(by - ay, bx - ax);
    // Nearly straight joins leave no visible notch, so they need no round cap.
    if (previousAngle === undefined || Math.cos(angle - previousAngle) < 0.99) out.push(disc(ax, ay, r));
    previousAngle = angle;
  }
  if (previousAngle !== undefined) out.push(disc(...points[points.length - 1], r));
}

function disc(x: number, y: number, r: number): Line {
  const sides = 12;
  return Array.from({ length: sides }, (_, i): Point => {
    const angle = (i / sides) * 2 * Math.PI;
    return [x + r * Math.cos(angle), y + r * Math.sin(angle)];
  });
}

function meshOf(manifold: Manifold): MeshData {
  const mesh = manifold.getMesh();
  if (mesh.numProp !== 3) throw new Error(`Unexpected vertex layout: ${mesh.numProp} properties`);
  // Copies detach the data from the WASM heap so it can be transferred between threads.
  return { positions: mesh.vertProperties.slice(), indices: mesh.triVerts.slice() };
}
