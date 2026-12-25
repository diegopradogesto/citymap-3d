import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { to3mf, toStl } from '../src/core/exporters';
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
  width: 100,
  height: 80,
  shape: 'rectangle',
  frame: false,
  roadDetail: 'auto',
  roadScale: 1,
  waterThickness: 1.6,
  roadThickness: 0.8,
  landThickness: 1.2,
};

/** A river across the plate (clockwise ring) and an avenue bridging it. */
const features: MapFeatures = {
  water: [[[-5, 30], [-5, 50], [105, 50], [105, 30]]],
  waterways: [],
  roads: [{ kind: 'primary', ramp: false, line: [[50, -5], [50, 85]] }],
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
    expect(volume(model.water)).toBeCloseTo(100 * 80 * 1.6, 0);
    expect(volume(model.roads)).toBeCloseTo((dry + roadWidth * 20) * 0.8, 0);
    expect(volume(model.land)).toBeCloseTo((dry - roadWidth * 60) * 1.2, 0);
    expect(volume(model.solid)).toBeCloseTo(
      volume(model.water) + volume(model.roads) + volume(model.land), 0);
    expect(Object.values(model).every(isWatertight)).toBe(true);
  });

  it('keeps the frame free of streets and water', () => {
    const plain = buildModel(wasm, features, options);
    const framed = buildModel(wasm, features, { ...options, frame: true });
    expect(volume(framed.land)).toBeGreaterThan(volume(plain.land));
    expect(isWatertight(framed.solid)).toBe(true);
  });

  it('cuts round pieces and drops slivers thinner than the nozzle', () => {
    const parallel = [20, 20.9].map((x) => ({
      kind: 'minor', ramp: false, line: [[x, -5], [x, 85]] as [number, number][],
    }));
    const model = buildModel(wasm, { ...features, water: [], roads: parallel }, { ...options, shape: 'circle' });
    const ellipse = Math.PI * 50 * 40;
    expect(volume(model.water) / 1.6 / ellipse).toBeCloseTo(1, 2);
    // Two 0.55 mm streets plus the 0.35 mm wall between them.
    const chord = 80 * Math.sqrt(1 - ((50 - 20.45) / 50) ** 2);
    expect(ellipse - volume(model.land) / 1.2).toBeGreaterThan(1.4 * chord);
  });

  it('copes with areas that are all water or all land', () => {
    const empty = { ...features, roads: [], water: [] };
    expect(volume(buildModel(wasm, empty, options).land)).toBeCloseTo(8000 * 1.2, 0);
    const sea = { ...empty, water: [[[-5, -5], [105, -5], [105, 85], [-5, 85]]] as MapFeatures['water'] };
    const model = buildModel(wasm, sea, options);
    expect(model.land.indices.length).toBe(0);
    expect(volume(model.solid)).toBeCloseTo(8000 * 1.6, 0);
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
          const piece = { ...options, shape, frame: true };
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
    const label = placeLabel(shapeLabel('Ávila', 8, fonts)!, 0.2, 0.5, options, 3);
    const plain = buildModel(wasm, features, options);
    const model = buildModel(wasm, features, { ...options, label });
    const added = (volume(model.land) - volume(plain.land)) / options.landThickness;
    const plaque = label.width * label.height;
    expect(added).toBeGreaterThan(plaque * 0.4);
    expect(added).toBeLessThan(plaque * 0.9);
    expect(Object.values(model).every(isWatertight)).toBe(true);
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
    const triangles = model.solid.indices.length / 3;
    const stl = toStl(model.solid);
    expect(stl.length).toBe(84 + triangles * 50);
    expect(new DataView(stl.buffer).getUint32(80, true)).toBe(triangles);

    const files = unzipSync(to3mf([
      { name: 'water', color: '#112233', mesh: model.water },
      { name: 'land', color: '#445566', mesh: model.land },
    ]));
    const xml = strFromU8(files['3D/3dmodel.model']);
    expect(xml).toContain('displaycolor="#112233FF"');
    expect(xml.match(/<triangle /g)!.length).toBe((model.water.indices.length + model.land.indices.length) / 3);
  });
});
