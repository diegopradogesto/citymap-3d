import { Map as MapLibreMap, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { areaWidthMeters, mercatorX, mercatorY } from './core/geo';
import type { Area, BlockStyle, Build, CityModel, ModelOptions, RoadDetail, Shape } from './core/types';
import { listPieces, zipPieces, type KitPiece } from './kit';
import { createLabel, drawLabel } from './label-editor';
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

/** Centre of the label, 0..1 from the top left of the piece. */
let labelPosition = { u: 0.5, v: 1 };
let labelRequest = 0;
let generation = 0;
let preview: Preview | undefined;
let worker: Worker | undefined;
let result: { pieces: KitPiece[]; options: ModelOptions; fileName: string } | undefined;

function readOptions(): ModelOptions {
  const data = new FormData(settings);
  const number = (name: string) => Number(data.get(name));
  return {
    build: data.get('build') as Build,
    width: number('width'),
    height: number('height'),
    shape: data.get('shape') as Shape,
    frame: data.has('frame'),
    roadDetail: data.get('roadDetail') as RoadDetail,
    roadScale: number('roadScale'),
    waterThickness: number('waterThickness'),
    parkThickness: number('parkThickness'),
    roadThickness: number('roadThickness'),
    landThickness: number('landThickness'),
    parks: data.has('parks'),
    blocks: data.get('blocks') as BlockStyle,
    reliefHeight: number('reliefHeight'),
    sheetThickness: number('sheetThickness'),
  };
}

function readPalette(): Palette {
  const data = new FormData(settings);
  const color = (name: string) => String(data.get(name));
  return { water: color('waterColor'), parks: color('parksColor'), roads: color('roadsColor'), land: color('landColor') };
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

/** Shows only the settings that affect the chosen way of making the piece. */
function updateVisibility(): void {
  const { build, blocks } = readOptions();
  for (const element of settings.querySelectorAll<HTMLElement>('[data-builds]')) {
    element.hidden = !element.dataset.builds!.split(' ').includes(build);
  }
  byId('relief-height').hidden = build === 'cut' || blocks === 'flat';
}

function requestLabel(options: ModelOptions) {
  const data = new FormData(settings);
  return createLabel(String(data.get('labelText')), Number(data.get('labelSize')), labelPosition, options);
}

async function updateLabel(): Promise<void> {
  const request = ++labelRequest;
  const options = readOptions();
  if (!settings.checkValidity()) return;
  try {
    const label = await requestLabel(options);
    // A later change may have finished first.
    if (request !== labelRequest) return;
    drawLabel(byId('label'), label, options);
    byId('label-help').hidden = !label;
  } catch (error) {
    if (request !== labelRequest) return;
    drawLabel(byId('label'), undefined, options);
    setStatus((error as Error).message, true);
  }
}

function applyPalette(): void {
  const palette = readPalette();
  selection.style.setProperty('--label-land', palette.land);
  selection.style.setProperty('--label-roads', palette.roads);
  preview?.setPalette(palette);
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
  generation++;
  worker?.terminate();
  worker = undefined;
  generateButton.disabled = false;
  if (result) setStatus('Has cambiado los ajustes: vuelve a crear el modelo.');
  else setStatus('');
  result = undefined;
  downloads.hidden = true;
  showPreview(false);
}

async function generate(): Promise<void> {
  discardModel();
  const current = generation;
  const options = readOptions();
  const area = selectedArea();
  const { lat, lng } = map.getCenter();
  const fileName = `citymap_${lat.toFixed(4)}_${lng.toFixed(4)}`;
  generateButton.disabled = true;
  setStatus('Preparando…');

  try {
    options.label = await requestLabel(options);
  } catch (error) {
    if (current !== generation) return;
    generateButton.disabled = false;
    return setStatus((error as Error).message, true);
  }
  if (current !== generation) return;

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
    result = { pieces: listPieces(data.model, options, readPalette), options, fileName };
    showPreview(true);
    preview ??= new Preview(byId('preview'), readPalette());
    preview.setPalette(readPalette());
    preview.show(data.model, options.width, options.height);
    showDownloads(data.model, options);
    setStatus('Modelo listo.');
    // Brings both the 3D view and the downloads below it into sight.
    stage.scrollIntoView({ block: 'start' });
    document.querySelector('aside')!.scrollTop = 0;
  };
  job.postMessage({ area, options } satisfies WorkerRequest);
}

function colorChangeHelp({ waterThickness, parkThickness, roadThickness, parks }: ModelOptions): string {
  const mm = (z: number) => z.toLocaleString('es', { maximumFractionDigits: 1 });
  const change = (name: string, z: number) => `${Math.round(z / LAYER_HEIGHT) + 1} (${name}, desde ${mm(z)} mm)`;
  const parkTop = waterThickness + (parks ? parkThickness : 0);
  const changes = [
    ...(parks ? [change('parques', waterThickness)] : []),
    change('calles', parkTop),
    change('manzanas', parkTop + roadThickness),
  ];
  return (
    `Descarga el STL. Para imprimirlo en ${changes.length + 1} colores, usa capas de ` +
    `${mm(LAYER_HEIGHT)} mm y añade en el laminador una pausa para cambiar el filamento al empezar cada una de ` +
    `estas capas: ${changes.join('; ')}.`
  );
}

function showDownloads(model: CityModel, options: ModelOptions): void {
  const { pieces, fileName } = result!;
  byId('pieces').replaceChildren(
    ...pieces.map(({ title, detail, files }) => {
      const item = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = title;
      const description = document.createElement('p');
      description.textContent = detail[0].toUpperCase() + detail.slice(1);
      const buttons = document.createElement('div');
      buttons.className = 'row';
      for (const file of files) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = file.format;
        button.setAttribute('aria-label', `Descargar ${title} en ${file.format}`);
        button.addEventListener('click', () => download(file.data(), `${fileName}_${file.name}`, file.type));
        buttons.append(button);
      }
      item.append(name, description, buttons);
      return item;
    }),
  );
  byId('download-zip').hidden = !model.sheets.length;
  byId('single-color').hidden = options.build !== 'print';
  byId('color-change').textContent = colorChangeHelp(options);
  byId('download-help').textContent = [
    model.printed ? 'El 3MF lleva las partes separadas, para elegir el filamento de cada una. El STL es una sola pieza.' : '',
    model.sheets.length ? 'SVG y DXF son el mismo dibujo: usa el que te pida el taller. El ZIP incluye las instrucciones.' : '',
  ]
    .join(' ')
    .trim();
  downloads.hidden = false;
}

function download(data: Uint8Array<ArrayBuffer>, fileName: string, type: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.download = fileName;
  link.click();
  // Phones ask before saving, so the file must outlive the time it takes to answer.
  setTimeout(() => URL.revokeObjectURL(link.href), 300_000);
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
  if ((event.target as HTMLInputElement).type === 'color') return applyPalette();
  const position = String(new FormData(settings).get('labelPosition'));
  if (position !== 'custom') {
    const [u, v] = position.split(',').map(Number);
    labelPosition = { u, v };
  }
  discardModel();
  updateVisibility();
  layoutSelection();
  void updateLabel();
});
settings.addEventListener('submit', (event) => {
  event.preventDefault();
  void generate();
});

const labelElement = byId('label');
labelElement.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  labelElement.setPointerCapture(event.pointerId);
  const box = selection.getBoundingClientRect();
  const label = labelElement.getBoundingClientRect();
  // Keep the point that was grabbed under the pointer.
  const grabX = event.clientX - (label.left + label.width / 2);
  const grabY = event.clientY - (label.top + label.height / 2);
  discardModel();
  const move = ({ clientX, clientY }: PointerEvent) => {
    labelPosition = {
      u: (clientX - grabX - box.left - selection.clientLeft) / selection.clientWidth,
      v: (clientY - grabY - box.top - selection.clientTop) / selection.clientHeight,
    };
    (settings.elements.namedItem('labelPosition') as HTMLSelectElement).value = 'custom';
    void updateLabel();
  };
  const stop = () => {
    labelElement.removeEventListener('pointermove', move);
    labelElement.removeEventListener('pointerup', stop);
    labelElement.removeEventListener('pointercancel', stop);
  };
  labelElement.addEventListener('pointermove', move);
  labelElement.addEventListener('pointerup', stop);
  labelElement.addEventListener('pointercancel', stop);
});

byId('back').addEventListener('click', () => showPreview(false));
byId('download-zip').addEventListener('click', () => {
  if (result) download(zipPieces(result.pieces, result.options), `${result.fileName}_kit.zip`, 'application/zip');
});

map.on('move', updateScale);
map.on('movestart', () => {
  if (result || generateButton.disabled) discardModel();
});
new ResizeObserver(layoutSelection).observe(stage);
applyPalette();
updateVisibility();
void updateLabel();
