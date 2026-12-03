# MetaDataChanger

Change the **date, location and camera** of your photos and videos right in your browser, then download the edited file straight away. Works on phones and computers.

**Live site:** https://cieldev.github.io/MetaDataChanger/

## Features

- **Private:** files never leave your device. Everything runs locally in JavaScript, with no uploads and no server.
- **Smart defaults:** each file gets a date **2 days before its original capture date**, the location **Madrid, Spain**, and the device **Apple iPhone 12**.
- **Formats:** JPEG, HEIC/HEIF, AVIF, PNG, WebP, MOV, MP4, M4V and 3GP. Other images your browser can open, such as GIF or BMP, are converted to JPEG.
- **Lossless:** only the metadata is rewritten. Image pixels and video/audio streams stay byte-for-byte identical, and there's no re-encoding.
- **Video friendly:** only the video header is read into memory, so large videos also work on phones.
- **Full control:**
  - Shift the date, or set an exact date.
  - Override the date for each file.
  - Pick a city or enter custom coordinates, with a time zone.
  - Remove GPS entirely if you want.
  - Choose a device preset or a custom make and model.
- **Cleans leftovers:** old dates, places and camera info are removed from XMP, IPTC and comments, while unrelated data is kept (for example iPhone HDR gain-map info).
- **Easy export:**
  - Download each file on its own, or all of them as a ZIP. The ZIP entries carry the new date.
  - On phones you can also *Save / Share* straight to Photos.

### What gets written

| | Photos (EXIF) | Videos (QuickTime) |
|---|---|---|
| Date | DateTimeOriginal, CreateDate, ModifyDate, OffsetTime*, GPS date/time | mvhd/tkhd/mdhd times, `com.apple.quicktime.creationdate`, `©day` |
| Location | GPS latitude/longitude/altitude | `com.apple.quicktime.location.ISO6709`, `©xyz` |
| Device | Make, Model, Software, Lens info, focal length, aperture | `com.apple.quicktime.make/model/software`, `©mak/©mod/©swr` |

## Run locally

It's a static site with no build step:

```bash
npm start        # serves the folder on http://localhost:8080
npm test         # runs the test suite (Node 20+)
```

## Project layout

```
index.html, css/style.css    UI
js/app.js                    UI logic
js/lib/                      metadata engine (no dependencies)
  exif.js                    EXIF/TIFF reader & writer
  jpeg.js png.js webp.js     image containers
  heif.js                    HEIC / AVIF
  mp4.js bmff.js             MP4 / MOV
  xmp.js                     XMP cleaner
  zip.js                     ZIP export
tests/                       Node tests + small fixtures
```

## License

MIT
