import type { Font } from 'opentype.js';
import latinUrl from '@fontsource/oswald/files/oswald-latin-700-normal.woff?url';
import latinExtUrl from '@fontsource/oswald/files/oswald-latin-ext-700-normal.woff?url';
import cyrillicUrl from '@fontsource/oswald/files/oswald-cyrillic-700-normal.woff?url';
import { parseFont, placeLabel, shapeLabel, unsupportedCharacters } from './core/label';
import { frameWidth } from './core/model';
import type { Label, ModelOptions } from './core/types';

type Piece = Pick<ModelOptions, 'width' | 'height' | 'shape' | 'frame' | 'build'>;

let fontsRequest: Promise<Font[]> | undefined;
function loadFonts(): Promise<Font[]> {
  fontsRequest ??= Promise.all(
    [latinUrl, latinExtUrl, cyrillicUrl].map(async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseFont(await response.arrayBuffer());
    }),
  ).catch((cause) => {
    fontsRequest = undefined;
    throw new Error('No se ha podido cargar la tipografía del rótulo.', { cause });
  });
  return fontsRequest;
}

/** Computes the exact label that will be printed, or nothing when there is no text. */
export async function createLabel(
  text: string,
  capHeight: number,
  position: { u: number; v: number },
  piece: Piece,
): Promise<Label | undefined> {
  if (!text.trim()) return undefined;
  const fonts = await loadFonts();
  const missing = unsupportedCharacters(text, fonts);
  if (missing.length) throw new Error(`El rótulo no admite estos caracteres: ${missing.join(' ')}`);
  const shape = shapeLabel(text, capHeight, fonts);
  return shape && placeLabel(shape, position.u, position.v, piece, frameWidth(piece));
}

/** Draws the label over the selection, at the same scale and place it will have in the piece. */
export function drawLabel(element: HTMLElement, label: Label | undefined, piece: Piece): void {
  element.hidden = !label;
  if (!label) return;
  element.style.width = `${(label.width / piece.width) * 100}%`;
  element.style.height = `${(label.height / piece.height) * 100}%`;
  element.style.left = `${(label.x / piece.width) * 100}%`;
  element.style.top = `${(1 - label.y / piece.height) * 100}%`;
  const path = label.contours
    .map((contour) => `M${contour.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L')}Z`)
    .join('');
  element.innerHTML =
    `<svg viewBox="${-label.width / 2} ${-label.height / 2} ${label.width} ${label.height}">` +
    `<path d="${path}"/></svg>`;
}
