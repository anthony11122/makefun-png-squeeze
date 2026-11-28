// solve.js — a lossless PNG re-encoder for 1280x720 RGBA screenshots.
//
// decodePng(bytes) reads a PNG (bit depth 8, non-interlaced, colour types 0/2/3/4/6) into an RGBA buffer.
// squeezePng(rgba, width, height) writes the same pixels as the smallest PNG it can find among:
//   - colour forms: palette (type 3, two orderings, tRNS trimmed), grey (0), grey+alpha (4),
//     grey/RGB with a single transparent key colour (0/2 + tRNS), RGB (2), RGBA (6);
//   - filtered variants: fixed None/Sub/Up/Paeth and per-row mixes chosen by minimum sum of absolute
//     signed residuals or by fewest distinct adjacent byte pairs, screened by real zlib deflates
//     (level 6, then level 9 under the default/filtered strategies, RLE too for palette data),
//     the smallest whole file kept.
// Every choice is a function of the pixels alone: no clock, no randomness, no environment — two runs of the
// same input write byte-identical output.

import { deflateSync, inflateSync } from 'node:zlib';

// ---------------------------------------------------------------- PNG writing

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function chunk(out, at, type, data) {
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(at, data.length);
  for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
  out.set(data, at + 8);
  view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
  return at + 12 + data.length;
}

/** Assemble a PNG from an IHDR colour type, optional PLTE/tRNS payloads and one zlib stream. */
function pngOf(width, height, colourType, plte, trns, zlibStream) {
  let size = SIGNATURE.length + 25 + 12; // signature + IHDR chunk + IEND chunk
  if (plte) size += 12 + plte.length;
  if (trns) size += 12 + trns.length;
  size += 12 + zlibStream.length;
  const out = new Uint8Array(size);
  out.set(SIGNATURE, 0);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colourType;
  let at = SIGNATURE.length;
  at = chunk(out, at, 'IHDR', ihdr);
  if (plte) at = chunk(out, at, 'PLTE', plte);
  if (trns) at = chunk(out, at, 'tRNS', trns);
  at = chunk(out, at, 'IDAT', zlibStream);
  chunk(out, at, 'IEND', new Uint8Array(0));
  return out;
}

/** Bytes of PNG overhead (everything but the zlib stream) for a form. */
function overheadOf(form) {
  let size = SIGNATURE.length + 25 + 12 + 12;
  if (form.plte) size += 12 + form.plte.length;
  if (form.trns) size += 12 + form.trns.length;
  return size;
}

// ---------------------------------------------------------------- PNG reading

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode a PNG of the contest's accepted shapes into { rgba, width, height } (alpha 255 where none). */
export function decodePng(bytes) {
  if (bytes.length < 8) throw new Error('short file');
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) throw new Error('bad signature');
  let width = 0;
  let height = 0;
  let colourType = -1;
  let plte = null;
  let trns = null;
  const idat = [];
  let idatLen = 0;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const len = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const dataAt = at + 8;
    if (type === 'IHDR') {
      width = ((bytes[dataAt] << 24) | (bytes[dataAt + 1] << 16) | (bytes[dataAt + 2] << 8) | bytes[dataAt + 3]) >>> 0;
      height = ((bytes[dataAt + 4] << 24) | (bytes[dataAt + 5] << 16) | (bytes[dataAt + 6] << 8) | bytes[dataAt + 7]) >>> 0;
      if (bytes[dataAt + 8] !== 8) throw new Error('bit depth not 8');
      if (bytes[dataAt + 12] !== 0) throw new Error('interlaced');
      colourType = bytes[dataAt + 9];
    } else if (type === 'PLTE') {
      plte = bytes.subarray(dataAt, dataAt + len);
    } else if (type === 'tRNS') {
      trns = bytes.subarray(dataAt, dataAt + len);
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(dataAt, dataAt + len));
      idatLen += len;
    } else if (type === 'IEND') {
      break;
    }
    at = dataAt + len + 4;
  }
  const ch = CHANNELS[colourType];
  if (ch === undefined) throw new Error('bad colour type');
  const joined = new Uint8Array(idatLen);
  let off = 0;
  for (const part of idat) {
    joined.set(part, off);
    off += part.length;
  }
  const raw = inflateSync(joined);
  const rowBytes = width * ch;
  const samples = new Uint8Array(rowBytes * height);
  // Unfilter.
  for (let y = 0; y < height; y++) {
    const f = raw[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    const up = dst - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const v = raw[src + x];
      const left = x >= ch ? samples[dst + x - ch] : 0;
      const above = y > 0 ? samples[up + x] : 0;
      const upLeft = y > 0 && x >= ch ? samples[up + x - ch] : 0;
      let r;
      if (f === 0) r = v;
      else if (f === 1) r = v + left;
      else if (f === 2) r = v + above;
      else if (f === 3) r = v + ((left + above) >> 1);
      else r = v + paeth(left, above, upLeft);
      samples[dst + x] = r & 0xff;
    }
  }
  // Expand to RGBA.
  const rgba = new Uint8Array(width * height * 4);
  const n = width * height;
  if (colourType === 6) {
    rgba.set(samples);
  } else if (colourType === 2) {
    const key = trns && trns.length >= 6
      ? [((trns[0] << 8) | trns[1]), ((trns[2] << 8) | trns[3]), ((trns[4] << 8) | trns[5])]
      : null;
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = key && samples[s] === key[0] && samples[s + 1] === key[1] && samples[s + 2] === key[2] ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns && trns.length >= 2 ? ((trns[0] << 8) | trns[1]) : -1;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const v = samples[i];
      rgba[d] = v;
      rgba[d + 1] = v;
      rgba[d + 2] = v;
      rgba[d + 3] = v === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      const v = samples[s];
      rgba[d] = v;
      rgba[d + 1] = v;
      rgba[d + 2] = v;
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    // colour type 3
    const entries = plte.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const idx = samples[i];
      rgba[d] = plte[idx * 3];
      rgba[d + 1] = plte[idx * 3 + 1];
      rgba[d + 2] = plte[idx * 3 + 2];
      rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
      void entries;
    }
  }
  return { rgba, width, height };
}

// ---------------------------------------------------------------- Analysis

/**
 * One pass over the pixels: is every pixel grey, is every pixel opaque, the colour counts when there are at
 * most 256 colours, and the transparent-key candidate (every non-opaque pixel fully transparent and of one
 * value, which no opaque pixel shares).
 */
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let grey = true;
  let opaque = true;
  let partialAlpha = false;
  const counts = new Map();
  let many = false;
  let keyValue = -1; // RGB packed (grey: the grey value in the low byte, flagged by `grey`)
  let keyMixed = false;
  for (let d = 0; d < rgba.length; d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (r !== g || r !== b) grey = false;
    if (a !== 255) {
      opaque = false;
      if (a !== 0) partialAlpha = true;
      const v = (r << 16) | (g << 8) | b;
      if (keyValue === -1) keyValue = v;
      else if (v !== keyValue) keyMixed = true;
    }
    if (!many) {
      const word = ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
      const c = counts.get(word);
      if (c === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(word, 1);
      } else counts.set(word, c + 1);
    }
  }
  let key = null;
  if (!opaque && !partialAlpha && !keyMixed && keyValue !== -1) {
    // No opaque pixel may share the key value.
    let conflict = false;
    for (let d = 0; d < rgba.length; d += 4) {
      if (rgba[d + 3] === 255) {
        const v = (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
        if (v === keyValue) {
          conflict = true;
          break;
        }
      }
    }
    if (!conflict) key = keyValue;
  }
  void n;
  return { grey, opaque, partialAlpha, counts: many ? null : counts, key };
}

// ---------------------------------------------------------------- Colour forms

/** Samples of one colour form plus its chunks: { ct, ch, data, plte, trns }. */
function buildForms(rgba, width, height, a) {
  const forms = [];
  const n = width * height;

  if (a.counts) {
    // Palette forms, two orderings. Transparent entries first (by alpha) so tRNS stays short.
    const colours = [...a.counts.entries()].map(([word, count]) => ({
      word,
      count,
      r: (word >>> 16) & 0xff,
      g: (word >>> 8) & 0xff,
      b: word & 0xff,
      al: (word >>> 24) & 0xff,
    }));
    const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
    const orderings = [
      (x, y) => (y.count - x.count) || (x.word - y.word),
      (x, y) => (lum(x) - lum(y)) || (x.word - y.word),
    ];
    for (const by of orderings) {
      const entries = [...colours].sort((x, y) => {
        const tx = x.al === 255 ? 1 : 0;
        const ty = y.al === 255 ? 1 : 0;
        if (tx !== ty) return tx - ty;
        if (tx === 0 && x.al !== y.al) return x.al - y.al;
        return by(x, y);
      });
      const indexOf = new Map();
      entries.forEach((c, i) => indexOf.set(c.word, i));
      const data = new Uint8Array(n);
      for (let i = 0, d = 0; i < n; i++, d += 4) {
        const word = ((rgba[d + 3] << 24) | (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2]) >>> 0;
        data[i] = indexOf.get(word);
      }
      const plte = new Uint8Array(entries.length * 3);
      entries.forEach((c, i) => {
        plte[i * 3] = c.r;
        plte[i * 3 + 1] = c.g;
        plte[i * 3 + 2] = c.b;
      });
      let trns = null;
      let lastAlpha = -1;
      entries.forEach((c, i) => {
        if (c.al !== 255) lastAlpha = i;
      });
      if (lastAlpha >= 0) {
        trns = new Uint8Array(lastAlpha + 1);
        entries.forEach((c, i) => {
          if (i <= lastAlpha) trns[i] = c.al;
        });
      }
      forms.push({ ct: 3, ch: 1, data, plte, trns });
    }
  }

  if (a.grey) {
    if (a.key !== null) {
      const data = new Uint8Array(n);
      for (let i = 0, d = 0; i < n; i++, d += 4) data[i] = rgba[d];
      const kv = a.key & 0xff;
      forms.push({ ct: 0, ch: 1, data, plte: null, trns: Uint8Array.of(0, kv) });
    } else if (a.opaque) {
      const data = new Uint8Array(n);
      for (let i = 0, d = 0; i < n; i++, d += 4) data[i] = rgba[d];
      forms.push({ ct: 0, ch: 1, data, plte: null, trns: null });
    }
    if (!a.opaque && a.key === null) {
      const data = new Uint8Array(n * 2);
      for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 2) {
        data[s] = rgba[d];
        data[s + 1] = rgba[d + 3];
      }
      forms.push({ ct: 4, ch: 2, data, plte: null, trns: null });
    }
  } else if (!a.counts) {
    if (a.key !== null) {
      const data = new Uint8Array(n * 3);
      for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 3) {
        data[s] = rgba[d];
        data[s + 1] = rgba[d + 1];
        data[s + 2] = rgba[d + 2];
      }
      const r = (a.key >>> 16) & 0xff;
      const g = (a.key >>> 8) & 0xff;
      const b = a.key & 0xff;
      forms.push({ ct: 2, ch: 3, data, plte: null, trns: Uint8Array.of(0, r, 0, g, 0, b) });
    } else if (a.opaque) {
      const data = new Uint8Array(n * 3);
      for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 3) {
        data[s] = rgba[d];
        data[s + 1] = rgba[d + 1];
        data[s + 2] = rgba[d + 2];
      }
      forms.push({ ct: 2, ch: 3, data, plte: null, trns: null });
    } else {
      forms.push({ ct: 6, ch: 4, data: rgba, plte: null, trns: null });
    }
  }
  return forms;
}

// ---------------------------------------------------------------- Filtering

/** |signed byte| cost of one byte value. */
function absSigned(v) {
  return v < 128 ? v : 256 - v;
}

/** Filter one row (filter f) of `data` at row y into `out` (rowBytes long). */
function filterRowInto(data, y, rowBytes, bpp, f, out) {
  const row = y * rowBytes;
  const up = row - rowBytes;
  for (let x = 0; x < rowBytes; x++) {
    const v = data[row + x];
    const left = x >= bpp ? data[row + x - bpp] : 0;
    const above = y > 0 ? data[up + x] : 0;
    const upLeft = y > 0 && x >= bpp ? data[up + x - bpp] : 0;
    let r;
    if (f === 0) r = v;
    else if (f === 1) r = v - left;
    else if (f === 2) r = v - above;
    else if (f === 3) r = v - ((left + above) >> 1);
    else r = v - paeth(left, above, upLeft);
    out[x] = r & 0xff;
  }
}

// Stamps for counting a row's distinct adjacent byte pairs without allocating a set per row.
const PAIR_STAMPS = new Int32Array(65536);
let pairMark = 0;

/** Cost of a filtered row under `kind`: 'msad' sums |signed byte|; 'pairs' counts distinct adjacent pairs. */
function rowCost(row, kind) {
  if (kind === 'msad') {
    let cost = 0;
    for (let x = 0; x < row.length; x++) cost += absSigned(row[x]);
    return cost;
  }
  pairMark++;
  let cost = 0;
  for (let x = 0; x + 1 < row.length; x++) {
    const p = (row[x] << 8) | row[x + 1];
    if (PAIR_STAMPS[p] !== pairMark) {
      PAIR_STAMPS[p] = pairMark;
      cost++;
    }
  }
  return cost;
}

/**
 * The filtered scanlines (filter byte + row bytes per row). mode: a number fixes that filter for every row;
 * 'msad' or 'pairs' picks each row's filter by that row cost (all five filters tried per row).
 */
function filterAll(data, width, height, ch, mode) {
  const rowBytes = width * ch;
  const out = new Uint8Array((rowBytes + 1) * height);
  if (typeof mode === 'number') {
    const row = new Uint8Array(rowBytes);
    for (let y = 0; y < height; y++) {
      filterRowInto(data, y, rowBytes, ch, mode, row);
      const at = y * (rowBytes + 1);
      out[at] = mode;
      out.set(row, at + 1);
    }
    return out;
  }
  const cand = new Uint8Array(rowBytes);
  const best = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    let bestFilter = 0;
    let bestCost = Infinity;
    for (let f = 0; f < 5; f++) {
      filterRowInto(data, y, rowBytes, ch, f, cand);
      const cost = rowCost(cand, mode);
      if (cost < bestCost) {
        bestCost = cost;
        bestFilter = f;
        best.set(cand);
      }
    }
    const at = y * (rowBytes + 1);
    out[at] = bestFilter;
    out.set(best, at + 1);
  }
  return out;
}

// ---------------------------------------------------------------- The squeeze

function deflate(data, level, strategy) {
  return deflateSync(data, { level, memLevel: 9, strategy });
}

/**
 * The smallest PNG of the image that the search finds, as bytes. For each colour form the search screens
 * filtered variants with a level-6 deflate — for one-channel forms all of fixed None/Sub/Up/Paeth and the
 * MSAD and byte-pair per-row mixes, for wider forms the three that win on these screenshots (fixed None,
 * fixed Paeth, the byte-pair mix) — then re-deflates each form's best variant at level 9 under the default
 * strategy, the runner-up too when it is close, plus the filtered strategy (and RLE for palette data) on
 * the winner, and keeps the smallest whole file.
 */
export function squeezePng(rgba, width, height) {
  const a = analyse(rgba);
  const forms = buildForms(rgba, width, height, a);
  let bestForm = null;
  let bestStream = null;
  let bestTotal = Infinity;
  const consider = (form, stream) => {
    const total = overheadOf(form) + stream.length;
    if (total < bestTotal) {
      bestTotal = total;
      bestForm = form;
      bestStream = stream;
    }
  };
  for (const form of forms) {
    const variants = form.ch === 1 ? [0, 1, 2, 4, 'msad', 'pairs'] : [0, 4, 'pairs'];
    const screened = [];
    for (const mode of variants) {
      const filtered = filterAll(form.data, width, height, form.ch, mode);
      const stream = deflate(filtered, 6, 0);
      consider(form, stream);
      screened.push({ filtered, size: stream.length });
    }
    screened.sort((x, y) => x.size - y.size);
    consider(form, deflate(screened[0].filtered, 9, 0));
    if (screened.length > 1 && screened[1].size <= screened[0].size * 1.02) {
      consider(form, deflate(screened[1].filtered, 9, 0));
    }
    // Strategy trials on this form's best level-9 result are weighed by the caller-level best below.
    form.bestFiltered = screened[0].filtered;
  }
  // Filtered-strategy (and, for palette data, RLE) trials on the winning form's winning variant.
  consider(bestForm, deflate(bestForm.bestFiltered, 9, 1));
  if (bestForm.ct === 3) consider(bestForm, deflate(bestForm.bestFiltered, 9, 3));
  return pngOf(width, height, bestForm.ct, bestForm.plte, bestForm.trns, bestStream);
}
