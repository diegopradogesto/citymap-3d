import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { areaWidthMeters, tilesFor, type TileId } from './geo';
import type { Area, Line, MapFeatures, Point } from './types';

const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const PARALLEL_DOWNLOADS = 8;
const PARK_KINDS = new Set(['park', 'garden', 'recreation_ground', 'village_green', 'golf_course']);

/** Downloads OpenStreetMap data (OpenMapTiles schema) for an area, projected to a piece `widthMm` wide. */
export async function loadFeatures(
  area: Area,
  widthMm: number,
  onProgress: (done: number, total: number) => void,
): Promise<MapFeatures> {
  const tileJson = await (await fetchOk(TILEJSON_URL)).json();
  const template: string = tileJson.tiles[0];
  const tiles = tilesFor(area);
  const features: MapFeatures = {
    water: [],
    waterways: [],
    roads: [],
    parks: [],
    buildings: [],
    metersPerMm: areaWidthMeters(area) / widthMm,
  };

  let next = 0;
  let done = 0;
  onProgress(0, tiles.length);
  const download = async () => {
    while (next < tiles.length) {
      const tile = tiles[next++];
      const data = await fetchTile(template, tile);
      if (data.byteLength) decodeTile(data, tile, area, widthMm, features);
      onProgress(++done, tiles.length);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, download));
  return features;
}

async function fetchTile(template: string, { z, x, y }: TileId): Promise<ArrayBuffer> {
  const n = 2 ** z;
  const url = template
    .replace('{z}', String(z))
    .replace('{x}', String(((x % n) + n) % n))
    .replace('{y}', String(y));
  return (await fetchOk(url)).arrayBuffer();
}

async function fetchOk(url: string, attempts = 3): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      throw new Error(`HTTP ${response.status}`);
    } catch (cause) {
      if (attempt === attempts) {
        throw new Error('No se han podido descargar los datos del mapa. Comprueba la conexión.', { cause });
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
}

export function decodeTile(
  data: ArrayBuffer | Uint8Array,
  tile: TileId,
  area: Area,
  widthMm: number,
  out: MapFeatures,
): void {
  const { layers } = new VectorTile(new PbfReader(data));
  const n = 2 ** tile.z;
  const scale = widthMm / area.width;
  const heightMm = area.height * scale;

  const read = (layerName: string, visit: (feature: VectorTileFeature, lines: Line[]) => void) => {
    const layer = layers[layerName];
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      // Whatever runs through a tunnel is not visible from above.
      if (feature.properties.brunnel === 'tunnel') continue;
      const lines = feature.loadGeometry().map((ring) =>
        ring.map((p): Point => [
          ((tile.x + p.x / feature.extent) / n - area.x) * scale,
          // Tiles grow southwards; the model grows northwards.
          heightMm - ((tile.y + p.y / feature.extent) / n - area.y) * scale,
        ]),
      );
      visit(feature, lines);
    }
  };

  read('water', (feature, rings) => {
    if (feature.type === 3 && feature.properties.class !== 'swimming_pool') out.water.push(...rings);
  });
  read('waterway', (feature, lines) => {
    const kind = feature.properties.class;
    if (feature.type === 2 && (kind === 'river' || kind === 'canal')) out.waterways.push(...lines);
  });
  read('landcover', (feature, rings) => {
    const { class: cover, subclass } = feature.properties;
    if (feature.type === 3 && (cover === 'wood' || PARK_KINDS.has(String(subclass)))) out.parks.push(...rings);
  });
  read('building', (feature, rings) => {
    const height = Number(feature.properties.render_height);
    // Hidden outlines are already described by their more detailed parts.
    if (feature.type === 3 && height > 0 && !feature.properties.hide_3d) out.buildings.push({ height, rings });
  });
  read('transportation', (feature, lines) => {
    if (feature.type !== 2) return;
    const { class: roadClass, subclass, ramp } = feature.properties;
    // Pedestrian streets are filed under paths, together with trails and stairs.
    const kind = roadClass === 'path' && subclass === 'pedestrian' ? 'pedestrian' : String(roadClass);
    for (const line of lines) out.roads.push({ kind, ramp: Boolean(ramp), line });
  });
}
