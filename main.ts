// One Image: A Friendly Robot Trying to Bake Bread
// Zero-dependency entry: every pixel is drawn by this program at run time.
//
// Step 1: a tiny supersampled raster canvas (3x, box-downsampled for
//         anti-aliasing) plus shape primitives with cartoon outlines.
// Step 2: warm kitchen backdrop — tiled wall, wooden counter, props.
// Step 3: the hilariously lopsided sourdough loaf, held up like a trophy.
// Step 4: the earnest flour-dusted robot — big eyes looking up, proud grin.
// Step 5: flour clouds, sparkles and steam for the comedic finishing touch.
// Step 6: hand-written PNG encoder writing entry.png to the output dir.

import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 1024;
const SS = 3;
const W = SIZE * SS;
const buf = new Uint8Array(W * W * 3);

type RGB = [number, number, number];
const hex = (h: string): RGB => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
const OUTLINE = hex("#4a2a1e");

// Deterministic pseudo-random for speckles/dust (same image every run).
let seed = 20261227;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function blendPx(x: number, y: number, c: RGB, a: number) {
  if (x < 0 || y < 0 || x >= W || y >= W || a <= 0) return;
  const i = (y * W + x) * 3;
  if (a >= 1) {
    buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
  } else {
    buf[i] = buf[i] * (1 - a) + c[0] * a;
    buf[i + 1] = buf[i + 1] * (1 - a) + c[1] * a;
    buf[i + 2] = buf[i + 2] * (1 - a) + c[2] * a;
  }
}

// Generic shape filler: test(x,y) in 1024-space over a bounding box.
function shape(
  x0: number, y0: number, x1: number, y1: number,
  test: (x: number, y: number) => boolean,
  c: RGB, a = 1,
) {
  const sx0 = Math.max(0, Math.floor(x0 * SS));
  const sy0 = Math.max(0, Math.floor(y0 * SS));
  const sx1 = Math.min(W - 1, Math.ceil(x1 * SS));
  const sy1 = Math.min(W - 1, Math.ceil(y1 * SS));
  for (let y = sy0; y <= sy1; y++) {
    for (let x = sx0; x <= sx1; x++) {
      if (test((x + 0.5) / SS, (y + 0.5) / SS)) blendPx(x, y, c, a);
    }
  }
}

function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1, rot = 0) {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const ext = Math.max(rx, ry) + 2;
  shape(cx - ext, cy - ext, cx + ext, cy + ext, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = (dx * cos + dy * sin) / rx;
    const v = (-dx * sin + dy * cos) / ry;
    return u * u + v * v <= 1;
  }, c, a);
}
const circle = (cx: number, cy: number, r: number, c: RGB, a = 1) =>
  ellipse(cx, cy, r, r, c, a);

// Ellipse with a cartoon outline (larger dark copy behind).
function oEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, ow = 7, rot = 0) {
  ellipse(cx, cy, rx + ow, ry + ow, OUTLINE, 1, rot);
  ellipse(cx, cy, rx, ry, c, 1, rot);
}

function rrect(x: number, y: number, w: number, h: number, r: number, c: RGB, a = 1) {
  shape(x, y, x + w, y + h, (px, py) => {
    const qx = Math.max(x + r - px, 0, px - (x + w - r));
    const qy = Math.max(y + r - py, 0, py - (y + h - r));
    return qx * qx + qy * qy <= r * r;
  }, c, a);
}
function oRrect(x: number, y: number, w: number, h: number, r: number, c: RGB, ow = 7) {
  rrect(x - ow, y - ow, w + 2 * ow, h + 2 * ow, r + ow, OUTLINE);
  rrect(x, y, w, h, r, c);
}

// Thick rounded line segment.
function capsule(x1: number, y1: number, x2: number, y2: number, wdt: number, c: RGB, a = 1) {
  const r = wdt / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  shape(Math.min(x1, x2) - r - 2, Math.min(y1, y2) - r - 2,
        Math.max(x1, x2) + r + 2, Math.max(y1, y2) + r + 2, (px, py) => {
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const ex = x1 + t * dx - px, ey = y1 + t * dy - py;
    return ex * ex + ey * ey <= r * r;
  }, c, a);
}
function oCapsule(x1: number, y1: number, x2: number, y2: number, wdt: number, c: RGB, ow = 6) {
  capsule(x1, y1, x2, y2, wdt + 2 * ow, OUTLINE);
  capsule(x1, y1, x2, y2, wdt, c);
}

// Smooth closed blob through control points (Catmull-Rom), filled.
function blobPoints(pts: [number, number][], samples = 14): [number, number][] {
  const out: [number, number][] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i];
    const p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    for (let s = 0; s < samples; s++) {
      const t = s / samples, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  return out;
}
function inPoly(pts: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
function blob(pts: [number, number][], c: RGB, a = 1, grow = 0) {
  let p = blobPoints(pts);
  if (grow !== 0) {
    let cx = 0, cy = 0;
    for (const q of p) { cx += q[0]; cy += q[1]; }
    cx /= p.length; cy /= p.length;
    p = p.map(([x, y]) => {
      const dx = x - cx, dy = y - cy;
      const d = Math.hypot(dx, dy) || 1;
      return [x + (dx / d) * grow, y + (dy / d) * grow] as [number, number];
    });
  }
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  shape(Math.min(...xs) - 2, Math.min(...ys) - 2,
        Math.max(...xs) + 2, Math.max(...ys) + 2,
        (x, y) => inPoly(p, x, y), c, a);
  return p;
}
function oBlob(pts: [number, number][], c: RGB, ow = 8) {
  blob(pts, OUTLINE, 1, ow);
  return blob(pts, c);
}

// Curved stroke through points (quadratic Bezier), round caps.
function curve(x1: number, y1: number, cx: number, cy: number,
               x2: number, y2: number, wdt: number, c: RGB, a = 1) {
  let px = x1, py = y1;
  for (let i = 1; i <= 24; i++) {
    const t = i / 24, u = 1 - t;
    const x = u * u * x1 + 2 * u * t * cx + t * t * x2;
    const y = u * u * y1 + 2 * u * t * cy + t * t * y2;
    capsule(px, py, x, y, wdt, c, a);
    px = x; py = y;
  }
}

// Four-point sparkle star.
function sparkle(cx: number, cy: number, r: number, c: RGB, a = 1) {
  const pts: [number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 4 - Math.PI / 2;
    const rad = i % 2 === 0 ? r : r * 0.28;
    pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
  }
  shape(cx - r - 2, cy - r - 2, cx + r + 2, cy + r + 2,
        (x, y) => inPoly(pts, x, y), c, a);
}

// ---- Step 2: kitchen backdrop -------------------------------------------
const top = hex("#ffd9a8"), bottom = hex("#fff1d6");
for (let y = 0; y < W; y++) {
  const t = y / W;
  const c: RGB = [
    top[0] + (bottom[0] - top[0]) * t,
    top[1] + (bottom[1] - top[1]) * t,
    top[2] + (bottom[2] - top[2]) * t,
  ];
  for (let x = 0; x < W; x++) blendPx(x, y, c, 1);
}
// faint wall tiles
const tile = hex("#f2b880");
for (let gx = 0; gx <= SIZE; gx += 128) capsule(gx, 0, gx, 830, 3, tile, 0.35);
for (let gy = 64; gy <= 830; gy += 128) capsule(0, gy, SIZE, gy, 3, tile, 0.35);
// hanging pan + utensils, top corners (kept small so the robot owns centre)
circle(112, 150, 62, OUTLINE); circle(112, 150, 54, hex("#8fa3ad"));
circle(112, 150, 40, hex("#b9c9d1"));
capsule(112, 92, 112, 40, 14, OUTLINE);
capsule(912, 40, 912, 92, 12, OUTLINE); // hanging oven mitt
oBlob([[880, 96], [944, 96], [952, 168], [928, 214], [896, 214], [872, 168]],
      hex("#c94f38"), 6);
oEllipse(946, 176, 24, 34, hex("#c94f38"), 6, -0.5); // mitt thumb
rrect(882, 98, 60, 20, 9, hex("#f7efdb"));
// counter
rrect(-20, 828, SIZE + 40, 220, 10, hex("#b07a45"));
rrect(-20, 828, SIZE + 40, 26, 10, hex("#cf9a5c"));
for (let gx = 40; gx < SIZE; gx += 170) capsule(gx, 870, gx + 90, 870, 5, hex("#96643a"), 0.5);
capsule(0, 828, SIZE, 828, 7, OUTLINE);

// tipped flour sack, left of robot, with spill
oBlob([[96, 828], [104, 720], [150, 672], [232, 676], [262, 736], [250, 828]],
      hex("#e8dcc4"), 7);
rrect(132, 712, 108, 78, 12, hex("#fdf3dd")); // sack label
capsule(186, 726, 186, 778, 6, hex("#d9a05f")); // wheat stalk on label
for (const s of [-1, 1]) {
  capsule(186, 738, 186 + s * 20, 724, 7, hex("#e3b96a"));
  capsule(186, 754, 186 + s * 20, 740, 7, hex("#e3b96a"));
}
ellipse(300, 838, 120, 20, hex("#ffffff"), 0.95); // flour spill
ellipse(210, 852, 90, 15, hex("#ffffff"), 0.8);
// mixing bowl, right
oBlob([[742, 764], [758, 828], [800, 852], [896, 852], [936, 828], [950, 764]],
      hex("#c94f38"), 7);
ellipse(846, 764, 104, 22, OUTLINE);
ellipse(846, 762, 96, 18, hex("#f3e2c2")); // dough surface
ellipse(820, 754, 40, 13, hex("#fbf3df"));
capsule(900, 700, 852, 762, 16, hex("#a9743f")); // spoon
oEllipse(908, 692, 20, 28, hex("#d9a05f"), 5, 0.6);

// soft shadow under robot
ellipse(512, 856, 235, 30, hex("#7a4a28"), 0.35);

// ---- Step 3: arms behind loaf, then the lopsided loaf -------------------
// arms reach wide, outside the head silhouette, to grip the loaf like a trophy
oCapsule(404, 700, 292, 596, 46, hex("#9db8c0"), 7); // left upper arm
oCapsule(292, 596, 268, 416, 42, hex("#9db8c0"), 7); // left forearm
oCapsule(620, 700, 736, 596, 46, hex("#9db8c0"), 7); // right upper arm
oCapsule(736, 596, 756, 392, 42, hex("#9db8c0"), 7); // right forearm
circle(292, 596, 27, OUTLINE); circle(292, 596, 20, hex("#f2c14e")); // elbows
circle(736, 596, 27, OUTLINE); circle(736, 596, 20, hex("#f2c14e"));

// The loaf: tall proud dome on the right, sad drooping tip on the left.
const loafPts: [number, number][] = [
  [232, 344], [246, 258], [330, 196], [452, 138], [592, 104],
  [714, 128], [792, 196], [800, 282], [720, 344], [566, 372],
  [408, 366], [296, 362],
];
const loafPoly = oBlob(loafPts, hex("#dd943f"), 9);
// droopy flap hanging off the left tip — the lopsided joke
oEllipse(250, 386, 46, 80, hex("#cf8434"), 8, 0.3);
ellipse(238, 420, 26, 44, hex("#e8a54e"), 0.7, 0.3);
// baked shading: darker base band + golden top light (clipped by loaf test)
shape(220, 90, 820, 390, (x, y) => inPoly(loafPoly, x, y) && y > 318,
      hex("#b96f28"), 0.55);
ellipse(560, 168, 215, 72, hex("#f2b45c"), 0.75, -0.08);
ellipse(700, 210, 90, 60, hex("#eaa54e"), 0.6, 0.3);
// crust speckles
for (let i = 0; i < 260; i++) {
  const x = 240 + rnd() * 560, y = 110 + rnd() * 260;
  if (inPoly(loafPoly, x, y)) circle(x, y, 2 + rnd() * 4, hex("#a55f20"), 0.5);
}
// flour dusting on the crust
ellipse(430, 180, 90, 34, hex("#ffffff"), 0.5, -0.25);
ellipse(660, 150, 70, 26, hex("#ffffff"), 0.45, 0.15);
ellipse(320, 268, 52, 30, hex("#ffffff"), 0.4, 0.4);
// three proud score slashes (cream interior showing through)
for (const [sx, sy, ex, ey] of [
  [392, 196, 512, 156], [500, 238, 636, 196], [606, 282, 726, 238],
] as [number, number, number, number][]) {
  curve(sx, sy + 8, (sx + ex) / 2, (sy + ey) / 2 - 16, ex, ey + 8, 30, hex("#a55f20"));
  curve(sx, sy, (sx + ex) / 2, (sy + ey) / 2 - 22, ex, ey, 24, hex("#f7e3b8"));
}
// hands gripping the underside, out at the loaf's edges
oEllipse(264, 398, 42, 36, hex("#f2c14e"), 7, -0.3);
oEllipse(758, 374, 42, 36, hex("#f2c14e"), 7, 0.3);
capsule(242, 384, 262, 412, 7, OUTLINE, 0.7);
capsule(780, 360, 760, 388, 7, OUTLINE, 0.7);

// ---- Step 4: the earnest little robot -----------------------------------
// stubby legs + feet on the counter
oCapsule(462, 800, 458, 842, 40, hex("#5d8f8c"), 6);
oCapsule(562, 800, 566, 842, 40, hex("#5d8f8c"), 6);
oEllipse(452, 852, 52, 20, hex("#c94f38"), 6);
oEllipse(572, 852, 52, 20, hex("#c94f38"), 6);
// body: teal rounded torso with a cream belly panel and buttons
oRrect(396, 628, 232, 196, 58, hex("#3e8e8a"), 8);
oRrect(448, 664, 128, 116, 40, hex("#fdf3dd"), 5);
circle(512, 700, 13, hex("#c94f38"));
circle(512, 742, 13, hex("#f2c14e"));
// tiny apron pocket with a dusting of flour
rrect(478, 756, 68, 26, 10, hex("#e8dcc4"));
ellipse(512, 758, 30, 9, hex("#ffffff"), 0.9);
// ear knobs
oCircleKnob(322, 512); oCircleKnob(702, 512);
function oCircleKnob(cx: number, cy: number) {
  circle(cx, cy, 42, OUTLINE);
  circle(cx, cy, 34, hex("#f2c14e"));
  circle(cx, cy, 15, hex("#c94f38"));
}
// big round head
oEllipse(512, 508, 196, 168, hex("#fdf3dd"), 9);
// face screen tint
ellipse(512, 512, 168, 140, hex("#ffe9c4"), 0.65);
// chef hat, knocked askew to the left and dusted white
oBlob([[344, 414], [326, 344], [374, 306], [430, 330], [448, 378], [424, 420]],
      hex("#ffffff"), 7);
circle(372, 330, 44, OUTLINE); circle(372, 330, 37, hex("#ffffff"));
circle(428, 348, 36, OUTLINE); circle(428, 348, 29, hex("#ffffff"));
rrect(334, 402, 104, 30, 14, hex("#f1e6cf"));
// raised hopeful brows
curve(392, 448, 438, 424, 484, 444, 11, OUTLINE);
curve(540, 444, 586, 424, 632, 448, 11, OUTLINE);
// big eyes gazing UP at the loaf
for (const ex of [440, 584]) {
  oEllipse(ex, 502, 46, 56, hex("#ffffff"), 6);
  circle(ex, 478, 24, hex("#33241c"));       // pupil high = looking up
  circle(ex - 8, 468, 8, hex("#ffffff"));    // sparkle
  circle(ex + 9, 488, 4, hex("#ffffff"), 0.8);
}
// flour smudge across the forehead + nose
ellipse(512, 428, 66, 20, hex("#ffffff"), 0.85, -0.06);
oEllipse(512, 548, 17, 12, hex("#f2a65a"), 4);
ellipse(512, 542, 12, 6, hex("#ffffff"), 0.9);
// rosy cheeks, one dusted with flour
ellipse(386, 566, 40, 24, hex("#f49a8a"), 0.85);
ellipse(638, 566, 40, 24, hex("#f49a8a"), 0.85);
ellipse(632, 556, 30, 16, hex("#ffffff"), 0.75, 0.3);
// proud open grin with one little tooth
oBlob([[452, 584], [512, 640], [572, 584], [540, 574], [484, 574]],
      hex("#7a3428"), 6);
ellipse(512, 618, 30, 14, hex("#e2705f"));   // tongue
rrect(486, 576, 24, 20, 5, hex("#ffffff"));  // tooth
// flour handprint on the body
ellipse(428, 706, 26, 32, hex("#ffffff"), 0.55, 0.4);
ellipse(596, 660, 20, 24, hex("#ffffff"), 0.5, -0.4);

// ---- Step 5: flour clouds, steam, sparkles ------------------------------
for (const [cx, cy, r] of [
  [268, 452, 34], [306, 424, 24], [760, 448, 36], [724, 416, 24],
  [196, 612, 26], [830, 612, 28], [512, 404, 20],
] as [number, number, number][]) {
  circle(cx, cy, r, hex("#ffffff"), 0.55);
  circle(cx + r * 0.7, cy + 6, r * 0.65, hex("#ffffff"), 0.45);
}
// drifting flour motes
for (let i = 0; i < 90; i++) {
  const x = 120 + rnd() * 784, y = 90 + rnd() * 700;
  circle(x, y, 2 + rnd() * 4, hex("#ffffff"), 0.35 + rnd() * 0.4);
}
// steam curls rising off the loaf
curve(392, 128, 362, 84, 398, 44, 13, hex("#ffffff"), 0.75);
curve(636, 104, 606, 62, 642, 26, 13, hex("#ffffff"), 0.75);
// proud sparkles around the trophy loaf
sparkle(176, 236, 34, hex("#f2c14e"));
sparkle(852, 252, 38, hex("#f2c14e"));
sparkle(806, 118, 24, hex("#f49a8a"));
sparkle(214, 120, 22, hex("#f49a8a"));
sparkle(512, 66, 20, hex("#f2c14e"), 0.9);

// ---- Step 6: downsample + PNG encode + write ----------------------------
const raw = Buffer.alloc(SIZE * (1 + SIZE * 3));
for (let y = 0; y < SIZE; y++) {
  const rowOff = y * (1 + SIZE * 3);
  raw[rowOff] = 0; // filter: none
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((y * SS + dy) * W + x * SS + dx) * 3;
        r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
      }
    }
    const o = rowOff + 1 + x * 3, n = SS * SS;
    raw[o] = Math.round(r / n);
    raw[o + 1] = Math.round(g / n);
    raw[o + 2] = Math.round(b / n);
  }
}

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // colour type: truecolour RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || join(here, "output");
mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, "entry.png");
writeFileSync(outPath, png);
chmodSync(outPath, 0o644);
console.log(`wrote ${outPath} (${png.length} bytes, ${SIZE}x${SIZE})`);
