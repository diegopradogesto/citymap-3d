import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { to3mf, toDxf, toStl, toSvg } from '../src/core/exporters';
import { areaWidthMeters, mercatorX, mercatorY, simplifyLine, tilesFor } from '../src/core/geo';
import { parseFont, placeLabel, shapeLabel, unsupportedCharacters } from '../src/core/label';
import { buildModel, maxRoadRank } from '../src/core/model';
import type { MapFeatures, MeshData, ModelOptions } from '../src/core/types';

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await Module();
  wasm.setup();
});

const options: ModelOptions = {
  build: 'print',
  width: 100,
  height: 80,
  shape: 'rectangle',
  frame: false,
  roadDetail: 'auto',
  roadScale: 1,
  waterThickness: 1.6,
  roadThickness: 0.8,
  landThickness: 1.2,
  parkThickness: 0.6,
  parks: false,
  blocks: 'flat',
  reliefHeight: 4,
  sheetThickness: 2,
};

/** A river across the plate (clockwise ring) and an avenue bridging it. */
const features: MapFeatures = {
  water: [[[-5, 30], [-5, 50], [105, 50], [105, 30]]],
  waterways: [],
  roads: [{ kind: 'primary', ramp: false, line: [[50, -5], [50, 85]] }],
  parks: [],
  buildings: [],
  metersPerMm: 40,
};

function volume({ positions, indices }: MeshData): number {
  let total = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => Array.from(positions.slice(indices[t + k] * 3, indices[t + k] * 3 + 3)));
    total +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return total / 6;
}

/** Every directed edge must be matched by exactly one opposite edge. */
function isWatertight({ indices }: MeshData): boolean {
  const edges = new Set<string>();
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const key = `${indices[t + k]}-${indices[t + ((k + 1) % 3)]}`;
      if (edges.has(key)) return false;
      edges.add(key);
    }
  }
  return [...edges].every((edge) => edges.has(edge.split('-').reverse().join('-')));
}

describe('buildModel', () => {
  it('stacks water, streets with bridges, and blocks', () => {
    const model = buildModel(wasm, features, options);
    const roadWidth = 1.3;
    const dry = 100 * 60;
    expect(volume(model.levels.water)).toBeCloseTo(100 * 80 * 1.6, 0);
    expect(volume(model.levels.roads)).toBeCloseTo((dry + roadWidth * 20) * 0.8, 0);
    expect(volume(model.levels.land)).toBeCloseTo((dry - roadWidth * 60) * 1.2, 0);
    expect(volume(model.printed!)).toBeCloseTo(
      volume(model.levels.water) + volume(model.levels.roads) + volume(model.levels.land), 0);
    expect([...Object.values(model.levels), model.printed!].every(isWatertight)).toBe(true);
  });

  it('keeps the frame free of streets and water', () => {
    const plain = buildModel(wasm, features, options);
    const framed = buildModel(wasm, features, { ...options, frame: true });
    expect(volume(framed.levels.land)).toBeGreaterThan(volume(plain.levels.land));
    expect(isWatertight(framed.printed!)).toBe(true);
  });

  it('cuts round pieces and drops slivers thinner than the nozzle', () => {
    const parallel = [20, 20.9].map((x) => ({
      kind: 'minor', ramp: false, line: [[x, -5], [x, 85]] as [number, number][],
    }));
    const model = buildModel(wasm, { ...features, water: [], roads: parallel }, { ...options, shape: 'circle' });
    const ellipse = Math.PI * 50 * 40;
    expect(volume(model.levels.water) / 1.6 / ellipse).toBeCloseTo(1, 2);
    // Two 0.55 mm streets plus the 0.35 mm wall between them.
    const chord = 80 * Math.sqrt(1 - ((50 - 20.45) / 50) ** 2);
    expect(ellipse - volume(model.levels.land) / 1.2).toBeGreaterThan(1.4 * chord);
  });

  it('copes with areas that are all water or all land', () => {
    const empty = { ...features, roads: [], water: [] };
    expect(volume(buildModel(wasm, empty, options).levels.land)).toBeCloseTo(8000 * 1.2, 0);
    const sea = { ...empty, water: [[[-5, -5], [105, -5], [105, 85], [-5, 85]]] as MapFeatures['water'] };
    const model = buildModel(wasm, sea, options);
    expect(model.levels.land.indices.length).toBe(0);
    expect(volume(model.printed!)).toBeCloseTo(8000 * 1.6, 0);
  });
});

/** Clockwise rectangle, as vector tiles wind outer rings once y grows upwards. */
const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0], [x0, y1], [x1, y1], [x1, y0],
];
const topOf = ({ positions }: MeshData) => positions.reduce((top, z, i) => (i % 3 === 2 ? Math.max(top, z) : top), 0);

describe('parks and relief', () => {
  it('puts parks on their own level', () => {
    const model = buildModel(wasm, { ...features, parks: [box(10, 55, 30, 75)] }, { ...options, parks: true });
    const dry = 100 * 60 + 1.3 * 20;
    expect(volume(model.levels.parks)).toBeCloseTo(dry * 0.6, 0);
    expect(volume(model.levels.roads)).toBeCloseTo((dry - 400) * 0.8, 0);
    expect(isWatertight(model.printed!)).toBe(true);
  });

  it('raises blocks and buildings according to their height', () => {
    const city = {
      ...features,
      buildings: [{ height: 30, rings: [box(5, 55, 45, 78)] }, { height: 15, rings: [box(60, 5, 90, 25)] }],
    };
    for (const blocks of ['relief', 'buildings'] as const) {
      const model = buildModel(wasm, city, { ...options, blocks });
      expect(topOf(model.printed!)).toBeGreaterThan(2.4 + 1.2 + 3);
      expect(topOf(model.printed!)).toBeLessThanOrEqual(2.4 + 1.2 + 4 + 1e-5);
      expect(isWatertight(model.printed!)).toBe(true);
    }
  });
});

describe('cut sheets', () => {
  const city = { ...features, parks: [box(10, 55, 30, 75)], metersPerMm: 15 };

  it('makes the streets one lattice that fits between the printed blocks', () => {
    const model = buildModel(wasm, city, { ...options, build: 'hybrid', parks: true });
    expect(model.sheets.map((sheet) => [sheet.level, sheet.pieces])).toEqual([['water', 1], ['parks', 1], ['roads', 1]]);
    expect(isWatertight(model.printed!)).toBe(true);
    expect(model.parts.map((part) => part.kind)).toEqual(['base', 'land']);
    expect(volume(model.parts[0].mesh) + volume(model.parts[1].mesh)).toBeCloseTo(volume(model.printed!), 0);

    // Where streets are, printed blocks must not reach.
    const lattice = new wasm.CrossSection(model.sheets[2].cuts).extrude(1.9);
    const blocks = new wasm.Manifold(new wasm.Mesh({
      numProp: 3, vertProperties: model.printed!.positions, triVerts: model.printed!.indices,
    })).translate([0, 0, -0.85]);
    expect(lattice.intersect(blocks).volume()).toBeLessThan(1e-3);
  });

  it('replaces the printed part with one more sheet when everything is cut', () => {
    const model = buildModel(wasm, city, { ...options, build: 'cut', parks: true });
    expect(model.printed).toBeUndefined();
    expect(model.sheets.map((sheet) => sheet.level)).toEqual(['water', 'parks', 'land', 'roads']);
  });

  it('leaves out holes too small to cut, and the blocks inside them', () => {
    const line = (x0: number, y0: number, x1: number, y1: number) => ({
      kind: 'tertiary', ramp: false, line: [[x0, y0], [x1, y1]] as [number, number][],
    });
    // Two pairs of parallel streets that leave a block of barely 1 mm² where they cross.
    const roads = [line(48.9, 5, 48.9, 75), line(51.1, 5, 51.1, 75), line(5, 38.9, 95, 38.9), line(5, 41.1, 95, 41.1)];
    const model = buildModel(wasm, { ...features, water: [], roads }, { ...options, build: 'hybrid' });
    const lattice = new wasm.CrossSection(model.sheets.at(-1)!.cuts);
    expect(lattice.windingNumber([[50, 40]])).toEqual([1]);
    expect(topOf(model.printed!)).toBeGreaterThan(2);
    const above = new wasm.Manifold(new wasm.Mesh({
      numProp: 3, vertProperties: model.printed!.positions, triVerts: model.printed!.indices,
    })).slice(1.5);
    expect(above.windingNumber([[50, 40]])).toEqual([0]);
  });

  it('exports drawings at real size', () => {
    const sheet = { level: 'roads' as const, cuts: [box(0, 0, 100, 80)], engraving: [box(1, 1, 2, 2)], pieces: 1 };
    const svg = toSvg(sheet, 100, 80);
    expect(svg).toContain('width="100mm" height="80mm" viewBox="0 0 100 80"');
    expect(svg).toContain('M0 80L0 0L100 0L100 80Z');
    const dxf = toDxf(sheet);
    expect(dxf.match(/^VERTEX$/gm)!.length).toBe(8);
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
  });
});

describe('label', () => {
  const fonts = ['latin', 'latin-ext', 'cyrillic'].map((subset) => {
    const file = readFileSync(`node_modules/@fontsource/oswald/files/oswald-${subset}-700-normal.woff`);
    return parseFont(new Uint8Array(file).buffer);
  });

  it('covers accents and falls back between font files', () => {
    expect(unsupportedCharacters('A Coruña · Łódź · Москва', fonts)).toEqual([]);
    expect(unsupportedCharacters('東京', fonts)).toEqual(['東', '京']);
    expect(shapeLabel('  ', 8, fonts)).toBeUndefined();
  });

  it('always stays inside the piece', () => {
    for (const shape of ['rectangle', 'circle'] as const) {
      for (const text of ['Lugo', 'Las Palmas de Gran Canaria']) {
        for (const [u, v] of [[0, 0], [1, 1], [0.5, 0.5], [-3, 9], [0.5, 1]]) {
          const piece = { ...options, shape };
          const label = placeLabel(shapeLabel(text, 12, fonts)!, u, v, piece, 3);
          const cornerX = Math.abs(label.x - 50) + label.width / 2;
          const cornerY = Math.abs(label.y - 40) + label.height / 2;
          const limit = 1 + 1e-6;
          if (shape === 'circle') expect(Math.hypot(cornerX / 45, cornerY / 35)).toBeLessThanOrEqual(limit);
          else expect(Math.max(cornerX / 45, cornerY / 35)).toBeLessThanOrEqual(limit);
        }
      }
    }
  });

  it('engraves the text on a plaque, even over water', () => {
    const label = placeLabel(shapeLabel('Ávila', 8, fonts)!, 0.2, 0.5, options, 0);
    const plain = buildModel(wasm, features, options);
    const model = buildModel(wasm, features, { ...options, label });
    const added = (volume(model.levels.land) - volume(plain.levels.land)) / options.landThickness;
    const plaque = label.width * label.height;
    expect(added).toBeGreaterThan(plaque * 0.4);
    expect(added).toBeLessThan(plaque * 0.9);
    expect([...Object.values(model.levels), model.printed!].every(isWatertight)).toBe(true);
  });
});

describe('geo', () => {
  it('measures and tiles an area', () => {
    const x = mercatorX(2.15);
    const y = mercatorY(41.41);
    const area = { x, y, width: mercatorX(2.2) - x, height: mercatorY(41.37) - y };
    expect(areaWidthMeters(area)).toBeCloseTo(4175, -2);
    expect(tilesFor(area).every((t) => t.z === 14)).toBe(true);
    const country = { x: 0.48, y: 0.36, width: 0.03, height: 0.03 };
    expect(tilesFor(country).length).toBeLessThanOrEqual(64);
  });

  it('simplifies lines', () => {
    expect(simplifyLine([[0, 0], [5, 0.01], [10, 0], [10, 10]], 0.05)).toEqual([[0, 0], [10, 0], [10, 10]]);
  });

  it('drops small streets as the scale shrinks', () => {
    expect([5, 20, 40, 100, 300].map((scale) => maxRoadRank('auto', scale))).toEqual([5, 4, 3, 2, 1]);
  });
});

describe('exporters', () => {
  it('writes a binary STL and a coloured 3MF', () => {
    const model = buildModel(wasm, features, options);
    const triangles = model.printed!.indices.length / 3;
    const stl = toStl(model.printed!);
    expect(stl.length).toBe(84 + triangles * 50);
    expect(new DataView(stl.buffer).getUint32(80, true)).toBe(triangles);

    const files = unzipSync(to3mf([
      { name: 'water', color: '#112233', mesh: model.levels.water },
      { name: 'land', color: '#445566', mesh: model.levels.land },
    ]));
    const xml = strFromU8(files['3D/3dmodel.model']);
    expect(xml).toContain('displaycolor="#112233FF"');
    const settings = strFromU8(files['Metadata\\model_settings.config']);
    expect([...settings.matchAll(/key="extruder" value="(\d)"/g)].map((match) => match[1])).toEqual(['1', '2']);
    expect(xml.match(/<triangle /g)!.length).toBe((model.levels.water.indices.length + model.levels.land.indices.length) / 3);
  });
});
