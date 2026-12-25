import { Map as MapLibreMap, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { to3mf, toStl } from './core/exporters';
import { areaWidthMeters, mercatorX, mercatorY } from './core/geo';
import type { Area, CityModel, ModelOptions, RoadDetail, Shape } from './core/types';
import { Preview, type Palette } from './preview';
import type { WorkerRequest, WorkerResponse } from './worker';

const LAYER_HEIGHT = 0.2;
const SELECTION_MARGIN = 28;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = byId('stage');
const selection = byId('selection');
const settings = byId<HTMLFormElement>('settings');
const generateButton = byId<HTMLButtonElement>('generate');
const downloads = byId('downloads');

setWorkerUrl(new URL(mapWorkerUrl, location.href).href);
const map = new MapLibreMap({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: [2.182, 41.388],
  zoom: 13,
  minZoom: 8,
  hash: true,
  // The selection is always a north-up rectangle.
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false,
  rollEnabled: false,
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

let preview: Preview | undefined;
let worker: Worker | undefined;
let result: { model: CityModel; fileName: string } | undefined;

function readOptions(): ModelOptions {
  const data = new FormData(settings);
  const number = (name: string) => Number(data.get(name));
  return {
    width: number('width'),
    height: number('height'),
    shape: data.get('shape') as Shape,
    frame: data.has('frame'),
    roadDetail: data.get('roadDetail') as RoadDetail,
    roadScale: number('roadScale'),
    waterThickness: number('waterThickness'),
    roadThickness: number('roadThickness'),
    landThickness: number('landThickness'),
  };
}

function readPalette(): Palette {
  const data = new FormData(settings);
  const color = (name: string) => String(data.get(name));
  return { water: color('waterColor'), roads: color('roadsColor'), land: color('landColor') };
}

function selectedArea(): Area {
  const canvas = map.getContainer().getBoundingClientRect();
  const box = selection.getBoundingClientRect();
  const northWest = map.unproject([box.left - canvas.left, box.top - canvas.top]);
  const southEast = map.unproject([box.right - canvas.left, box.bottom - canvas.top]);
  const x = mercatorX(northWest.lng);
  const y = mercatorY(northWest.lat);
  return { x, y, width: mercatorX(southEast.lng) - x, height: mercatorY(southEast.lat) - y };
}

function layoutSelection(): void {
  const { width, height, shape } = readOptions();
  if (width > 0 && height > 0) {
    const scale = Math.min(
      (stage.clientWidth - 2 * SELECTION_MARGIN) / width,
      (stage.clientHeight - 2 * SELECTION_MARGIN) / height,
    );
    selection.style.width = `${width * scale}px`;
    selection.style.height = `${height * scale}px`;
  }
  selection.classList.toggle('circle', shape === 'circle');
  updateScale();
}

function updateScale(): void {
  const kilometers = areaWidthMeters(selectedArea()) / 1000;
  byId('scale').textContent = `${kilometers.toLocaleString('es', { maximumSignificantDigits: 2 })} km de ancho`;
}

function setStatus(message: string, isError = false): void {
  const status = byId('status');
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function showPreview(visible: boolean): void {
  byId('preview').hidden = !visible;
  byId('back').hidden = !visible;
}

/** Cancels any running job and drops a model that no longer matches what is on screen. */
function discardModel(): void {
  worker?.terminate();
  worker = undefined;
  generateButton.disabled = false;
  if (result) setStatus('Has cambiado los ajustes: vuelve a crear el modelo.');
  else setStatus('');
  result = undefined;
  downloads.hidden = true;
  showPreview(false);
}

function generate(): void {
  discardModel();
  const options = readOptions();
  const { lat, lng } = map.getCenter();
  const fileName = `citymap_${lat.toFixed(4)}_${lng.toFixed(4)}`;
  generateButton.disabled = true;
  setStatus('Preparando…');

  const job = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker = job;
  const finish = () => {
    // A fresh worker per model also releases all the geometry memory.
    job.terminate();
    worker = undefined;
    generateButton.disabled = false;
  };
  const fail = (message: string) => {
    finish();
    setStatus(message, true);
  };
  job.onerror = () => fail('No se ha podido crear el modelo. Prueba con una zona más pequeña.');
  job.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
    if (data.type === 'progress') return setStatus(data.message);
    if (data.type === 'error') return fail(data.message);
    finish();
    result = { model: data.model, fileName };
    showPreview(true);
    preview ??= new Preview(byId('preview'), readPalette());
    preview.setPalette(readPalette());
    preview.show(data.model, options.width, options.height);
    byId('stl-help').textContent = colorChangeHelp(options);
    downloads.hidden = false;
    setStatus('Modelo listo.');
    stage.scrollIntoView({ block: 'nearest' });
  };
  job.postMessage({ area: selectedArea(), options } satisfies WorkerRequest);
}

function colorChangeHelp({ waterThickness, roadThickness }: ModelOptions): string {
  const layerAfter = (z: number) => Math.round(z / LAYER_HEIGHT) + 1;
  const mm = (z: number) => z.toLocaleString('es', { maximumFractionDigits: 1 });
  const roadTop = waterThickness + roadThickness;
  return (
    `Una sola pieza, sin soportes. Para los tres colores, imprime a ${mm(LAYER_HEIGHT)} mm por capa y añade ` +
    `en el laminador una pausa para cambiar el filamento al empezar la capa ${layerAfter(waterThickness)} ` +
    `(calles, desde ${mm(waterThickness)} mm) y la ${layerAfter(roadTop)} (manzanas, desde ${mm(roadTop)} mm).`
  );
}

function download(data: Uint8Array<ArrayBuffer>, fileName: string, type: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

async function searchPlace(query: string): Promise<void> {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({ q: query, format: 'jsonv2', limit: '1', 'accept-language': 'es' }).toString();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const [place] = await response.json();
  if (!place) return setStatus(`No he encontrado «${query}».`, true);
  // City limits are often much larger than the city itself, so centre on it instead of fitting them.
  map.jumpTo({ center: [Number(place.lon), Number(place.lat)], zoom: 13 });
}

byId('search').addEventListener('submit', async (event) => {
  event.preventDefault();
  discardModel();
  setStatus('');
  try {
    await searchPlace(byId<HTMLInputElement>('query').value);
  } catch (error) {
    console.error(error);
    setStatus('El buscador no responde. Puedes mover el mapa a mano.', true);
  }
});

settings.addEventListener('input', (event) => {
  if ((event.target as HTMLInputElement).type === 'color') return preview?.setPalette(readPalette());
  discardModel();
  layoutSelection();
});
settings.addEventListener('submit', (event) => {
  event.preventDefault();
  generate();
});

byId('back').addEventListener('click', () => showPreview(false));
byId('download-stl').addEventListener('click', () => {
  if (result) download(toStl(result.model.solid), `${result.fileName}.stl`, 'model/stl');
});
byId('download-3mf').addEventListener('click', () => {
  if (!result) return;
  const { model, fileName } = result;
  const palette = readPalette();
  const parts = (['water', 'roads', 'land'] as const).map((level) => ({
    name: level,
    color: palette[level],
    mesh: model[level],
  }));
  download(to3mf(parts), `${fileName}.3mf`, 'model/3mf');
});

map.on('move', updateScale);
map.on('movestart', () => {
  if (result || worker) discardModel();
});
new ResizeObserver(layoutSelection).observe(stage);
