import { to3mf, toDxf, toStl, toSvg, toZip } from './core/exporters';
import type { CityModel, Level, ModelOptions, PrintedPart } from './core/types';
import type { Palette } from './preview';

type Bytes = Uint8Array<ArrayBuffer>;

export interface KitFile {
  /** Shown on the button: `3MF`, `STL`, `SVG` or `DXF`. */
  format: string;
  name: string;
  type: string;
  /** Built on demand, so that colours are the ones chosen when downloading. */
  data: () => Bytes;
}

export interface KitPiece {
  title: string;
  detail: string;
  files: KitFile[];
}

const LEVEL_NAMES: Record<Level | 'base', string> = {
  water: 'Agua',
  parks: 'Parques',
  roads: 'Calles',
  land: 'Manzanas',
  base: 'Base',
};

/** Everything that has to be printed or cut, bottom to top. */
export function listPieces(model: CityModel, options: ModelOptions, palette: () => Palette): KitPiece[] {
  const pieces: KitPiece[] = [];
  const addPrinted = (title: string, name: string) => {
    const { printed, parts } = model;
    if (!printed) return;
    pieces.push({
      title,
      detail: `impresión 3D, sin soportes; partes: ${parts.map((part) => LEVEL_NAMES[part.kind].toLowerCase()).join(', ')}`,
      files: [
        {
          format: '3MF',
          name: `${name}.3mf`,
          type: 'model/3mf',
          data: () => to3mf(parts.map((part) => coloredPart(part, palette()))),
        },
        { format: 'STL', name: `${name}.stl`, type: 'model/stl', data: () => toStl(printed) },
      ],
    });
  };

  if (!model.sheets.length) addPrinted('Modelo completo', 'modelo');
  for (const sheet of model.sheets) {
    // The street lattice always goes last, dropped over the blocks.
    if (sheet.level === 'roads') addPrinted(LEVEL_NAMES.land, `${pieces.length + 1}-manzanas-imprimir`);
    const title = LEVEL_NAMES[sheet.level];
    const name = `${pieces.length + 1}-${title.toLowerCase()}-cortar`;
    const loose = sheet.pieces === 1 ? 'una sola pieza' : `${sheet.pieces} piezas`;
    pieces.push({
      title,
      detail: `lámina de ${options.sheetThickness.toLocaleString('es')} mm, ${loose}`,
      files: [
        {
          format: 'SVG',
          name: `${name}.svg`,
          type: 'image/svg+xml',
          data: () => encode(toSvg(sheet, options.width, options.height)),
        },
        { format: 'DXF', name: `${name}.dxf`, type: 'image/vnd.dxf', data: () => encode(toDxf(sheet)) },
      ],
    });
  }
  return pieces;
}

/** All the files together with the instructions to order, print and assemble the piece. */
export function zipPieces(pieces: KitPiece[], options: ModelOptions): Bytes {
  const files: Record<string, string | Uint8Array> = {};
  for (const file of pieces.flatMap((piece) => piece.files)) files[file.name] = file.data();
  files['LEEME.txt'] = [
    `CITYMAP: ${options.width} x ${options.height} mm`,
    '',
    'MONTAJE, DE ABAJO ARRIBA',
    ...pieces.map((piece, i) => `${i + 1}. ${piece.title}: ${piece.detail}.`),
    '',
    'PARA IMPRIMIR',
    '- El 3MF lleva las partes separadas para darle un filamento a cada una. El STL es una sola pieza.',
    '',
    'PARA QUIEN CORTA',
    '- SVG y DXF contienen lo mismo, en milímetros y a escala 1:1.',
    '- Rojo (capa CUT): cortar. Azul (capa ENGRAVE): grabar, sin atravesar.',
    '- Los dibujos no compensan el ancho del corte.',
    `- Material previsto: ${options.sheetThickness.toLocaleString('es')} mm.`,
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

function coloredPart({ kind, mesh }: PrintedPart, palette: Palette) {
  // The base shows through the gaps between streets, so it takes their colour.
  return { name: LEVEL_NAMES[kind], color: palette[kind === 'base' ? 'roads' : kind], mesh };
}

function encode(text: string): Bytes {
  return new TextEncoder().encode(text) as Bytes;
}
