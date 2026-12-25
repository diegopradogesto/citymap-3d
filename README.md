# Citymap

Encuadra una zona del mapa y descarga un relieve listo para imprimir en 3D: agua abajo, luego parques y calles, y manzanas arriba. También prepara láminas para cortar y montarlo en un marco de madera.

Es la versión para impresora 3D de los mapas de madera cortados a láser: en lugar de sacar capturas y vectorizarlas en Inkscape, usa directamente los datos vectoriales de OpenStreetMap.

## Uso

```sh
npm install
npm run dev
```

1. Busca un lugar o mueve el mapa hasta encuadrar lo que quieras.
2. Si quieres, escribe un rótulo y elige su zona, o arrástralo sobre el mapa. Queda grabado en una placa.
3. Elige cómo lo vas a hacer (ver abajo) y si las manzanas van lisas, con relieve o como edificios.
4. Pulsa **Crear modelo 3D**.
5. Descarga el resultado.

### Todo impreso en 3D

- **3MF:** agua, parques, calles y manzanas son partes separadas y alineadas, para darle a cada una un filamento de la impresora. Son 4 colores como máximo.
- **STL:** una sola pieza, sin soportes. Como cada color ocupa sus propias capas, se imprime a varios colores con cualquier impresora pausando para cambiar el filamento. La app indica en qué capas.

### Láminas cortadas

Cada lámina se descarga en SVG o DXF a escala real, y las manzanas impresas en 3MF o STL. El ZIP lo reúne todo con las instrucciones de montaje. De abajo arriba: agua, parques, manzanas y calles. Las calles forman una rejilla que cae entre las manzanas, para no tener que colocarlas una a una.

- **Láminas cortadas y manzanas en 3D:** deja 0,15 mm de holgura por lado entre calles y manzanas.
- **Todo en láminas cortadas:** las manzanas son una lámina lisa más.

Las tiras de calle miden al menos 1,2 mm, así que se dibujan menos calles que en la versión impresa. El borde de 5 mm queda bajo el marco. Los dibujos no compensan el ancho del corte.

El tamaño inicial es de 150 × 150 mm; ajústalo a tu cama.

## Cómo funciona

Todo ocurre en el navegador, sin servidor propio ni claves:

- `src/core/tiles.ts` descarga las teselas vectoriales de [OpenFreeMap](https://openfreemap.org) y extrae agua, parques, calles y edificios.
- `src/core/model.ts` da grosor a las calles según su importancia, elimina lo que una boquilla de 0,4 mm no puede imprimir y extruye los niveles con [Manifold](https://github.com/elalish/manifold).
- `src/core/exporters.ts` escribe STL, 3MF, SVG y DXF, y `src/kit.ts` reúne el kit de láminas.

El buscador usa [Nominatim](https://nominatim.org), pensado para un uso personal moderado.

## Publicar y despublicar

El flujo `Publish to GitHub Pages` publica la web solo cuando lo lanzas a mano, así que un cambio en el código nunca la vuelve a publicar por su cuenta.

- **Preparar (una vez):** en *Settings → Pages*, elige *GitHub Actions* como *Source*. Con una cuenta gratuita, el repositorio tiene que ser público.
- **Publicar o actualizar:** *Actions → Publish to GitHub Pages → Run workflow*.
- **Despublicar:** en *Settings → Pages*, abre el menú junto a la dirección de la web y elige *Unpublish site*. El código no se toca y puedes volver a publicar cuando quieras.

La web publicada es visible para cualquiera que tenga la dirección.

## Desarrollo

`npm test` ejecuta las pruebas y `npm run build` genera en `dist/` una web estática que se puede publicar en cualquier alojamiento.

Datos del mapa © colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL). Si publicas o vendes las piezas, incluye esa atribución.
