import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { simplifyLine } from './geo';
import type {
  CityModel,
  Label,
  Level,
  Line,
  MapFeatures,
  MeshData,
  ModelOptions,
  Point,
  PrintedPart,
  RoadDetail,
  Sheet,
} from './types';

const LEVELS: Level[] = ['water', 'parks', 'roads', 'land'];
const PRINTED_FRAME = 3;
const SHEET_BORDER = 5;
/** Thinnest wall worth printing with a 0.4 mm nozzle. */
const MIN_WALL = 0.42;
/** Loose islands smaller than this (mm²) are discarded. */
const MIN_ISLAND = 0.8;
/** Small lawns (mm²) are left out: only parks that can be recognised. */
const MIN_PARK = 4;
/** Narrowest street strip (mm) that survives being cut and handled. */
const MIN_CUT_STRIP = 1.2;
const MIN_CUT_PIECE = 12;
/** Holes smaller than this (mm²) are not worth cutting, nor the blocks that would fill them. */
const MIN_CUT_HOLE = 3;
/** Streets need more room when cut, so fewer of them are drawn at the same scale. */
const CUT_DETAIL_FACTOR = 1.8;
/** Gap (mm) on each side between the cut streets and the printed blocks. */
const FIT_CLEARANCE = 0.15;
const RELIEF_STEP = 0.4;
/** Rooftops vary too much to follow every step: coarser ones read better and build faster. */
const BUILDING_STEP = 0.8;
const MAX_SLICES = 16;
/** Cracks between neighbouring buildings narrower than twice this (mm) are filled. */
const BUILDING_SEAL = 0.15;
const LINE_TOLERANCE = 0.03;
const TOUCH_TOLERANCE = 0.01;
const WELD_SIZE = 0.2;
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
 * Builds the piece as nested levels: water at the bottom, then parks, streets and blocks.
 * Every level sits fully on the previous one, so it prints without supports.
 * When there are cut sheets, the streets become a single lattice that drops between the blocks.
 */
export function buildModel(wasm: ManifoldToplevel, features: MapFeatures, options: ModelOptions): CityModel {
  const { CrossSection, Manifold } = wasm;
  const { width, height } = options;
  const cutting = options.build !== 'print';
  const minBlock = cutting ? MIN_CUT_HOLE : MIN_ISLAND;

  const plateInset = (inset: number): CrossSection =>
    options.shape === 'circle'
      ? CrossSection.circle(0.5, 180)
          .scale([width - 2 * inset, height - 2 * inset])
          .translate([width / 2, height / 2])
      : CrossSection.square([width - 2 * inset, height - 2 * inset]).translate([inset, inset]);
  const none = new CrossSection([]);
  const union = (contours: Line[]): CrossSection => {
    const batches: CrossSection[] = [];
    for (let i = 0; i < contours.length; i += CONTOURS_PER_BATCH) {
      batches.push(new CrossSection(contours.slice(i, i + CONTOURS_PER_BATCH)));
    }
    return batches.length ? CrossSection.union(batches) : none;
  };

  const plate = plateInset(0);
  const canvas = plateInset(frameWidth(options));
  const frame = plate.subtract(canvas);

  const roads = roadSection();
  const waterwayContours: Line[] = [];
  const waterwayWidth = Math.max(WATERWAY_WIDTH, 12 / features.metersPerMm);
  for (const line of features.waterways) strokeLine(line, waterwayWidth, options, waterwayContours);
  // Ponds and pools too small to make would only leave pinholes.
  const water = printable(
    wasm,
    CrossSection.nonZero(features.water).add(union(waterwayContours)).simplify(LINE_TOLERANCE).intersect(canvas),
  );
  const parks = options.parks
    ? printable(
        wasm,
        CrossSection.nonZero(features.parks).simplify(LINE_TOLERANCE).intersect(canvas).subtract(water),
        MIN_PARK,
      )
    : none;

  const label = options.label && labelSections(options.label);
  const surroundings = label ? label.surroundings.intersect(plate) : none;

  const dry = canvas.subtract(water);
  const ground = dry.subtract(parks);
  const land = printable(wasm, ground.subtract(roads).subtract(surroundings), minBlock);
  /** Horizontal slices of the blocks: each one is contained in the previous. */
  const slices = blockSlices(land);
  const blocks = slices.length ? slices[0].section : none;
  // Bridges come from joining the streets back over water and parks.
  const support = printable(wasm, ground).add(roads).add(frame).add(surroundings).add(blocks);
  const greenery = printable(wasm, dry).add(support);

  return cutting ? assembleSheets() : assemblePrint();

  function roadSection(): CrossSection {
    const rank = maxRoadRank(options.roadDetail, features.metersPerMm * (cutting ? CUT_DETAIL_FACTOR : 1));
    const contours: Line[] = [];
    for (const road of features.roads) {
      const style = ROADS[road.kind];
      if (!style || style.rank > rank) continue;
      const base = Math.max(style.minMm, style.meters / features.metersPerMm);
      const roadWidth = base * options.roadScale * (road.ramp ? RAMP_FACTOR : 1);
      strokeLine(road.line, cutting ? Math.max(roadWidth, MIN_CUT_STRIP) : roadWidth, options, contours);
    }
    return union(contours).simplify(LINE_TOLERANCE).intersect(canvas);
  }

  function blockSlices(flat: CrossSection): { section: CrossSection; top: number }[] {
    const base = { section: flat, top: options.landThickness };
    if (options.build === 'cut' || options.blocks === 'flat' || !features.buildings.length) return [base];
    const step = options.blocks === 'buildings' ? BUILDING_STEP : RELIEF_STEP;
    const layerCount = Math.max(1, Math.min(MAX_SLICES, Math.round(options.reliefHeight / step)));
    const layerHeight = options.reliefHeight / layerCount;

    const groups: CrossSection[][] = Array.from({ length: layerCount + 1 }, () => []);
    if (options.blocks === 'relief') {
      const islands = flat.decompose();
      const heights = averageHeights(islands, features);
      const tallest = percentile(heights, 0.95) || 1;
      islands.forEach((island, i) => {
        groups[Math.round(Math.min(1, heights[i] / tallest) * layerCount)].push(island);
      });
    } else {
      const visible = features.buildings.filter(({ rings }) => rings.some((ring) => touchesPlate(ring, 0, options)));
      const tallest = percentile(visible.map((building) => building.height), 0.95) || 1;
      const rings: Line[][] = groups.map(() => []);
      for (const building of visible) {
        rings[Math.round(Math.min(1, building.height / tallest) * layerCount)].push(...building.rings);
      }
      rings.forEach((group, i) => {
        if (group.length) groups[i].push(CrossSection.nonZero(group).simplify(LINE_TOLERANCE));
      });
    }

    const buildable = dry.subtract(roads).subtract(surroundings);
    const outline = (shape: CrossSection): CrossSection =>
      options.blocks === 'buildings'
        ? shape.offset(BUILDING_SEAL, 'Miter').offset(-BUILDING_SEAL, 'Miter').intersect(buildable)
        : shape;
    // The minimum size applies to the footprint: a slim tower on a big enough base is fine.
    const footprint = printable(wasm, outline(CrossSection.union([none, ...groups.flat()])), minBlock);

    const result: { section: CrossSection; top: number }[] = [];
    let taller = none;
    for (let i = layerCount; i >= 0; i--) {
      if (!groups[i].length) continue;
      taller = CrossSection.union([taller, ...groups[i]]);
      // Whatever is above must be fully supported, or it would enclose hollow pockets.
      const above = result.length ? result[0].section : none;
      const section = weld(wasm, printable(wasm, outline(taller)).intersect(footprint).add(above));
      result.unshift({ section, top: options.landThickness + i * layerHeight });
    }
    return result.filter(({ section }) => section.area() > 0);
  }

  /** Slices piled up from `bottom`, which is where the flat blocks end. */
  function stack(bottom: number, within?: CrossSection): Manifold[] {
    const offset = bottom - options.landThickness;
    let from = options.landThickness;
    return slices.flatMap(({ section, top }) => {
      const thickness = top - from;
      if (thickness <= 0) return [];
      const solid = (within ? section.intersect(within) : section).extrude(thickness).translate([0, 0, offset + from]);
      from = top;
      return [solid];
    });
  }

  function assemblePrint(): CityModel {
    const waterTop = options.waterThickness;
    const parkTop = waterTop + (options.parks ? options.parkThickness : 0);
    const roadTop = parkTop + options.roadThickness;

    const plaque = label ? label.plaque.subtract(label.letters) : none;
    // Merges blocks that share a hairline edge.
    const lowest = weld(wasm, blocks.add(frame).add(plaque).simplify(TOUCH_TOLERANCE));
    const land = Manifold.union([
      lowest.extrude(options.landThickness),
      ...stack(options.landThickness),
    ]).translate([0, 0, roadTop]);
    const levels = {
      water: plate.extrude(waterTop),
      parks: options.parks ? greenery.extrude(options.parkThickness).translate([0, 0, waterTop]) : none.extrude(1),
      roads: support.extrude(options.roadThickness).translate([0, 0, parkTop]),
      land,
    };
    const printed = Manifold.union([
      levels.water,
      greenery.extrude(parkTop),
      support.extrude(roadTop),
      // Starting below the streets makes both volumes overlap and fuse.
      lowest.extrude(roadTop + options.landThickness),
      land,
    ]);
    const meshes = meshesOf(levels);
    const parts = LEVELS.map((level) => ({ kind: level, mesh: meshes[level] })).filter(({ mesh }) => mesh.indices.length);
    return { levels: meshes, printed: meshOf(printed), parts, sheets: [] };
  }

  function assembleSheets(): CityModel {
    const sheet = options.sheetThickness;
    const flat = options.build === 'cut';
    const parksTop = options.parks ? 2 * sheet : sheet;
    const carrierTop = parksTop + (flat ? sheet : options.roadThickness);

    // Streets lie on top, slightly narrower than the gap between printed blocks so that they fit.
    // Shrinking streets and border together keeps them joined.
    const gap = flat ? 0 : FIT_CLEARANCE;
    const border = plate.subtract(plateInset(SHEET_BORDER - gap));
    const strips = printable(wasm, roads.add(frame).offset(-gap, 'Miter'), MIN_CUT_PIECE, MIN_CUT_STRIP * 0.6).add(border);
    const lattice = fillHoles(wasm, keepPieces(wasm, strips, MIN_CUT_PIECE).add(label ? label.plaque : none));
    const carrier = fillHoles(wasm, keepPieces(wasm, support, MIN_CUT_PIECE));
    const base = fillHoles(wasm, keepPieces(wasm, greenery, MIN_CUT_PIECE).add(carrier));

    // Buildings standing on their own keep the shape of the carrier below them.
    const carrierThickness = carrierTop - parksTop;
    const footings = blocks.intersect(carrier).extrude(sheet + options.landThickness);
    const plateMesh = carrier.extrude(carrierThickness);
    const raised = Manifold.union([footings, ...stack(sheet + options.landThickness, carrier)]).translate([
      0,
      0,
      carrierThickness,
    ]);
    const blocksMesh = flat ? plateMesh : Manifold.union([plateMesh, raised]);
    const parts: PrintedPart[] = flat
      ? []
      : [
          { kind: 'base', mesh: meshOf(plateMesh) },
          { kind: 'land', mesh: meshOf(raised) },
        ];

    const levels = {
      water: plate.extrude(sheet),
      parks: options.parks ? base.extrude(sheet).translate([0, 0, sheet]) : none.extrude(1),
      land: blocksMesh.translate([0, 0, parksTop]),
      roads: lattice
        .subtract(label ? label.letters : none)
        .extrude(sheet)
        .translate([0, 0, carrierTop]),
    };
    const sheets = [sheetOf('water', plate)];
    if (options.parks) sheets.push(sheetOf('parks', base));
    if (flat) sheets.push(sheetOf('land', carrier));
    sheets.push(sheetOf('roads', lattice, label?.letters.toPolygons()));
    return { levels: meshesOf(levels), printed: flat ? undefined : meshOf(blocksMesh), parts, sheets };
  }

  function labelSections({ contours, width: w, height: h, x, y }: Label) {
    const plaque = CrossSection.square([w, h], true).translate([x, y]);
    return {
      plaque,
      letters: CrossSection.nonZero(contours).translate([x, y]),
      surroundings: plaque.offset(LABEL_GAP, 'Miter'),
    };
  }
}

/** Border around the map. With cut sheets it holds everything together and hides under the wooden frame. */
export function frameWidth({ build, frame }: Pick<ModelOptions, 'build' | 'frame'>): number {
  if (build !== 'print') return SHEET_BORDER;
  return frame ? PRINTED_FRAME : 0;
}

function sheetOf(level: Level, section: CrossSection, engraving: Line[] = []): Sheet {
  return { level, cuts: section.toPolygons(), engraving, pieces: section.decompose().length };
}

/** Mean building height of each block in metres, lower for blocks that are mostly empty. */
function averageHeights(islands: CrossSection[], { buildings }: MapFeatures): number[] {
  const CELL = 4;
  const cells = new Map<string, { x: number; y: number; area: number; height: number }[]>();
  for (const { height, rings } of buildings) {
    for (const ring of rings) {
      const spot = { ...centroid(ring), height };
      const key = `${Math.floor(spot.x / CELL)},${Math.floor(spot.y / CELL)}`;
      const cell = cells.get(key);
      if (cell) cell.push(spot);
      else cells.set(key, [spot]);
    }
  }
  return islands.map((island) => {
    const { min, max } = island.bounds();
    const contours = island.toPolygons();
    let built = 0;
    let volume = 0;
    for (let cx = Math.floor(min[0] / CELL); cx <= Math.floor(max[0] / CELL); cx++) {
      for (let cy = Math.floor(min[1] / CELL); cy <= Math.floor(max[1] / CELL); cy++) {
        for (const spot of cells.get(`${cx},${cy}`) ?? []) {
          if (!isInside(spot.x, spot.y, contours)) continue;
          // Courtyards are wound the other way, so they subtract.
          built += spot.area;
          volume += spot.area * spot.height;
        }
      }
    }
    return Math.max(0, volume) / Math.max(built, island.area() * 0.35);
  });
}

/** Signed area is positive for clockwise rings: the outer ones in vector tiles, once y grows upwards. */
function centroid(ring: Line): { x: number; y: number; area: number } {
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    area -= (ax * by - bx * ay) / 2;
    x += ax / ring.length;
    y += ay / ring.length;
  }
  return { x, y, area };
}

function isInside(x: number, y: number, contours: Line[]): boolean {
  let inside = false;
  for (const contour of contours) {
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
      const [ax, ay] = contour[i];
      const [bx, by] = contour[j];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
  }
  return inside;
}

function percentile(values: number[], fraction: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * fraction)] : 0;
}

/** Joins shapes that touch at a single point: their shared vertical edge would not be a valid solid. */
function weld({ CrossSection }: ManifoldToplevel, section: CrossSection): CrossSection {
  const seen = new Set<string>();
  const joints: Line[] = [];
  const h = WELD_SIZE / 2;
  for (const [x, y] of section.toPolygons().flat()) {
    const key = `${x.toFixed(4)},${y.toFixed(4)}`;
    if (seen.has(key)) joints.push([[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]]);
    else seen.add(key);
  }
  return joints.length ? section.add(new CrossSection(joints)) : section;
}

function fillHoles({ CrossSection }: ManifoldToplevel, section: CrossSection): CrossSection {
  // Holes are wound clockwise, so their signed area here is positive.
  const contours = section.toPolygons().filter((contour) => {
    const { area } = centroid(contour);
    return area <= 0 || area >= MIN_CUT_HOLE;
  });
  return new CrossSection(contours);
}

function keepPieces({ CrossSection }: ManifoldToplevel, section: CrossSection, minArea: number): CrossSection {
  const pieces = section.decompose().filter((piece) => piece.area() >= minArea);
  return pieces.length ? CrossSection.union(pieces) : new CrossSection([]);
}

/** Removes slivers that are too thin and islands that are too small. */
function printable(
  wasm: ManifoldToplevel,
  section: CrossSection,
  minArea = MIN_ISLAND,
  minWidth = MIN_WALL,
): CrossSection {
  const opened = section
    .offset(-minWidth / 2, 'Miter')
    .offset(minWidth / 2, 'Miter')
    .intersect(section);
  return keepPieces(wasm, opened, minArea);
}

/** Appends counter-clockwise contours covering a line with the given width and round joins. */
function strokeLine(line: Line, width: number, plate: { width: number; height: number }, out: Line[]): void {
  const r = width / 2;
  if (!touchesPlate(line, r, plate)) return;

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

function touchesPlate(line: Line, margin: number, plate: { width: number; height: number }): boolean {
  const xs = line.map((p) => p[0]);
  const ys = line.map((p) => p[1]);
  return (
    Math.max(...xs) >= -margin &&
    Math.min(...xs) <= plate.width + margin &&
    Math.max(...ys) >= -margin &&
    Math.min(...ys) <= plate.height + margin
  );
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

function meshesOf(levels: Record<Level, Manifold>): Record<Level, MeshData> {
  return {
    water: meshOf(levels.water),
    parks: meshOf(levels.parks),
    roads: meshOf(levels.roads),
    land: meshOf(levels.land),
  };
}
