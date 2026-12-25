import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { buildModel } from './core/model';
import { loadFeatures } from './core/tiles';
import type { Area, CityModel, ModelOptions } from './core/types';

export interface WorkerRequest {
  area: Area;
  options: ModelOptions;
}

export type WorkerResponse =
  | { type: 'progress'; message: string }
  | { type: 'done'; model: CityModel }
  | { type: 'error'; message: string };

const post = (message: WorkerResponse, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer });

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    const [wasm, features] = await Promise.all([
      Module({ locateFile: () => wasmUrl }),
      loadFeatures(data.area, data.options.width, (done, total) =>
        post({ type: 'progress', message: `Descargando el mapa… ${done}/${total}` }),
      ),
    ]);
    wasm.setup();
    post({ type: 'progress', message: 'Construyendo el modelo 3D…' });
    const model = buildModel(wasm, features, data.options);
    const buffers = [
      ...new Set([
        ...Object.values(model.levels),
        ...model.parts.map((part) => part.mesh),
        ...(model.printed ? [model.printed] : []),
      ]),
    ].flatMap((mesh) => [mesh.positions.buffer, mesh.indices.buffer]);
    post({ type: 'done', model }, buffers);
  } catch (error) {
    console.error(error);
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
