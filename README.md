# MetaDataChanger

Cambia la **fecha, la ubicación y el dispositivo** de tus fotos y vídeos desde el navegador y descarga el archivo editado al momento. Funciona en el móvil y en el ordenador.

**Web:** https://cieldev.github.io/MetaDataChanger/

## Qué hace

- **Privado:** los archivos no salen de tu dispositivo. Todo se hace en el navegador, sin subir nada a ningún servidor.
- **Valores por defecto:**
  - Fecha: **2 días antes** de la fecha original de cada archivo.
  - Ubicación: **Calle de Nicasio Gallego, 12 (Chamberí, Madrid)**, variando un poco el punto en cada archivo.
  - Dispositivo: **Apple iPhone 15 Pro**.
- **Formatos:** JPEG, HEIC/HEIF, AVIF, PNG, WebP, MOV, MP4, M4V y 3GP. Otras imágenes que el navegador pueda abrir (GIF, BMP…) se convierten a JPEG.
- **Sin pérdida de calidad:** solo se cambian los metadatos. La imagen y el vídeo/audio quedan idénticos, sin recomprimir.
- **Vídeos grandes:** solo se lee la cabecera del vídeo, así que también funciona con vídeos pesados en el móvil.
- **Opciones:**
  - Mover la fecha original o poner una fecha exacta, y cambiar la fecha de un archivo concreto.
  - Elegir otra ciudad, poner coordenadas a mano o quitar el GPS.
  - Elegir otro móvil o escribir marca y modelo.
- **Limpieza:** borra fechas, lugares y datos de cámara antiguos de XMP, IPTC y comentarios, y deja el resto (por ejemplo, la información HDR del iPhone).
- **Descarga:** archivo por archivo o todos en un ZIP. En el móvil también puedes guardarlos directamente en Fotos con "Guardar / Compartir".

## Probarlo en local

Es una web estática, no hace falta compilar nada:

```bash
npm start        # abre la carpeta en http://localhost:8080
npm test         # ejecuta los tests (Node 20+)
```

## Licencia

MIT
