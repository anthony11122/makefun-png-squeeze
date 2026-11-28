// Entry for make.fun's "Squeeze screenshots into the smallest PNG" (png-squeeze-01-run-20261127).
// For every instance under the input directory, decode its screenshot and write the same pixels back as the
// smallest lossless PNG solve.js can find, at <output>/<id>/image.png.
// Local run on the practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng, squeezePng } from './solve.js';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), squeezePng(image.rgba, image.width, image.height));
}
