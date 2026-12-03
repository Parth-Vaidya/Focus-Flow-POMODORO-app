import { app, nativeImage, NativeImage } from 'electron';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([len, typeAndData, crc]);
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

function smoothCoverage(dist: number, halfWidth: number, feather: number): number {
  const edge = dist - halfWidth;
  if (edge <= -feather) return 1;
  if (edge >= feather) return 0;
  return 0.5 - edge / (2 * feather);
}

/**
 * Generates an anti-aliased RGBA PNG matching FocusFlow's violet clock icon (public/icon.svg)
 * so the Windows system tray and taskbar always render cleanly in both dev and packaged builds.
 */
function renderFocusFlowPng(size: number): Buffer {
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);
  const pxScale = 24 / size;
  const feather = pxScale * 0.75;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // PNG filter: None
    const ny = ((y + 0.5) / size) * 24;

    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 24;
      const distCenter = Math.hypot(nx - 12, ny - 12);

      // Subtle dark circular backdrop (#13131b) for contrast on both light and dark taskbars
      const bgAlpha = smoothCoverage(distCenter, 10.6, feather) * 0.94;
      let r = 19;
      let g = 19;
      let b = 27;
      let a = bgAlpha;

      // FocusFlow violet outer ring (#a855f7)
      const ringDist = Math.abs(distCenter - 9.4);
      const ringAlpha = smoothCoverage(ringDist, 1.35, feather);
      if (ringAlpha > 0) {
        const outA = ringAlpha + a * (1 - ringAlpha);
        if (outA > 0) {
          r = (168 * ringAlpha + r * a * (1 - ringAlpha)) / outA;
          g = (85 * ringAlpha + g * a * (1 - ringAlpha)) / outA;
          b = (247 * ringAlpha + b * a * (1 - ringAlpha)) / outA;
          a = outA;
        }
      }

      // Clock hands (#e9d5ff): 12 -> 6 and 12 -> (16, 14)
      const handDist = Math.min(
        distanceToSegment(nx, ny, 12, 12, 12, 6.2),
        distanceToSegment(nx, ny, 12, 12, 16.0, 14.0)
      );
      const handAlpha = smoothCoverage(handDist, 1.2, feather);
      if (handAlpha > 0) {
        const outA = handAlpha + a * (1 - handAlpha);
        if (outA > 0) {
          r = (233 * handAlpha + r * a * (1 - handAlpha)) / outA;
          g = (213 * handAlpha + g * a * (1 - handAlpha)) / outA;
          b = (255 * handAlpha + b * a * (1 - handAlpha)) / outA;
          a = outA;
        }
      }

      const idx = rowOffset + 1 + x * 4;
      raw[idx] = Math.round(Math.max(0, Math.min(255, r)));
      raw[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
      raw[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
      raw[idx + 3] = Math.round(Math.max(0, Math.min(255, a * 255)));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

let cachedAppIcon: NativeImage | null = null;

/**
 * Resolves the FocusFlow bitmap icon (.ico / .png) across packaged resources and development paths,
 * falling back to an in-memory multi-resolution PNG matching public/icon.svg so Windows Tray & Window icons never render blank.
 */
export function getFocusFlowIcon(): NativeImage {
  if (cachedAppIcon && !cachedAppIcon.isEmpty()) {
    return cachedAppIcon;
  }

  const appPath = app.getAppPath();
  const candidates: string[] = [];

  if (process.resourcesPath) {
    candidates.push(
      path.join(process.resourcesPath, 'icon.ico'),
      path.join(process.resourcesPath, 'icon.png'),
      path.join(process.resourcesPath, 'assets', 'icon.ico'),
      path.join(process.resourcesPath, 'assets', 'icon.png')
    );
  }

  candidates.push(
    path.join(appPath, 'assets', 'icon.ico'),
    path.join(appPath, 'assets', 'icon.png'),
    path.join(appPath, 'public', 'icon.png'),
    path.join(appPath, 'dist', 'icon.png'),
    path.resolve(__dirname, '../../assets/icon.ico'),
    path.resolve(__dirname, '../../assets/icon.png'),
    path.resolve(__dirname, '../../public/icon.png')
  );

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const img = nativeImage.createFromPath(filePath);
        if (!img.isEmpty()) {
          cachedAppIcon = img;
          return cachedAppIcon;
        }
      }
    } catch {}
  }

  // Synthesize crisp 16x16 & 32x32 PNG representations of FocusFlow's violet clock icon
  try {
    const png16 = renderFocusFlowPng(16);
    const png32 = renderFocusFlowPng(32);

    const multiRes = nativeImage.createEmpty();
    multiRes.addRepresentation({ scaleFactor: 1.0, buffer: png16 });
    multiRes.addRepresentation({ scaleFactor: 2.0, buffer: png32 });

    if (!multiRes.isEmpty()) {
      cachedAppIcon = multiRes;
      return cachedAppIcon;
    }

    const fallback = nativeImage.createFromBuffer(png32);
    if (!fallback.isEmpty()) {
      cachedAppIcon = fallback;
      return cachedAppIcon;
    }
  } catch (err) {
    console.warn('Failed to render FocusFlow fallback icon:', err);
  }

  cachedAppIcon = nativeImage.createEmpty();
  return cachedAppIcon;
}
