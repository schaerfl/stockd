import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

/** The code as EAN-13 or EAN-8, or null if it is neither or the check digit is wrong. */
export function productCode(raw: string): string | null {
  let code = raw.replace(/[\s-]/g, '');
  if (/^\d{12}$/.test(code)) code = `0${code}`; // a UPC is an EAN-13 with a leading zero
  if (!/^(\d{8}|\d{13})$/.test(code) || /^0+$/.test(code)) return null;
  const sum = [...code].reduce((s, d, i) => s + Number(d) * ((code.length - i) % 2 === 0 ? 3 : 1), 0);
  return sum % 10 === 0 ? code : null;
}

const GRAMS_OR_ML: Record<string, [kind: 'g' | 'ml', factor: number]> = {
  g: ['g', 1], kg: ['g', 1000], ml: ['ml', 1], cl: ['ml', 10], dl: ['ml', 100], l: ['ml', 1000],
};

/** Stock in one of these units is weighed or measured, so a pack of it is not "one". */
export const isMeasured = (unit?: string | null): boolean => !!unit && Object.hasOwn(GRAMS_OR_ML, unit.toLowerCase());

/** What a pack labelled "500 g" or "6 x 1,5 l" adds to stock kept in `unit`; null if the label does not say. */
export function packSize(label: string, unit: string): number | null {
  const m = label.match(/(?:(\d+)\s*[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(kg|g|ml|cl|dl|l)\b/i);
  const to = GRAMS_OR_ML[unit.toLowerCase()];
  if (!m || !to) return null;
  const [kind, factor] = GRAMS_OR_ML[m[3].toLowerCase()];
  if (kind !== to[0]) return null;
  return Math.round((Number(m[1] ?? 1) * Number(m[2].replace(',', '.')) * factor) / to[1] * 100) / 100 || null;
}

type Frame = Pick<ImageData, 'data' | 'width' | 'height'>;
export type FrameReader = (frame: ImageData) => Promise<string | null>;

const ROWS = 6; // averaged into one
const BLOCK = 16; // pixels
const REACH = 4; // blocks to each side
const FLAT = 24; // less contrast than this is no barcode

/**
 * The picture in black and white, ready for the reader. Its own ways to tell
 * black from white give up on a little blur or noise, which is what a phone
 * delivers in a dim kitchen. Bars run downwards, so averaging rows removes the
 * noise and keeps them; the middle between the darkest and the brightest spot
 * nearby is where a blurred edge really is.
 */
export function clarify({ data, width, height }: Frame): Frame {
  const h = Math.floor(height / ROWS);
  const blocks = Math.ceil(width / BLOCK);
  const out = new Uint8ClampedArray(width * h * 4).fill(255);
  const line = new Float32Array(width);
  const dark = new Float32Array(blocks);
  const bright = new Float32Array(blocks);
  for (let y = 0; y < h; y++) {
    dark.fill(255);
    bright.fill(0);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let r = 0; r < ROWS; r++) {
        const i = ((y * ROWS + r) * width + x) * 4;
        sum += data[i] + data[i + 1] * 2 + data[i + 2];
      }
      const v = (line[x] = sum / (ROWS * 4));
      const b = Math.floor(x / BLOCK);
      if (v < dark[b]) dark[b] = v;
      if (v > bright[b]) bright[b] = v;
    }
    for (let b = 0; b < blocks; b++) {
      let lo = 255;
      let hi = 0;
      for (let n = Math.max(0, b - REACH); n <= Math.min(blocks - 1, b + REACH); n++) {
        lo = Math.min(lo, dark[n]);
        hi = Math.max(hi, bright[n]);
      }
      if (hi - lo < FLAT) continue;
      for (let x = b * BLOCK; x < Math.min(width, (b + 1) * BLOCK); x++) {
        if (line[x] > (lo + hi) / 2) continue;
        const o = (y * width + x) * 4;
        out[o] = out[o + 1] = out[o + 2] = 0;
      }
    }
  }
  return { data: out, width, height: h };
}

// The same object every time: with new overrides the reader is loaded again.
const overrides = { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) };

/**
 * Loads the barcode reader (~1 MB, once). It is used even where the browser has
 * a BarcodeDetector of its own: iPhones have none, and this way every phone
 * reads the same.
 */
export async function loadReader(): Promise<FrameReader> {
  const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader');
  await prepareZXingModule({ overrides, fireImmediately: true });
  const read = async (frame: Frame, binarizer: 'FixedThreshold' | 'LocalAverage') => {
    const found = await readBarcodes(frame as ImageData, { formats: ['EAN13', 'EAN8', 'UPCA'], tryHarder: true, maxNumberOfSymbols: 1, binarizer });
    return found[0]?.isValid ? productCode(found[0].text) : null;
  };
  // The picture as it is comes second, for a barcode that lies on its side.
  return async (frame) => (await read(clarify(frame), 'FixedThreshold')) ?? read(frame, 'LocalAverage');
}
