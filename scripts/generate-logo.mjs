// Generates the Cadence logo: a bold "C" ring with an equalizer inside,
// on a deep indigo → violet → magenta gradient. Outputs PNG (rasterized
// here with signed-distance shapes) and an SVG twin from the same parameters.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "assets");

const SIZE = 1024;
const CX = SIZE / 2;
const CY = SIZE / 2 - 6;
const RING_R = 252;
const RING_W = 86;
const GAP_DEG = 52; // half-width of the ring's opening, centred on the right
const BAR_W = 40;
const BAR_RAD = 20;
const BAR_SPACING = 62;
const BAR_HEIGHTS = [126, 214, 292, 214, 126];
const BAR_COLORS = [
  [56, 189, 248], // sky
  [129, 140, 248], // indigo-light
  [167, 139, 250], // violet-light
  [232, 121, 198], // pink-light
  [244, 114, 182], // pink
];
const BG_STOPS = [
  [13, 10, 42], // deep space
  [49, 46, 129], // indigo
  [109, 40, 217], // violet
  [162, 28, 175], // magenta
];
const RING_COLOR = [245, 243, 255];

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

// Signed distance to a rounded rectangle.
function sdRoundBox(px, py, cx, cy, halfW, halfH, rad) {
  const qx = Math.abs(px - cx) - halfW + rad;
  const qy = Math.abs(py - cy) - halfH + rad;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - rad;
}

// Signed distance to the "C" arc (round caps).
function sdArc(px, py, cx, cy, radius, width, gapRad) {
  const dx = px - cx;
  const dy = py - cy;
  const r = Math.hypot(dx, dy);
  let theta = Math.atan2(dy, dx); // -PI..PI, 0 = right (the gap)
  if (Math.abs(theta) < gapRad) {
    const ex = cx + radius * Math.cos(gapRad);
    const ey1 = cy + radius * Math.sin(gapRad);
    const ey2 = cy - radius * Math.sin(gapRad);
    const d1 = Math.hypot(px - ex, py - ey1);
    const d2 = Math.hypot(px - ex, py - ey2);
    return Math.min(d1, d2) - width / 2;
  }
  void theta;
  return Math.abs(r - radius) - width / 2;
}

function coverage(sdf) {
  return Math.min(Math.max(0.5 - sdf, 0), 1);
}

function backgroundColor(x, y) {
  const t = (x / SIZE) * 0.55 + (y / SIZE) * 0.45;
  const base = sampleGradient(BG_STOPS, t);
  // Soft radial glow behind the mark.
  const glowDist = Math.hypot(x - CX, y - CY - 20);
  const glow = Math.max(0, 1 - glowDist / 620) ** 2 * 0.38;
  return [
    Math.round(lerp(base[0], 139, glow)),
    Math.round(lerp(base[1], 92, glow)),
    Math.round(lerp(base[2], 246, glow)),
  ];
}

function renderPixel(x, y) {
  const [r, g, b] = backgroundColor(x, y);
  let alphaR = r;
  let alphaG = g;
  let alphaB = b;

  const blend = (cov, color) => {
    alphaR = lerp(alphaR, color[0], cov);
    alphaG = lerp(alphaG, color[1], cov);
    alphaB = lerp(alphaB, color[2], cov);
  };

  blend(coverage(sdArc(x, y, CX, CY, RING_R, RING_W, (GAP_DEG * Math.PI) / 180)), RING_COLOR);

  const barCount = BAR_HEIGHTS.length;
  const total = (barCount - 1) * BAR_SPACING;
  for (let i = 0; i < barCount; i++) {
    const bx = CX - total / 2 + i * BAR_SPACING;
    const h = BAR_HEIGHTS[i];
    const d = sdRoundBox(x, y, bx, CY, BAR_W / 2, h / 2, BAR_RAD);
    blend(coverage(d), BAR_COLORS[i]);
  }

  return [Math.round(alphaR), Math.round(alphaG), Math.round(alphaB), 255];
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
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}

function buildSvg() {
  const gap = (GAP_DEG * Math.PI) / 180;
  const startDeg = (gap * 180) / Math.PI;
  const endDeg = 360 - (gap * 180) / Math.PI;
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  const p1 = [CX + RING_R * Math.cos(gap), CY + RING_R * Math.sin(gap)];
  const p2 = [CX + RING_R * Math.cos(gap), CY - RING_R * Math.sin(gap)];
  const barCount = BAR_HEIGHTS.length;
  const total = (barCount - 1) * BAR_SPACING;
  const bars = BAR_HEIGHTS.map((h, i) => {
    const bx = CX - total / 2 + i * BAR_SPACING;
    return `<rect x="${bx - BAR_W / 2}" y="${CY - h / 2}" width="${BAR_W}" height="${h}" rx="${BAR_RAD}" fill="${hex(BAR_COLORS[i])}"/>`;
  }).join("\n    ");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      ${BG_STOPS.map((c, i) => `<stop offset="${(i / (BG_STOPS.length - 1)) * 100}%" stop-color="${hex(c)}"/>`).join("\n      ")}
    </linearGradient>
    <radialGradient id="glow" cx="${CX / SIZE}" cy="${(CY + 20) / SIZE}" r="0.62">
      <stop offset="0%" stop-color="#8b5cf6" stop-opacity="0.42"/>
      <stop offset="100%" stop-color="#8b5cf6" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#bg)"/>
  <rect width="${SIZE}" height="${SIZE}" fill="url(#glow)"/>
  <path d="M ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} A ${RING_R} ${RING_R} 0 ${largeArc} 1 ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}"
        fill="none" stroke="${hex(RING_COLOR)}" stroke-width="${RING_W}" stroke-linecap="round"/>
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
