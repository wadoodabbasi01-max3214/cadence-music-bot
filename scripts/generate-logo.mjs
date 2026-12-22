// Generates the Sada-e-Dil logo: a golden Mughal onion-dome arch with a
// crescent finial and a warm equalizer inside, on a deep wine → maroon →
// saffron sunset gradient. Outputs PNG (rasterized here with signed-distance
// shapes) and an SVG twin from the same parameters.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "assets");

const SIZE = 1024;
const CX = SIZE / 2;
const CY = SIZE / 2;

const RING_OUTER = { r: 464, w: 10 };
const RING_INNER = { r: 438, w: 4 };

// Onion dome: rounded body + circular dome + pointed ogee tip.
const ARCH = {
  bodyCx: CX,
  bodyCy: 600,
  bodyHalfW: 190,
  bodyHalfH: 190,
  bodyRad: 28,
  domeCy: 410,
  domeR: 190,
  tipHalfW: 86,
  tipBaseY: 262,
  tipApexY: 150,
  stroke: 26,
};
const FINIAL = { x: CX, y: 118, r: 22 };
const CRESCENT = { x: CX, y: 352, outer: 44, inner: 36, ox: 17, oy: -9 };

const BAR_W = 44;
const BAR_RAD = 22;
const BAR_SPACING = 74;
const BAR_BOTTOM = 692;
const BAR_HEIGHTS = [120, 190, 250, 190, 120];
const BAR_COLORS = [
  [255, 224, 138],
  [255, 193, 94],
  [255, 154, 61],
  [242, 98, 75],
  [226, 61, 90],
];

const BG_STOPS = [
  [26, 6, 20], // deep wine
  [92, 14, 34], // maroon
  [168, 36, 28], // laal
  [224, 116, 32], // saffron
];
const GOLD = [246, 198, 107];
const CREAM = [255, 227, 168];

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sampleGradient(stops, t) {
  const scaled = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const i = Math.min(Math.floor(scaled), stops.length - 2);
  const f = scaled - i;
  const a = stops[i];
  const b = stops[i + 1];
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdRoundBox(px, py, cx, cy, halfW, halfH, rad) {
  const qx = Math.abs(px - cx) - halfW + rad;
  const qy = Math.abs(py - cy) - halfH + rad;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - rad;
}

// Signed distance to the triangle (−w,by) (w,by) (0,ay).
function sdTriangle(px, py, halfW, baseY, apexY) {
  const ax = CX - halfW;
  const ay = baseY;
  const bx = CX + halfW;
  const by = baseY;
  const cx = CX;
  const cy = apexY;
  const e0x = bx - ax;
  const e0y = by - ay;
  const e1x = cx - bx;
  const e1y = cy - by;
  const e2x = ax - cx;
  const e2y = ay - cy;
  const v0x = px - ax;
  const v0y = py - ay;
  const v1x = px - bx;
  const v1y = py - by;
  const v2x = px - cx;
  const v2y = py - cy;
  const clamp01 = (v) => Math.min(Math.max(v, 0), 1);
  const t0 = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y));
  const t1 = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y));
  const t2 = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y));
  const p0x = v0x - e0x * t0;
  const p0y = v0y - e0y * t0;
  const p1x = v1x - e1x * t1;
  const p1y = v1y - e1y * t1;
  const p2x = v2x - e2x * t2;
  const p2y = v2y - e2y * t2;
  const s = Math.sign(e0x * e2y - e0y * e2x) || 1;
  const d0 = p0x * p0x + p0y * p0y;
  const d1 = p1x * p1x + p1y * p1y;
  const d2 = p2x * p2x + p2y * p2y;
  const inside = Math.min(
    s * (v0x * e0y - v0y * e0x),
    s * (v1x * e1y - v1y * e1x),
    s * (v2x * e2y - v2y * e2x),
  );
  return -Math.sqrt(Math.min(d0, d1, d2)) * Math.sign(inside);
}

function sdArch(px, py) {
  const body = sdRoundBox(px, py, ARCH.bodyCx, ARCH.bodyCy, ARCH.bodyHalfW, ARCH.bodyHalfH, ARCH.bodyRad);
  const dome = sdCircle(px, py, CX, ARCH.domeCy, ARCH.domeR);
  const tip = sdTriangle(px, py, ARCH.tipHalfW, ARCH.tipBaseY, ARCH.tipApexY);
  return Math.min(body, dome, tip);
}

function sdmCrescent(px, py) {
  const outer = sdCircle(px, py, CRESCENT.x, CRESCENT.y, CRESCENT.outer);
  const cut = sdCircle(px, py, CRESCENT.x + CRESCENT.ox, CRESCENT.y + CRESCENT.oy, CRESCENT.inner);
  return Math.max(outer, -cut);
}

function coverage(sdf) {
  return Math.min(Math.max(0.5 - sdf, 0), 1);
}

function backgroundColor(x, y) {
  const t = (x / SIZE) * 0.5 + (y / SIZE) * 0.5;
  const base = sampleGradient(BG_STOPS, t);
  // Warm golden glow behind the emblem.
  const glowDist = Math.hypot(x - CX, y - CY - 30);
  const glow = Math.max(0, 1 - glowDist / 560) ** 2 * 0.42;
  return [
    lerp(base[0], 255, glow),
    lerp(base[1], 196, glow),
    lerp(base[2], 110, glow),
  ];
}

function renderPixel(x, y) {
  let r = backgroundColor(x, y)[0];
  let g = backgroundColor(x, y)[1];
  let b = backgroundColor(x, y)[2];

  const blend = (cov, color) => {
    r = lerp(r, color[0], cov);
    g = lerp(g, color[1], cov);
    b = lerp(b, color[2], cov);
  };

  blend(coverage(Math.abs(sdCircle(x, y, CX, CY, RING_OUTER.r)) - RING_OUTER.w / 2), GOLD);
  blend(coverage(Math.abs(sdCircle(x, y, CX, CY, RING_INNER.r)) - RING_INNER.w / 2), GOLD);
  blend(coverage(Math.abs(sdArch(x, y)) - ARCH.stroke / 2), CREAM);
  blend(coverage(sdCircle(x, y, FINIAL.x, FINIAL.y, FINIAL.r)), GOLD);
  blend(coverage(sdmCrescent(x, y)), GOLD);

  const count = BAR_HEIGHTS.length;
  for (let i = 0; i < count; i++) {
    const bx = CX + (i - (count - 1) / 2) * BAR_SPACING;
    const h = BAR_HEIGHTS[i];
    const d = sdRoundBox(x, y, bx, BAR_BOTTOM - h / 2, BAR_W / 2, h / 2, BAR_RAD);
    blend(coverage(d), BAR_COLORS[i]);
  }

  return [r, g, b, 255];
}

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let crc = -1;
  for (const byte of buf) crc = (crc >>> 8) ^ table[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(pixels, size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function hex(c) {
  return "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

function buildSvg() {
  const count = BAR_HEIGHTS.length;
  const bars = BAR_HEIGHTS.map((h, i) => {
    const bx = CX + (i - (count - 1) / 2) * BAR_SPACING;
    return `<rect x="${bx - BAR_W / 2}" y="${BAR_BOTTOM - h}" width="${BAR_W}" height="${h}" rx="${BAR_RAD}" fill="${hex(BAR_COLORS[i])}"/>`;
  }).join("\n    ");
  const archPath = [
    `M ${ARCH.bodyCx - ARCH.bodyHalfW} ${ARCH.bodyCy + ARCH.bodyHalfH}`,
    `L ${ARCH.bodyCx - ARCH.bodyHalfW} ${ARCH.domeCy}`,
    `C ${ARCH.bodyCx - ARCH.bodyHalfW} 320 ${CX - 110} 290 ${CX} ${ARCH.tipApexY}`,
    `C ${CX + 110} 290 ${ARCH.bodyCx + ARCH.bodyHalfW} 320 ${ARCH.bodyCx + ARCH.bodyHalfW} ${ARCH.domeCy}`,
    `L ${ARCH.bodyCx + ARCH.bodyHalfW} ${ARCH.bodyCy + ARCH.bodyHalfH}`,
  ].join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      ${BG_STOPS.map((c, i) => `<stop offset="${(i / (BG_STOPS.length - 1)) * 100}%" stop-color="${hex(c)}"/>`).join("\n      ")}
    </linearGradient>
    <radialGradient id="glow" cx="${CX / SIZE}" cy="${(CY + 30) / SIZE}" r="0.55">
      <stop offset="0%" stop-color="#ffc46e" stop-opacity="0.42"/>
      <stop offset="100%" stop-color="#ffc46e" stop-opacity="0"/>
    </radialGradient>
    <mask id="crescentCut">
      <rect width="${SIZE}" height="${SIZE}" fill="white"/>
      <circle cx="${CRESCENT.x + CRESCENT.ox}" cy="${CRESCENT.y + CRESCENT.oy}" r="${CRESCENT.inner}" fill="black"/>
    </mask>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
  <circle cx="${CX}" cy="${CY}" r="${RING_OUTER.r}" fill="none" stroke="${hex(GOLD)}" stroke-width="${RING_OUTER.w}"/>
  <circle cx="${CX}" cy="${CY}" r="${RING_INNER.r}" fill="none" stroke="${hex(GOLD)}" stroke-width="${RING_INNER.w}"/>
  <path d="${archPath}" fill="none" stroke="${hex(CREAM)}" stroke-width="${ARCH.stroke}" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="${FINIAL.x}" cy="${FINIAL.y}" r="${FINIAL.r}" fill="${hex(GOLD)}"/>
  <circle cx="${CRESCENT.x}" cy="${CRESCENT.y}" r="${CRESCENT.outer}" fill="${hex(GOLD)}" mask="url(#crescentCut)"/>
    ${bars}
</svg>
`;
}

// Render with 2x2 supersampling for smooth edges.
const pixels = Buffer.alloc(SIZE * SIZE * 4);
const offsets = [
  [-0.25, -0.25],
  [0.25, -0.25],
  [-0.25, 0.25],
  [0.25, 0.25],
];
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const [ox, oy] of offsets) {
      const [sr, sg, sb] = renderPixel(x + ox, y + oy);
      r += sr;
      g += sg;
      b += sb;
    }
    const idx = (y * SIZE + x) * 4;
    pixels[idx] = Math.round(r / offsets.length);
    pixels[idx + 1] = Math.round(g / offsets.length);
    pixels[idx + 2] = Math.round(b / offsets.length);
    pixels[idx + 3] = 255;
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "logo.png"), encodePng(pixels, SIZE));
fs.writeFileSync(path.join(OUT_DIR, "logo.svg"), buildSvg());
console.log(`Wrote ${path.join(OUT_DIR, "logo.png")} (${SIZE}x${SIZE}) and logo.svg`);
