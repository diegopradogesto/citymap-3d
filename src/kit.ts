import { toDxf, toStl, toSvg, toZip } from './core/exporters';
import type { CityModel, Level, ModelOptions } from './core/types';

const SHEET_NAMES: Record<Level, string> = { water: 'agua', parks: 'parques', land: 'manzanas', roads: 'calles' };

/** Everything needed to order the cut sheets, print the blocks and put the piece together. */
export function createKit(model: CityModel, options: ModelOptions): Uint8Array<ArrayBuffer> {
  const files: Record<string, string | Uint8Array> = {};
  const steps: string[] = [];
  const add = (name: string, detail: string) => steps.push(`${steps.length + 1}. ${name}: ${detail}`);

  const addPrinted = () => {
    if (!model.printed) return;
    files[`${steps.length + 1}-manzanas-imprimir.stl`] = toStl(model.printed);
    add('Manzanas', 'pieza impresa en 3D, sin soportes.');
  };
  for (const sheet of model.sheets) {
    // The street lattice always goes last, dropped over the blocks.
    if (sheet.level === 'roads') addPrinted();
    const name = SHEET_NAMES[sheet.level];
    const path = `${steps.length + 1}-${name}-cortar`;
    files[`${path}.svg`] = toSvg(sheet, options.width, options.height);
    files[`${path}.dxf`] = toDxf(sheet);
    const pieces = sheet.pieces === 1 ? 'una sola pieza' : `${sheet.pieces} piezas sueltas, coloca las pequeñas a mano`;
    add(name[0].toUpperCase() + name.slice(1), `lámina de ${options.sheetThickness} mm, ${pieces}.`);
  }

  files['LEEME.txt'] = [
    `CITYMAP: ${options.width} x ${options.height} mm`,
    '',
    'MONTAJE, DE ABAJO ARRIBA',
    ...steps,
    '',
    'PARA QUIEN CORTA',
    '- SVG y DXF contienen lo mismo, en milímetros y a escala 1:1.',
    '- Rojo (capa CUT): cortar. Azul (capa ENGRAVE): grabar, sin atravesar.',
    '- Los dibujos no compensan el ancho del corte.',
    `- Material previsto: ${options.sheetThickness} mm.`,
    '',
    'MARCO',
    '- El borde de 5 mm de todas las piezas queda tapado por el marco.',
    '- Usa un marco con fondo, de tipo caja, y comprueba que cabe el grosor total.',
    '',
    'Antes de encargarlo todo, corta e imprime una prueba pequeña para comprobar el encaje.',
    'Datos del mapa: colaboradores de OpenStreetMap (ODbL).',
    '',
  ].join('\r\n');
  return toZip(files);
}
