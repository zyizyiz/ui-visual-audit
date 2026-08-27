import { PNG } from "pngjs";

// Minimal capture fixture: writes a PNG to stdout. Default size is 2x2;
// --different turns the top-left pixel red and --size N changes dimensions.

const WHITE = [255, 255, 255, 255];
const RED = [255, 0, 0, 255];

function pngFromPixels(size, pixels) {
  const p = new PNG({ width: size, height: size });
  pixels.forEach((c, i) => p.data.set(c, i * 4));
  return PNG.sync.write(p);
}

const different = process.argv.includes("--different");
const sizeIndex = process.argv.indexOf("--size");
const size = sizeIndex >= 0 ? Number(process.argv[sizeIndex + 1]) : 2;
const pixels = Array.from({ length: size * size }, () => WHITE);
if (different) pixels[0] = RED;

process.stdout.write(pngFromPixels(size, pixels));
