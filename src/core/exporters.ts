import { strToU8, zipSync } from 'fflate';
import type { Line, MeshData, Sheet } from './types';

export interface ColoredPart {
  name: string;
  /** `#rrggbb` */
  color: string;
  mesh: MeshData;
}

export function toStl({ positions, indices }: MeshData): Uint8Array<ArrayBuffer> {
  const triangles = indices.length / 3;
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangles, true);
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => indices[t * 3 + k] * 3);
    const u = [0, 1, 2].map((k) => positions[b + k] - positions[a + k]);
    const v = [0, 1, 2].map((k) => positions[c + k] - positions[a + k]);
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...normal) || 1;
    let offset = 84 + t * 50;
    const write = (value: number) => {
      view.setFloat32(offset, value, true);
      offset += 4;
    };
    normal.forEach((n) => write(n / length));
    for (const vertex of [a, b, c]) for (let k = 0; k < 3; k++) write(positions[vertex + k]);
  }
  return new Uint8Array(buffer);
}

/**
 * Assigns one filament slot per part in OrcaSlicer and Bambu Studio, which ignore standard 3MF colours for this.
 * The backslash is deliberate: with a regular slash, Bambu Studio takes the file for one of its own projects and
 * skips the dialog that matches colours to the loaded filaments.
 */
const FILAMENT_SETTINGS_PATH = 'Metadata\\model_settings.config';

/** One object made of several coloured parts, so slicers keep them aligned and can assign a filament to each. */
export function to3mf(parts: ColoredPart[]): Uint8Array<ArrayBuffer> {
  const printableParts = parts.filter((part) => part.mesh.indices.length > 0);
  const materials = printableParts
    .map((part) => `<base name="${part.name}" displaycolor="${part.color.toUpperCase()}FF"/>`)
    .join('');
  const objects = printableParts
    .map((part, i) => {
      const { positions, indices } = part.mesh;
      const xml: string[] = [];
      for (let v = 0; v < positions.length; v += 3) {
        xml.push(`<vertex x="${num(positions[v])}" y="${num(positions[v + 1])}" z="${num(positions[v + 2])}"/>`);
      }
      xml.push('</vertices><triangles>');
      for (let t = 0; t < indices.length; t += 3) {
        xml.push(`<triangle v1="${indices[t]}" v2="${indices[t + 1]}" v3="${indices[t + 2]}"/>`);
      }
      return (
        `<object id="${i + 2}" name="${part.name}" type="model" pid="1" pindex="${i}">` +
        `<mesh><vertices>${xml.join('')}</triangles></mesh></object>`
      );
    })
    .join('');
  const assemblyId = printableParts.length + 2;
  const components = printableParts.map((_, i) => `<component objectid="${i + 2}"/>`).join('');

  const model =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">' +
    `<resources><basematerials id="1">${materials}</basematerials>${objects}` +
    `<object id="${assemblyId}" name="citymap" type="model"><components>${components}</components></object>` +
    `</resources><build><item objectid="${assemblyId}"/></build></model>`;

  const setting = (key: string, value: string | number) => `<metadata key="${key}" value="${value}"/>`;
  const filaments =
    `<?xml version="1.0" encoding="UTF-8"?><config><object id="${assemblyId}">${setting('name', 'citymap')}` +
    printableParts
      .map(
        (part, i) =>
          `<part id="${i + 2}" subtype="normal_part">${setting('name', part.name)}${setting('extruder', i + 1)}</part>`,
      )
      .join('') +
    '</object></config>';

  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Target="/3D/3dmodel.model" Id="rel0" ' +
        'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
        '</Relationships>',
    ),
    '3D/3dmodel.model': strToU8(model),
    [FILAMENT_SETTINGS_PATH]: strToU8(filaments),
  }) as Uint8Array<ArrayBuffer>;
}

/** Red hairlines are cuts and blue areas are engravings, the usual convention of cutting services. */
export function toSvg(sheet: Sheet, width: number, height: number): string {
  const path = (contours: Line[]) =>
    contours.map((contour) => `M${contour.map(([x, y]) => `${mm(x)} ${mm(height - y)}`).join('L')}Z`).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">` +
    `<path id="cut" fill="none" stroke="#ff0000" stroke-width="0.05" d="${path(sheet.cuts)}"/>` +
    (sheet.engraving.length ? `<path id="engrave" fill="#0000ff" d="${path(sheet.engraving)}"/>` : '') +
    '</svg>'
  );
}

/** Minimal AutoCAD R12 drawing in millimetres, with cuts and engravings on their own layers. */
export function toDxf(sheet: Sheet): string {
  const polylines = (contours: Line[], layer: string, color: number) =>
    contours.map((contour) =>
      [
        `0\nPOLYLINE\n8\n${layer}\n62\n${color}\n66\n1\n70\n1\n10\n0\n20\n0\n30\n0`,
        ...contour.map(([x, y]) => `0\nVERTEX\n8\n${layer}\n10\n${mm(x)}\n20\n${mm(y)}\n30\n0`),
        `0\nSEQEND\n8\n${layer}`,
      ].join('\n'),
    );
  return [
    '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC',
    '0\nSECTION\n2\nENTITIES',
    ...polylines(sheet.cuts, 'CUT', 1),
    ...polylines(sheet.engraving, 'ENGRAVE', 5),
    '0\nENDSEC\n0\nEOF\n',
  ].join('\n');
}

export function toZip(files: Record<string, string | Uint8Array>): Uint8Array<ArrayBuffer> {
  const entries = Object.entries(files).map(([name, data]) => [name, typeof data === 'string' ? strToU8(data) : data]);
  return zipSync(Object.fromEntries(entries)) as Uint8Array<ArrayBuffer>;
}

function mm(value: number): string {
  return String(Number(value.toFixed(3)));
}

function num(value: number): string {
  // Enough digits to never collapse two distinct 32-bit vertices.
  return String(Number(value.toPrecision(9)));
}
