# Citymap

Encuadra una zona del mapa y descarga un relieve listo para imprimir en 3D: agua abajo, calles en medio y manzanas arriba.

Es la versión para impresora 3D de los mapas de madera cortados a láser: en lugar de sacar capturas y vectorizarlas en Inkscape, usa directamente los datos vectoriales de OpenStreetMap.

## Uso

```sh
npm install
npm run dev
```

1. Busca un lugar o mueve el mapa hasta encuadrar lo que quieras.
2. Si quieres, escribe un rótulo y elige su zona, o arrástralo sobre el mapa. Queda grabado en una placa.
3. Pulsa **Crear modelo 3D**.
4. Descarga el archivo:
   - **STL**: una sola pieza, sin soportes. Como cada color ocupa sus propias capas, se imprime en tres colores con cualquier impresora pausando dos veces para cambiar el filamento. La app indica en qué capas.
   - **3MF multicolor**: tres partes alineadas, para impresoras con cambio automático de filamento.

El tamaño inicial es de 150 × 150 mm; ajústalo a tu cama.

## Cómo funciona

Todo ocurre en el navegador, sin servidor propio ni claves:

- `src/core/tiles.ts` descarga las teselas vectoriales de [OpenFreeMap](https://openfreemap.org) y extrae agua y calles.
- `src/core/model.ts` da grosor a las calles según su importancia, elimina lo que una boquilla de 0,4 mm no puede imprimir y extruye los tres niveles con [Manifold](https://github.com/elalish/manifold).
- `src/core/exporters.ts` escribe el STL y el 3MF.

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
