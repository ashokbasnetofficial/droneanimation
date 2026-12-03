/* Drone show: thousands of little lights rise from behind a city, form a turning globe,
   then draw the face in a photo, with a name underneath and fireworks around it.
   Plain JavaScript on one canvas. Nothing is uploaded and nothing is downloaded. */
(() => {
'use strict';

/* ------------------------------------------------------------------ small helpers */
const TAU = Math.PI * 2;
const LOOP = 27;                      // length of one show, seconds
const AW0 = 360;                      // width of the small working copy of the photo
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const lerp = (a, b, q) => a + (b - a) * q;
const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };               // smoothstep
const smoother = x => { x = clamp(x); return x * x * x * (x * (6 * x - 15) + 10); }; // smootherstep
const rnd = (a, b) => a + Math.random() * (b - a);
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// Repeatable random numbers, so a window resize does not reshuffle the city or the drones.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function percentile(values, p) {
  if (!values.length) return 0;
  const s = Float64Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}
// localStorage can be blocked (private windows), so every access is guarded.
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* not essential */ } }
};

/* ------------------------------------------------------------------ canvas and state */
const canvas = document.getElementById('sky');
const ctx = canvas.getContext('2d', { alpha: false });
const $ = id => document.getElementById(id);

let W = 0, H = 0, DPR = 1, horizon = 0;
let skyGrad = null, skyline = null;
let analysis = null;       // what we learned from the photo
let show = null;           // the drones built for this screen size
let clock = 0;             // seconds inside the 27 s loop
let paused = false;

const params = new URLSearchParams(location.search);
const cleanName = s => Array.from(String(s || '').trim().toUpperCase()).slice(0, 24).join('');
let userName = cleanName(
  params.has('name') ? params.get('name')
    : store.get('droneShowName') !== null ? store.get('droneShowName')
    : (window.PHOTO_NAME || ''));

/* ================================================================== 1. THE SCENE */
let nameArea = null;          // where the name sits, so no tower pokes through it

function buildScene() {
  horizon = H * 0.965;
  skyGrad = ctx.createLinearGradient(0, 0, 0, horizon);
  skyGrad.addColorStop(0, '#010207');
  skyGrad.addColorStop(1, '#0a0b1a');

  // The skyline only changes with the screen or the name, so draw it once and reuse it.
  skyline = document.createElement('canvas');
  skyline.width = canvas.width; skyline.height = canvas.height;
  const g = skyline.getContext('2d');
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  const rand = seeded(7);

  const glow = g.createLinearGradient(0, H * 0.8, 0, horizon);
  glow.addColorStop(0, 'rgba(70,35,90,0)');
  glow.addColorStop(1, 'rgba(90,45,80,0.45)');
  g.fillStyle = glow;
  g.fillRect(0, H * 0.8, W, horizon - H * 0.8);

  const k = clamp(W / 1100, 0.45, 1);
  for (let x = 0; x < W;) {
    const bw = (18 + rand() * 55) * k;
    let bh = H * (0.03 + rand() * rand() * (W > H ? 0.10 : 0.07));
    if (nameArea && x + bw > nameArea.x0 && x < nameArea.x1) bh = Math.min(bh, horizon - nameArea.y1 - H * 0.03);
    const top = horizon - bh;
    g.fillStyle = '#030306';
    g.fillRect(x, top, bw + 0.6, bh + 1);
    if (rand() < 0.12) g.fillRect(x + bw / 2 - 1, top - H * 0.025, 2, H * 0.025);   // antenna
    for (let wy = top + 4; wy < horizon - 3; wy += 7) {
      for (let wx = x + 3; wx < x + bw - 3; wx += 6) {
        if (rand() < 0.06) {
          g.fillStyle = `rgba(255,${Math.round(190 + rand() * 50)},120,${(0.25 + rand() * 0.35).toFixed(2)})`;
          g.fillRect(wx, wy, 2, 2);
        }
      }
    }
    x += bw;
  }
  g.fillStyle = '#000';
  g.fillRect(0, horizon, W, H - horizon);
}

/* ================================================================== 2. READING THE PHOTO */

// A small copy of (part of) the photo, 360 px wide.
function smallCopy(img, sx, sy, sw, sh) {
  const w = AW0, h = Math.max(40, Math.min(1440, Math.round(AW0 * sh / sw)));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  return { w, h, data: g.getImageData(0, 0, w, h).data };
}

// Connected pieces of a mask (4-neighbours). Returns a list of pixel-index arrays.
function pieces(mask, w, h) {
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), out = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    const list = [];
    let n = 0;
    stack[n++] = start; seen[start] = 1;
    while (n) {
      const i = stack[--n], x = i % w, y = (i / w) | 0;
      list.push(i);
      if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[n++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[n++] = i + 1; }
      if (y > 0 && mask[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[n++] = i - w; }
      if (y < h - 1 && mask[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[n++] = i + w; }
    }
    out.push(list);
  }
  return out;
}

// a) Separate the person from the background.
function segment(pic, oval) {
  const { w, h, data } = pic;
  // Sample the top 3 rows and the outer 3 columns of the upper 62%.
  const where = [];
  for (let y = 0; y < 3; y++) for (let x = 0; x < w; x++) where.push(y * w + x);
  for (let y = 3; y < h * 0.62; y++) for (let x = 0; x < 3; x++) where.push(y * w + x, y * w + w - 1 - x);
  const samples = where.filter(i => data[i * 4 + 3] >= 128)
    .map(i => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]);
  // If most of the border is already transparent, this is a cut-out: trust its transparency.
  const cutout = samples.length < where.length * 0.5;

  let clusters = [];
  if (!cutout) {                                   // k-means, k = 4, 10 rounds
    const sorted = samples.slice().sort((a, b) => luma(...a) - luma(...b));
    let centres = [0.125, 0.375, 0.625, 0.875].map(p => sorted[Math.floor(p * (sorted.length - 1))].slice());
    let counts = [];
    for (let it = 0; it < 10; it++) {
      const sum = centres.map(() => [0, 0, 0, 0]);
      for (const s of samples) {
        let best = 0, bd = Infinity;
        centres.forEach((c, k) => {
          const d = (s[0] - c[0]) ** 2 + (s[1] - c[1]) ** 2 + (s[2] - c[2]) ** 2;
          if (d < bd) { bd = d; best = k; }
        });
        const t = sum[best];
        t[0] += s[0]; t[1] += s[1]; t[2] += s[2]; t[3]++;
      }
      centres = sum.map((t, k) => t[3] ? [t[0] / t[3], t[1] / t[3], t[2] / t[3]] : centres[k]);
      counts = sum.map(t => t[3]);
    }
    clusters = centres.filter((c, k) => counts[k] >= samples.length * 0.1);
  }
  const dist = (r, g, b) => {
    let best = Infinity;
    for (const c of clusters) best = Math.min(best, (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2);
    return Math.sqrt(best);
  };
  const spread = clusters.length ? percentile(samples.map(s => dist(...s)), 0.85) : 0;
  const tol = clamp(spread * 1.6 + 16, 24, 72);

  // Flood fill from all four borders through background-like pixels.
  const bg = new Uint8Array(w * h), stack = [];
  const clear = i => data[i * 4 + 3] < 128;
  const visit = i => {
    if (bg[i]) return;
    if (!clear(i)) {
      const nx = (i % w - oval.cx) / oval.rx, ny = (((i / w) | 0) - oval.cy) / oval.ry;
      // The protected oval keeps the face safe. Only an almost exact background colour may
      // enter it, so a halo of plain wall is not left around the head.
      const d = dist(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (d >= (nx * nx + ny * ny < 1 ? 9 : tol)) return;
    }
    bg[i] = 1; stack.push(i);
  };
  for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }

  const fg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) fg[i] = (!bg[i] && !clear(i)) ? 1 : 0;
  // Keep only the largest connected piece.
  let biggest = [];
  for (const p of pieces(fg, w, h)) if (p.length > biggest.length) biggest = p;
  const subject = new Uint8Array(w * h);
  for (const i of biggest) subject[i] = 1;
  const share = biggest.length / (w * h);
  return { subject, ok: share >= 0.05 && share <= 0.92 };
}

// Fallback when the background cannot be separated: a head-and-shoulders oval around the face.
function ovalSubject(pic, face) {
  const { w, h, data } = pic;
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const head = ((x - face.cx) / (face.fw * 0.85)) ** 2 + ((y - face.cy) / (face.fh * 0.82)) ** 2;
    const body = ((x - face.cx) / (face.fw * 1.7)) ** 2 + ((y - (face.cy + face.fh * 1.55)) / (face.fh * 1.05)) ** 2;
    if ((head < 1 || body < 1) && data[(y * w + x) * 4 + 3] >= 128) m[y * w + x] = 1;
  }
  return m;
}

// b) Find the face.
function findFace(pic, subject) {
  const { w, h, data } = pic;
  const n = w * h;
  let chroma = 0, count = 0, top = h, bottom = 0;
  for (let i = 0; i < n; i++) {
    if (!subject[i]) continue;
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    chroma += Math.max(r, g, b) - Math.min(r, g, b);
    count++;
    const y = (i / w) | 0;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  const mono = count > 0 && chroma / count < 16;      // black-and-white photo
  const skin = new Uint8Array(n);
  if (!mono) {
    const ys = [];
    for (let i = 0; i < n; i++) {
      if (!subject[i]) continue;
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      const Y = luma(r, g, b);
      const Cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b;
      const Cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
      if (Y > 30 && Cr > 136 && Cr < 178 && Cb > 80 && Cb < 132 && r > b) { skin[i] = 1; ys.push(Y); }
    }
    const cut = 0.55 * percentile(ys, 0.9);           // drops brown hair
    for (let i = 0; i < n; i++)
      if (skin[i] && luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) <= cut) skin[i] = 0;
  } else {
    // Black-and-white: skin is simply the brighter part. Light clothes can be brighter than the
    // face, so measure and search only in a window below the highest part of the subject (the head).
    let left = w, right = 0, headX = 0, headN = 0;
    for (let i = 0; i < n; i++) {
      if (!subject[i]) continue;
      const x = i % w, y = (i / w) | 0;
      if (x < left) left = x; if (x > right) right = x;
      if (y <= top + (bottom - top) * 0.08) { headX += x; headN++; }
    }
    headX /= headN || 1;
    const reach = (right - left) * 0.22, low = top + (bottom - top) * 0.4;
    const head = [];
    for (let i = 0; i < n; i++)
      if (subject[i] && ((i / w) | 0) < low && Math.abs(i % w - headX) < reach) head.push(i);
    const lum = i => luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    const cut = percentile(head.map(lum), 0.45);
    for (const i of head) if (lum(i) > cut) skin[i] = 1;
  }

  let best = null, bestScore = 0;
  const minSize = Math.max(30, n * 0.0004);
  for (const p of pieces(skin, w, h)) {
    if (p.length < minSize) continue;
    let x0 = w, x1 = 0, y0 = h, y1 = 0, sx = 0;
    for (const i of p) {
      const x = i % w, y = (i / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      sx += x;
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, aspect = bh / bw, fill = p.length / (bw * bh);
    let score = Math.sqrt(p.length);
    score *= (aspect >= 0.7 && aspect <= 3) ? 1 : 0.35;
    score *= fill > 0.4 ? 1 : fill > 0.25 ? 0.6 : 0.3;
    // Face + neck + chest + clothes can join into one blob that runs off the picture. So the
    // "touches the edge" and "too big" penalties look only at the head part (the top 45%),
    // and the bottom edge does not count.
    let headSize = 0, headEdge = y0 === 0;
    for (const i of p) {
      if (((i / w) | 0) > y0 + bh * 0.45) continue;
      headSize++;
      if (i % w === 0 || i % w === w - 1) headEdge = true;
    }
    if (headEdge) score *= 0.12;
    if (headSize > n * 0.25) score *= 0.1;
    score *= 1 - clamp(Math.abs(sx / p.length - w / 2) / (w / 2)) * 0.5;              // centrality
    score *= 1 - clamp((y0 - top) / Math.max(1, bottom - top)) * 0.7;                // near the top
    if (score > bestScore) { bestScore = score; best = { p, y0, y1 }; }
  }

  let fw, fh, cx, faceTop;
  if (best) {
    // Measure only the top 45% of the blob, before it widens into neck, shoulders or a hand.
    const limit = best.y0 + (best.y1 - best.y0 + 1) * 0.45;
    const rows = new Map();
    for (const i of best.p) {
      const x = i % w, y = (i / w) | 0;
      if (y > limit) continue;
      const r = rows.get(y);
      if (!r) rows.set(y, [x, x]); else { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); }
    }
    const widths = [], mids = [];
    for (const [a, b] of rows.values()) { widths.push(b - a + 1); mids.push((a + b) / 2); }
    fw = Math.max(12, percentile(widths, 0.7));
    cx = percentile(mids, 0.5);
    fh = 1.32 * fw;
    faceTop = best.y0 - 0.08 * fw;
  } else {                                            // no skin found: guess
    fw = w * 0.3; fh = 1.32 * fw; cx = w / 2;
    faceTop = count ? top + (bottom - top) * 0.1 : h * 0.2;
  }
  return { cx, cy: faceTop + fh / 2, fw, fh, top: faceTop, rx: fw / 2 * 1.06, ry: fh / 2 * 1.06, mono };
}

function separate(pic) {
  const first = { cx: pic.w * 0.5, cy: pic.h * 0.42, rx: pic.w * 0.13, ry: pic.h * 0.18 };
  let seg = segment(pic, first);
  let face = findFace(pic, seg.subject);
  seg = segment(pic, { cx: face.cx, cy: face.cy, rx: face.rx * 1.2, ry: face.ry * 1.2 });
  if (seg.ok) face = findFace(pic, seg.subject);
  const subject = seg.ok ? seg.subject : ovalSubject(pic, face);
  return { subject, face, separated: seg.ok };
}

function analyse(img) {
  const iw = img.naturalWidth, ih = img.naturalHeight;
  let pic = smallCopy(img, 0, 0, iw, ih);
  let res = separate(pic);

  // c) Small person in a big picture: crop around the face and look again.
  if (res.face.fh < pic.h * 0.24 && res.face.fw < pic.w * 0.26) {
    const k = iw / pic.w, f = res.face;
    const cw = 3.6 * f.fw * k, ch = 3.3 * f.fh * k;
    const x0 = Math.max(0, f.cx * k - cw / 2), y0 = Math.max(0, f.top * k - 0.75 * f.fh * k);
    const x1 = Math.min(iw, f.cx * k + cw / 2), y1 = Math.min(ih, y0 + ch);
    if (x1 - x0 > 20 && y1 - y0 > 20) {
      pic = smallCopy(img, x0, y0, x1 - x0, y1 - y0);
      res = separate(pic);
    }
  }

  const { w, h, data } = pic, n = w * h;
  const { subject, face } = res;
  const inOval = (x, y, s = 1) => ((x - face.cx) / (face.rx * s)) ** 2 + ((y - face.cy) / (face.ry * s)) ** 2 < 1;

  // d) Fix the exposure so the face comes out bright and clear.
  const all = [];
  for (let i = 0; i < n; i++) if (subject[i]) all.push(luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]));
  const lo = percentile(all, 0.02), hi = Math.max(lo + 8, percentile(all, 0.985));
  const stretch = Y => clamp((Y - lo) / (hi - lo));
  const faceYs = [];
  for (let i = 0; i < n; i++)
    if (subject[i] && inOval(i % w, (i / w) | 0)) faceYs.push(stretch(luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])));
  const mid = clamp(percentile(faceYs, 0.6), 0.05, 0.95);
  const gamma = clamp(Math.log(0.66) / Math.log(mid), 0.25, 3.5);

  const rgb = new Float32Array(n * 3), L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const old = luma(r, g, b), next = Math.pow(stretch(old), gamma) * 255;
    const k = old > 1 ? next / old : 0;
    rgb[i * 3] = old > 1 ? Math.min(255, r * k) : next;
    rgb[i * 3 + 1] = old > 1 ? Math.min(255, g * k) : next;
    rgb[i * 3 + 2] = old > 1 ? Math.min(255, b * k) : next;
    L[i] = luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) / 255;
  }

  // e) Skin map, based on the average colour in the middle of the face.
  let ar = 0, ag = 0, ab = 0, al = 0, ac = 0;
  for (let i = 0; i < n; i++) {
    if (!subject[i] || !inOval(i % w, (i / w) | 0, 0.5)) continue;
    ar += rgb[i * 3]; ag += rgb[i * 3 + 1]; ab += rgb[i * 3 + 2]; al += L[i]; ac++;
  }
  ac = ac || 1;
  const skinRGB = [ar / ac, ag / ac, ab / ac];
  const faceL = al / ac, FACE_L = Math.max(0.3, faceL);
  const skin = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(rgb[i * 3] - skinRGB[0], rgb[i * 3 + 1] - skinRGB[1], rgb[i * 3 + 2] - skinRGB[2]);
    skin[i] = (subject[i] && d < 62 && L[i] > 0.6 * faceL) ? 1 : 0;
  }

  // f) Bust shape: turn the photo's straight bottom into a gentle curve.
  const bust = new Uint8Array(n);
  let bx0 = w, bx1 = 0, by0 = h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, dx = (x - face.cx) / (w / 2);
    if (subject[i] && y < h * 0.985 - h * 0.06 * dx * dx) {
      bust[i] = 1;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y;
    }
  }
  if (bx1 <= bx0) { bx0 = 0; bx1 = w - 1; by0 = 0; }

  // Integral image of brightness, for fast 17x17 local averages.
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += L[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }

  // Edge strength of a 3x3-blurred copy: this is where hair and clothing lines come from.
  const blur = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
      for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++)
        if (subject[v * w + u]) { s += L[v * w + u]; c++; }
    blur[y * w + x] = c ? s / c : L[y * w + x];
  }
  const edges = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!bust[i] || skin[i] || inOval(x, y, 0.92)) continue;   // never draw lines over the features
    if (!(subject[i - 1] && subject[i + 1] && subject[i - w] && subject[i + w])) continue;
    edges.push({ x, y, g: Math.hypot(blur[i + 1] - blur[i - 1], blur[i + w] - blur[i - w]) });
  }
  const cut = percentile(edges.map(e => e.g), 0.62);
  const lines = edges.filter(e => e.g >= cut && e.g > 0.004).sort((a, b) => b.g - a.g);

  let skinArea = 0;
  for (let i = 0; i < n; i++) if (bust[i] && (skin[i] || inOval(i % w, (i / w) | 0))) skinArea++;

  return { w, h, rgb, L, subject, skin, bust, face, inOval, skinRGB, FACE_L, integral, lines, skinArea,
           box: { x0: bx0, x1: bx1 + 1, y0: by0 }, separated: res.separated };
}

/* ================================================================== 3 + 4. LAYOUT AND DRONES */

// Single-stroke letters in a 4 x 6 box (y points down).
const O_ = [[1,0],[3,0],[4,1],[4,5],[3,6],[1,6],[0,5],[0,1],[1,0]];
const P_ = [[0,6],[0,0],[3,0],[4,1],[4,2],[3,3],[0,3]];
const FONT = {
  A: [[[0,6],[2,0],[4,6]], [[.7,4],[3.3,4]]],
  B: [[[0,6],[0,0],[3,0],[4,1],[4,2],[3,3],[0,3]], [[3,3],[4,4],[4,5],[3,6],[0,6]]],
  C: [[[4,1],[3,0],[1,0],[0,1],[0,5],[1,6],[3,6],[4,5]]],
  D: [[[0,0],[0,6],[2.5,6],[4,4.5],[4,1.5],[2.5,0],[0,0]]],
  E: [[[4,0],[0,0],[0,6],[4,6]], [[0,3],[3,3]]],
  F: [[[4,0],[0,0],[0,6]], [[0,3],[3,3]]],
  G: [[[4,1],[3,0],[1,0],[0,1],[0,5],[1,6],[3,6],[4,5],[4,3.5],[2.5,3.5]]],
  H: [[[0,0],[0,6]], [[4,0],[4,6]], [[0,3],[4,3]]],
  I: [[[1,0],[3,0]], [[2,0],[2,6]], [[1,6],[3,6]]],
  J: [[[4,0],[4,5],[3,6],[1,6],[0,5]]],
  K: [[[0,0],[0,6]], [[4,0],[0,3.5]], [[1.3,2.6],[4,6]]],
  L: [[[0,0],[0,6],[4,6]]],
  M: [[[0,6],[0,0],[2,3],[4,0],[4,6]]],
  N: [[[0,6],[0,0],[4,6],[4,0]]],
  O: [O_], P: [P_],
  Q: [O_, [[2.5,4.5],[4,6]]],
  R: [P_, [[2,3],[4,6]]],
  S: [[[4,1],[3,0],[1,0],[0,1],[0,2],[1,3],[3,3],[4,4],[4,5],[3,6],[1,6],[0,5]]],
  T: [[[0,0],[4,0]], [[2,0],[2,6]]],
  U: [[[0,0],[0,5],[1,6],[3,6],[4,5],[4,0]]],
  V: [[[0,0],[2,6],[4,0]]],
  W: [[[0,0],[1,6],[2,3],[3,6],[4,0]]],
  X: [[[0,0],[4,6]], [[4,0],[0,6]]],
  Y: [[[0,0],[2,3],[4,0]], [[2,3],[2,6]]],
  Z: [[[0,0],[4,0],[0,6],[4,6]]],
  0: [O_],
  1: [[[1,1],[2,0],[2,6]], [[1,6],[3,6]]],
  2: [[[0,1],[1,0],[3,0],[4,1],[4,2],[0,6],[4,6]]],
  3: [[[0,1],[1,0],[3,0],[4,1],[4,2],[3,3],[1.5,3]], [[3,3],[4,4],[4,5],[3,6],[1,6],[0,5]]],
  4: [[[3,6],[3,0],[0,4],[4,4]]],
  5: [[[4,0],[0,0],[0,3],[3,3],[4,4],[4,5],[3,6],[0,6]]],
  6: [[[4,.5],[3,0],[1,0],[0,1],[0,5],[1,6],[3,6],[4,5],[4,4],[3,3],[0,3]]],
  7: [[[0,0],[4,0],[1.5,6]]],
  8: [[[1,3],[0,2],[0,1],[1,0],[3,0],[4,1],[4,2],[3,3],[1,3],[0,4],[0,5],[1,6],[3,6],[4,5],[4,4],[3,3]]],
  9: [[[4,3],[1,3],[0,2],[0,1],[1,0],[3,0],[4,1],[4,5],[3,6],[1,6]]],
  '-': [[[1,3],[3,3]]],
  '!': [[[2,0],[2,4.2]], [[2,6],[2,6]]],
  '.': [[[2,6],[2,6]]],
  '♥': [[[2,6],[0,3],[0,1],[1,0],[2,1],[3,0],[4,1],[4,3],[2,6]]]
};

// Drone positions for the name, evenly spaced along each pen stroke.
function nameDrones(text, centreX, topY, textH) {
  // Accented letters fall back to their plain form; characters without a glyph leave a space.
  const chars = Array.from(text.normalize('NFD').replace(/[̀-ͯ️]/g, ''));
  if (!chars.some(c => FONT[c])) return [];
  const units = chars.length * 4 + (chars.length - 1) * 1.6;
  const u = Math.min(textH / 6, W * 0.82 / units);
  const left = centreX - units * u / 2, top = topY + (textH - 6 * u) / 2;
  const STEP = 0.78, out = [];
  chars.forEach((ch, ci) => {
    const pts = [];
    const add = (x, y) => {
      if (!pts.some(p => Math.hypot(p[0] - x, p[1] - y) < STEP * 0.7)) pts.push([x, y]);
    };
    for (const line of FONT[ch] || []) {
      const seg = [];
      let len = 0;
      for (let i = 1; i < line.length; i++) {
        const l = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
        seg.push(l); len += l;
      }
      const count = Math.max(len ? 1 : 0, Math.round(len / STEP));
      for (let k = 0; k <= count; k++) {
        let d = count ? len * k / count : 0, i = 0;
        while (i < seg.length - 1 && d > seg[i]) d -= seg[i++];
        const f = seg[i] ? d / seg[i] : 0;
        add(lerp(line[i][0], line[i + 1][0], f), lerp(line[i][1], line[i + 1][1], f));
      }
    }
    for (const [x, y] of pts) out.push({ x: left + (ci * 5.6 + x) * u, y: top + y * u });
  });
  return out;
}

// Turns an average photo colour into a rich, bright LED colour.
function ledColour(r, g, b) {
  let c = [r * 1.35 + 30, g * 1.35 + 20, b * 1.35 + 25];
  const m = (c[0] + c[1] + c[2]) / 3;
  c = c.map(v => Math.max(0, m + (v - m) * 1.45));
  const top = Math.max(c[0], c[1], c[2]) || 1;
  return c.map(v => v * 255 / top);
}

function buildShow() {
  const rand = seeded(1234);
  const a = analysis;
  const textH = userName ? Math.min(H * 0.06, W * 0.1) : 0;
  const gap = userName ? H * 0.02 : 0;
  const room = horizon - H * (W > H ? 0.14 : 0.11);

  // Fit the person (empty space above and beside them in the photo is ignored).
  const bw = a.box.x1 - a.box.x0, bh = a.h - a.box.y0;
  const scale = Math.min(W * 0.9 / bw, (room - textH - gap) / bh);
  const pw = bw * scale, ph = bh * scale;
  const spare = room - ph - gap - textH;
  const top = Math.max(H * 0.025, W > H ? spare - H * 0.04 : spare * 0.45);
  const left = (W - pw) / 2;
  const toX = px => left + (px - a.box.x0) * scale, toY = py => top + (py - a.box.y0) * scale;
  const toPX = x => (x - left) / scale + a.box.x0, toPY = y => (y - top) / scale + a.box.y0;

  const sp = Math.max(5, Math.sqrt(a.skinArea * scale * scale / (2400 * 0.62 * clamp(pw / 900, 0.6, 1))));
  const rad = Math.max(1, Math.round(sp / scale * 0.4));
  const R = Math.max(1.4, sp * 0.2);

  // Spatial hash so "is another drone too close?" is quick.
  const cells = new Map();
  const key = (i, j) => i * 100003 + j;
  const free = (x, y, min) => {
    const i = Math.floor(x / sp), j = Math.floor(y / sp);
    for (let u = i - 2; u <= i + 2; u++) for (let v = j - 2; v <= j + 2; v++) {
      const list = cells.get(key(u, v));
      if (list) for (const p of list) if ((p.tx - x) ** 2 + (p.ty - y) ** 2 < min * min) return false;
    }
    return true;
  };
  const drones = [];
  const add = dr => {
    const k = key(Math.floor(dr.tx / sp), Math.floor(dr.ty / sp));
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(dr);
    drones.push(dr);
  };

  // Average colour and facts about the little patch of photo around a spot.
  const patch = (px, py) => {
    const cx = Math.round(px), cy = Math.round(py);
    let r = 0, g = 0, b = 0, l = 0, n = 0, skin = 0, dark = 0;
    for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
      if (x < 0 || y < 0 || x >= a.w || y >= a.h) continue;
      const i = y * a.w + x;
      if (!a.subject[i]) continue;
      r += a.rgb[i * 3]; g += a.rgb[i * 3 + 1]; b += a.rgb[i * 3 + 2]; l += a.L[i];
      skin += a.skin[i]; if (a.L[i] < a.FACE_L * 0.38) dark++;
      n++;
    }
    if (!n) return null;
    return { r: r / n, g: g / n, b: b / n, L: l / n, skin: skin / n, dark: dark / n };
  };
  const localAverage = (px, py) => {
    const x0 = Math.max(0, px - 8), x1 = Math.min(a.w, px + 9);
    const y0 = Math.max(0, py - 8), y1 = Math.min(a.h, py + 9);
    const I = a.integral, s = a.w + 1;
    return (I[y1 * s + x1] - I[y0 * s + x1] - I[y1 * s + x0] + I[y0 * s + x0]) / ((x1 - x0) * (y1 - y0));
  };
  const fade = py => 0.12 + 0.88 * smooth((a.h * 0.985 - py) / (a.h * 0.2));

  // A drone belonging to the portrait.
  const portraitDrone = (x, y, p, px, py, isSkin) => {
    let c = ledColour(p.r, p.g, p.b);
    if (isSkin) { const v = Math.min(1, 0.5 + 0.7 * Math.pow(p.L, 0.9)); c = c.map(q => q * v); }
    else c = c.map(q => q * 0.62 + 255 * 0.3);
    const face = a.inOval(px, py);
    const dr = { tx: x, ty: y, col: c, ta: fade(py), face, portrait: true, sway: 0, side: 0, eye: false, lid: false };
    if (!face && p.L < a.FACE_L * 0.6) {               // dark hair outside the face sways
      const f = a.face;
      const r = Math.hypot((px - f.cx) / f.rx, (py - f.cy) / f.ry);
      dr.sway = clamp((py - a.box.y0) / (a.h - a.box.y0)) * smooth((r - 1) / 0.5);
      dr.side = px < f.cx ? -1 : 1;
    }
    return dr;
  };

  /* 1) Silhouette: walk the real outline of the person. */
  const isEdge = new Uint8Array(a.w * a.h);
  for (let y = 1; y < a.h - 1; y++) for (let x = 1; x < a.w - 1; x++) {
    const i = y * a.w + x;
    if (a.bust[i] && (!a.subject[i - 1] || !a.subject[i + 1] || !a.subject[i - a.w] || !a.subject[i + a.w])) isEdge[i] = 1;
  }
  const NB = [-1, 1, -a.w, a.w, -a.w - 1, -a.w + 1, a.w - 1, a.w + 1];
  const used = new Uint8Array(a.w * a.h);
  const walk = start => {
    let i = start;
    while (i >= 0) {
      used[i] = 1;
      const px = i % a.w, py = (i / a.w) | 0;
      const x = toX(px + 0.5), y = toY(py + 0.5);
      if (free(x, y, 0.92 * sp)) {
        // Which way is "inside"? Take the colour from there, to avoid a bright rim.
        let nx = 0, ny = 0;
        for (let v = -4; v <= 4; v++) for (let u = -4; u <= 4; u++) {
          const qx = px + u, qy = py + v;
          if (qx >= 0 && qy >= 0 && qx < a.w && qy < a.h && a.subject[qy * a.w + qx]) { nx += u; ny += v; }
        }
        const len = Math.hypot(nx, ny) || 1;
        const ix = px + nx / len * 2.2 * rad, iy = py + ny / len * 2.2 * rad;
        const p = patch(ix, iy) || patch(px, py);
        if (p) add(portraitDrone(x, y, p, px, py, p.skin > 0.5));
      }
      let next = -1;
      for (const d of NB) { const j = i + d; if (isEdge[j] && !used[j]) { next = j; break; } }
      i = next;
    }
  };
  for (let i = 0; i < isEdge.length; i++) if (isEdge[i] && !used[i]) walk(i);

  /* 2) Skin: a clean hex grid. Dark features become gaps. */
  const eyeSpot = (px, py) => {                        // upper face, with both dark and eye-white pixels
    const f = a.face, rel = (py - f.top) / f.fh, side = Math.abs(px - f.cx) / (f.fw / 2);
    if (rel < 0.12 || rel > 0.5 || side > 0.85) return false;
    const s = a.skinRGB, skinSat = (Math.max(...s) - Math.min(...s)) / (Math.max(...s) || 1);
    const reach = rad + 2, cx = Math.round(px), cy = Math.round(py);
    let dark = false, white = false;
    for (let y = cy - reach; y <= cy + reach; y++) for (let x = cx - reach; x <= cx + reach; x++) {
      if (x < 0 || y < 0 || x >= a.w || y >= a.h) continue;
      const i = y * a.w + x, r = a.rgb[i * 3], g = a.rgb[i * 3 + 1], b = a.rgb[i * 3 + 2];
      if (a.L[i] < a.FACE_L * 0.45) dark = true;
      const mx = Math.max(r, g, b), sat = mx ? (mx - Math.min(r, g, b)) / mx : 0;
      if (f.mono ? a.L[i] > a.FACE_L * 0.95 : (sat < skinSat * 0.65 && a.L[i] > a.FACE_L * 0.6)) white = true;
    }
    return dark && white;
  };
  const isLip = (r, g, b) => {
    const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    if (!mx || d / mx <= 0.3) return false;
    let hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
    return hue < 15 || hue > 335;
  };
  const lids = [];
  let row = 0;
  for (let y = top; y < top + ph; y += sp * 0.866, row++) {
    for (let x = left + (row % 2 ? sp / 2 : 0); x < left + pw; x += sp) {
      const px = toPX(x), py = toPY(y), ix = Math.floor(px), iy = Math.floor(py);
      if (ix < 0 || iy < 0 || ix >= a.w || iy >= a.h || !a.bust[iy * a.w + ix]) continue;
      const p = patch(px, py);
      const face = a.inOval(px, py);
      if (!p || !(face || p.skin > 0.5) || !free(x, y, 0.62 * sp)) continue;
      const eye = face && eyeSpot(px, py);
      if (face) {
        const gapHere = p.L < a.FACE_L * 0.6 || (!isLip(p.r, p.g, p.b) &&
          (p.dark > 0.3 || p.L < 0.8 * localAverage(ix, iy)));
        if (gapHere) { if (eye) lids.push({ x, y, py }); continue; }
      }
      const dr = portraitDrone(x, y, p, px, py, true);
      dr.eye = eye;
      add(dr);
    }
  }
  // Average skin colour, used for eyelids while blinking.
  const lidColour = (() => {
    const s = a.skinRGB, v = Math.min(1, 0.5 + 0.7 * Math.pow(a.FACE_L, 0.9));
    return ledColour(s[0], s[1], s[2]).map(q => q * v);
  })();

  /* 3) Hair and clothes as lines, strongest edges first. */
  for (const e of a.lines) {
    const x = toX(e.x + 0.5), y = toY(e.y + 0.5);
    if (!free(x, y, 0.98 * sp)) continue;
    const p = patch(e.x, e.y);
    if (p) add(portraitDrone(x, y, p, e.x, e.y, false));
  }
  // Hidden drones in the dark parts of the eyes: they only light up as eyelids.
  for (const l of lids)
    drones.push({ tx: l.x, ty: l.y, col: lidColour, ta: 0, face: true, portrait: true, sway: 0, side: 0, eye: false, lid: true });

  /* The name. */
  if (userName) {
    for (const p of nameDrones(userName, W / 2, top + ph + gap, textH))
      drones.push({ tx: p.x, ty: p.y, col: [255, 196, 140], ta: 1, portrait: false, sway: 0 });
  }

  /* Launch spots, stagger and globe points. */
  const N = drones.length;
  const byX = drones.slice().sort((p, q) => p.tx - q.tx);
  const cols = Math.ceil(N / 10);
  byX.forEach((dr, i) => {
    dr.lx = W * 0.06 + Math.floor(i / 10) / cols * W * 0.88;
    dr.ly = H * 0.975 + (i % 10) * H * 0.0016;
    dr.d = rand() * 0.22;
  });
  const golden = Math.PI * (3 - Math.sqrt(5));
  const sphere = [];
  for (let i = 0; i < N; i++) {
    const y = -1 + 2 * (i + 0.5) / N, r = Math.sqrt(1 - y * y);
    sphere.push({ x: Math.cos(i * golden) * r, y, z: Math.sin(i * golden) * r });
  }
  const byY = drones.slice().sort((p, q) => p.ty - q.ty);
  const bands = Math.max(1, Math.round(Math.sqrt(N) / 1.4));
  for (let b = 0; b < bands; b++) {
    const i0 = Math.floor(b * N / bands), i1 = Math.floor((b + 1) * N / bands);
    const mine = byY.slice(i0, i1).sort((p, q) => p.tx - q.tx);
    const theirs = sphere.slice(i0, i1).sort((p, q) => p.x - q.x);
    mine.forEach((dr, i) => { dr.g = theirs[i]; });
  }

  // Group drones of (nearly) the same colour so each group can be painted in one go.
  const groups = new Map();
  for (const dr of drones) {
    const q = dr.col.map(v => Math.min(255, Math.round(v / 10) * 10));
    const k = q.join(',');
    if (!groups.has(k)) groups.set(k, {
      fill: `rgb(${k})`,
      core: `rgb(${q.map(v => Math.round(v + (255 - v) * 0.7)).join(',')})`,
      list: []
    });
    groups.get(k).list.push(dr);
  }

  const nameY = top + ph + gap;
  nameArea = userName ? { x0: W * 0.09, x1: W * 0.91, y1: nameY + textH } : null;
  if (nameArea) {                                   // only as wide as the name itself
    const xs = drones.filter(d => !d.portrait).map(d => d.tx);
    if (xs.length) { nameArea.x0 = Math.min(...xs) - 8; nameArea.x1 = Math.max(...xs) + 8; }
  }
  buildScene();

  const f = a.face;
  const blockH = ph + gap + textH;
  show = {
    drones, groups: Array.from(groups.values()), R, sp, textH,
    left, top, pw, ph,
    face: { x: toX(f.cx), y: toY(f.cy), rx: f.rx * scale, ry: f.ry * scale },
    pivot: { x: toX(f.cx), y: toY(f.cy + f.fh / 2) },           // bottom-centre of the face
    globe: { x: W / 2, y: top + blockH * 0.47, r: 0.4 * Math.min(pw, blockH) },
    box: { x0: left, y0: top, x1: left + pw, y1: top + blockH },
    lidColour: `rgb(${lidColour.map(Math.round).join(',')})`
  };
}

/* ================================================================== 5. THE SHOW */
const BLINKS = [1.2, 5.1, 5.45, 9.6, 13.4];
function blinkAmount(t) {
  const m = t % 15.5;
  for (const s of BLINKS) {
    const u = (m - s) / 0.26;
    if (u > 0 && u < 1) return Math.pow(Math.sin(Math.PI * u), 0.7);
  }
  return 0;
}

const ALPHA_STEPS = 32;
const buckets = Array.from({ length: ALPHA_STEPS + 1 }, () => []);

function paintDots(list, colour, core, alphaIndex) {
  const R = show.R;
  ctx.globalAlpha = alphaIndex / ALPHA_STEPS;
  for (let pass = 0; pass < 2; pass++) {
    const r = pass ? R * 0.58 : R;
    ctx.fillStyle = pass ? core : colour;
    ctx.beginPath();
    for (let i = 0; i < list.length; i += 2) {
      ctx.moveTo(list[i] + r, list[i + 1]);
      ctx.arc(list[i], list[i + 1], r, 0, TAU);
    }
    ctx.fill();
  }
}

function drawDrones(t) {
  const s = show;
  const rot = TAU * (smoother((t - 1.5) / 6.5) + smoother((t - 19.6) / 6.5));
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const breathe = Math.sin(TAU * t / 4.8);
  const zoom = 1 + 0.007 * breathe, lift = -0.003 * s.ph * breathe;
  const blink = blinkAmount(t);
  const fadeOut = 1 - smoother(t - 26);
  const R = s.R;
  const eyelids = [];                                  // painted after everything else

  for (const group of s.groups) {
    for (const dr of group.list) {
      // Where this drone belongs in the portrait right now (breathing, swaying hair).
      let px = dr.tx, py = dr.ty;
      if (dr.portrait) {
        px = s.pivot.x + (px - s.pivot.x) * zoom;
        py = s.pivot.y + (py - s.pivot.y) * zoom + lift;
        const w = dr.sway;
        if (w > 0) {
          px += w * (3.4 * Math.sin(1.1 * t - dr.ty * 0.011) + Math.sin(2.3 * t + dr.ty * 0.03))
              + w * dr.side * 1.1 * Math.sin(0.55 * t - dr.ty * 0.0055);
          py += w * 0.6 * Math.sin(1.1 * t - dr.ty * 0.011 + 1.3);
        }
      }
      // Where it sits on the globe right now.
      const g = dr.g;
      const gx = g.x * cos + g.z * sin, gz = g.z * cos - g.x * sin;
      const k = s.globe.r * 1.25 / (1.6 - gz * 0.5);
      const sx = s.globe.x + gx * k, sy = s.globe.y + g.y * k;
      const bright = 0.35 + 0.65 * (gz + 1) / 2;

      let x, y, alpha, held = 0;
      const ease = (t0, t1) => smoother(((t - t0) / (t1 - t0) - dr.d) / (1 - dr.d));
      if (t < 1.2) {
        x = dr.lx; y = dr.ly; alpha = 0.5 * smoother((t - dr.d * 2.5) / 0.5);
      } else if (t < 4) {
        const q = ease(1.2, 4);
        x = lerp(dr.lx, sx, q); y = lerp(dr.ly, sy, q); alpha = lerp(0.5, bright, q);
      } else if (t < 4.8) {
        x = sx; y = sy; alpha = bright;
      } else if (t < 8.3) {
        const q = ease(4.8, 8.3);
        x = lerp(sx, px, q); y = lerp(sy, py, q); alpha = lerp(bright, dr.ta, q); held = q;
      } else if (t < 19.3) {
        x = px; y = py; alpha = dr.ta; held = 1;
      } else if (t < 22.8) {
        const q = ease(19.3, 22.8);
        x = lerp(px, sx, q); y = lerp(py, sy, q); alpha = lerp(dr.ta, bright, q); held = 1 - q;
      } else {
        const q = ease(22.8, 26.2);
        x = lerp(sx, dr.lx, q); y = lerp(sy, dr.ly, q); alpha = lerp(bright, 0.5, q);
      }
      alpha *= fadeOut;

      if (blink > 0 && held > 0) {
        if (dr.eye) eyelids.push(x, y, blink * held * alpha);       // fade the eye to skin colour
        else if (dr.lid) alpha = Math.max(alpha, blink * held * held * fadeOut);
      }
      const level = Math.round(alpha * ALPHA_STEPS);
      if (level > 0 && y < horizon + R) buckets[level].push(x, y);
    }
    for (let level = 1; level <= ALPHA_STEPS; level++) {
      if (!buckets[level].length) continue;
      paintDots(buckets[level], group.fill, group.core, level);
      buckets[level].length = 0;
    }
  }
  if (eyelids.length) {
    ctx.fillStyle = s.lidColour;
    for (let i = 0; i < eyelids.length; i += 3) {
      ctx.globalAlpha = eyelids[i + 2];
      ctx.beginPath();
      ctx.arc(eyelids[i], eyelids[i + 1], R * 1.05, 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

// How strongly the face is on screen (0 = no portrait, 1 = fully formed).
const facePresence = t => smooth((t - 4.8) / 2) * (1 - smooth((t - 20.5) / 2));

/* ================================================================== 6. FIREWORKS */
const PALETTE = [[0,30],[45,55],[120,160],[190,210],[280,320],[330,350]];
const live = { rockets: [], bursts: [], wait: 0.6 };

// A random sky position that stays away from the portrait.
function pickTarget() {
  const pad = Math.min(W, H) * 0.1;
  let box = show && show.box;
  if (!box) box = { x0: W / 2 - Math.min(W * 0.4, 280), x1: W / 2 + Math.min(W * 0.4, 280), y0: H * 0.3, y1: H * 0.7 };
  let x, y;
  for (let i = 0; i <= 30; i++) {
    x = rnd(W * 0.04, W * 0.96); y = rnd(horizon * 0.08, horizon * 0.8);
    if (x < box.x0 - pad || x > box.x1 + pad || y < box.y0 - pad || y > box.y1 + pad) break;
  }
  return { x, y };
}

function launch(fw) {
  const to = pickTarget();
  const r = { x0: to.x + rnd(-0.05, 0.05) * W, y0: horizon, x1: to.x, y1: to.y, age: 0, dur: rnd(0.9, 1.5) };
  fw.rockets.push(r);
  sound.launch(r);
}

function makeBurst(x, y) {
  const short = Math.min(W, H);
  const speed = short * rnd(0.2, 0.32);
  const ring = Math.random() < 0.3;
  const willow = Math.random() < 0.18;
  const range = PALETTE[Math.floor(Math.random() * PALETTE.length)];
  const hue = Math.round(rnd(range[0], range[1]));
  const colour = willow ? 'rgb(255,200,120)' : `hsl(${hue},100%,64%)`;
  const sparks = [];
  const count = Math.round(rnd(110, 190));
  for (let i = 0; i < count; i++) {
    const a = Math.random() * TAU, v = ring ? speed : speed * Math.sqrt(rnd(0.05, 1));
    sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, max: willow ? rnd(2.6, 3.6) : rnd(1.3, 2.2) });
  }
  return { x, y, age: 0, colour, willow, drag: willow ? 1.6 : 1.1, sparks, far: 1 - (speed / short - 0.2) / 0.12 };
}

function stepFireworks(fw, dt) {
  for (let i = fw.rockets.length - 1; i >= 0; i--) {
    const r = fw.rockets[i];
    r.age += dt;
    if (r.age >= r.dur) {
      fw.rockets.splice(i, 1);
      const b = makeBurst(r.x1, r.y1);
      fw.bursts.push(b);
      sound.burst(b);
    }
  }
  const gravity = H * 0.09;
  for (let i = fw.bursts.length - 1; i >= 0; i--) {
    const b = fw.bursts[i];
    b.age += dt;
    const keep = Math.exp(-b.drag * dt);
    let alive = 0;
    for (const s of b.sparks) {
      s.age += dt;
      if (s.age >= s.max) continue;
      s.vx *= keep; s.vy = s.vy * keep + gravity * dt;
      s.x += s.vx * dt; s.y += s.vy * dt;
      alive++;
    }
    if (!alive) fw.bursts.splice(i, 1);
  }
}

const sparkBuckets = Array.from({ length: 17 }, () => []);

function drawFireworks(fw, t) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  ctx.strokeStyle = 'rgba(255,220,180,0.8)';
  ctx.lineWidth = 1.8;
  const at = (r, u) => { const e = 1 - (1 - clamp(u)) ** 2; return [lerp(r.x0, r.x1, e), lerp(r.y0, r.y1, e)]; };
  for (const r of fw.rockets) {
    const head = at(r, r.age / r.dur), tail = at(r, (r.age - 0.09) / r.dur);
    ctx.beginPath(); ctx.moveTo(tail[0], tail[1]); ctx.lineTo(head[0], head[1]); ctx.stroke();
  }

  const flashR = 0.32 * Math.min(W, H);
  for (const b of fw.bursts) {
    if (b.age < 0.6) {                                   // soft flash of light
      const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, flashR);
      g.addColorStop(0, b.colour);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.22 * (1 - b.age / 0.6);
      ctx.fillStyle = g;
      ctx.fillRect(b.x - flashR, b.y - flashR, flashR * 2, flashR * 2);
    }
    for (const s of b.sparks) {
      if (s.age >= s.max) continue;
      let alpha = Math.pow(1 - s.age / s.max, 1.5);
      if (s.age > s.max * 0.6) alpha *= 0.6 + 0.4 * Math.sin(40 * s.age);
      const level = Math.round(clamp(alpha) * 16);
      if (level) sparkBuckets[level].push(s);
    }
    ctx.strokeStyle = b.colour;
    for (let level = 1; level <= 16; level++) {
      const list = sparkBuckets[level];
      if (!list.length) continue;
      ctx.globalAlpha = level / 16;
      ctx.beginPath();
      for (const s of list) { ctx.moveTo(s.x - s.vx * 0.07, s.y - s.vy * 0.07); ctx.lineTo(s.x, s.y); }
      ctx.stroke();
      list.length = 0;
    }
  }
  ctx.restore();

  // Never on the face: paint clean sky back over the face area (soft edge) before the drones go on.
  const presence = show ? facePresence(t) : 0;
  if (presence > 0 && (fw.rockets.length || fw.bursts.length)) {
    const f = show.face;
    ctx.save();
    ctx.fillStyle = skyGrad;
    for (const [size, alpha] of [[1.22, 0.4], [1.15, 0.6], [1.08, 1]]) {
      ctx.globalAlpha = alpha * presence;
      ctx.beginPath();
      ctx.ellipse(f.x, f.y, f.rx * size, f.ry * size, 0, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }
}

/* ================================================================== 7. FIRECRACKER SOUND */
const sound = (() => {
  let ac = null, out = null, noise = null;
  let wanted = store.get('droneShowSound') === 'on';

  function start() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!ac) {
      ac = new Ctx();
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -16; comp.ratio.value = 6;
      comp.connect(ac.destination);
      out = ac.createGain(); out.gain.value = 0.7;
      out.connect(comp);
      noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ac.state === 'suspended') ac.resume();
  }
  const ready = () => wanted && ac && ac.state === 'running' && !document.hidden;

  // A volume knob plus left/right placement for one sound.
  function channel(x) {
    const g = ac.createGain();
    if (ac.createStereoPanner) {
      const p = ac.createStereoPanner();
      p.pan.value = clamp(x / W * 2 - 1, -1, 1);
      g.connect(p); p.connect(out);
    } else g.connect(out);
    return g;
  }
  // A burst of filtered white noise.
  function hiss(x, when, dur, type, f0, f1, vol) {
    const src = ac.createBufferSource();
    src.buffer = noise; src.loop = true;
    const filter = ac.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(f0, when);
    filter.frequency.exponentialRampToValueAtTime(f1, when + dur);
    const g = channel(x);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(vol, when + Math.min(0.008, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    src.connect(filter); filter.connect(g);
    src.start(when, Math.random() * 1.5);
    src.stop(when + dur + 0.02);
  }
  // A sine tone that slides from one pitch to another.
  function tone(x, when, dur, f0, f1, vol) {
    const o = ac.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, when);
    o.frequency.exponentialRampToValueAtTime(f1, when + dur);
    const g = channel(x);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(vol, when + Math.min(0.02, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    o.connect(g);
    o.start(when);
    o.stop(when + dur + 0.02);
  }

  return {
    get on() { return wanted; },
    get running() { return !!ac && ac.state === 'running'; },
    set(v) {
      wanted = v;
      store.set('droneShowSound', v ? 'on' : 'off');
      if (v) start(); else if (ac) ac.suspend();
    },
    resume() { if (wanted) start(); },
    launch(r) {
      if (!ready() || r.silent) return;
      const now = ac.currentTime;
      if (Math.random() < 0.55) tone(r.x0, now, r.dur, rnd(700, 1000), rnd(1800, 2700), 0.035);
      hiss(r.x0, now, r.dur, 'bandpass', 2500, 5000, 0.05);
    },
    burst(b) {
      if (!ready() || b.silent) return;
      const far = clamp(b.far);
      const when = ac.currentTime + 0.04 + 0.18 * far, vol = 1 - 0.55 * far;
      tone(b.x, when, 0.45, 95, 38, 0.8 * vol);                       // thump
      hiss(b.x, when, rnd(1.2, 2), 'lowpass', 1200, 160, 0.5 * vol);  // rumble
      hiss(b.x, when, 0.12, 'highpass', 1800, 2400, 0.35 * vol);      // crack
      if (b.willow || Math.random() < 0.35) {                         // crackle
        const first = when + (b.willow ? 1.4 : 0.8);
        const pops = Math.round(rnd(26, 56));
        for (let i = 0; i < pops; i++)
          hiss(b.x, first + Math.random() * 1.1, rnd(0.012, 0.032), 'highpass', 2500, 3500, rnd(0.05, 0.18) * vol);
      }
    }
  };
})();

/* ================================================================== drawing and the clock */
function render(t, fw) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, W, H);
  drawFireworks(fw, t);
  if (show) drawDrones(t);
  ctx.drawImage(skyline, 0, 0, W, H);
}

let last = 0;
function frame(now) {
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  if (!paused) {
    if (show) clock = (clock + dt) % LOOP;
    live.wait -= dt;
    if (live.wait <= 0) {
      const busy = show && clock >= 6 && clock <= 20;
      launch(live);
      if (busy && Math.random() < 0.25) launch(live);
      live.wait = busy ? rnd(0.3, 0.8) : rnd(0.9, 2.2);
    }
    stepFireworks(live, dt);
  }
  render(clock, live);
  requestAnimationFrame(frame);
}

function resize() {
  W = window.innerWidth; H = window.innerHeight;
  DPR = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  buildScene();
  if (analysis) buildShow();
  live.rockets.length = 0; live.bursts.length = 0;
}

/* ================================================================== 8. UI */
let messageTimer = 0;
function say(text) {
  const m = $('message');
  m.textContent = text; m.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { m.hidden = true; }, 6000);
}

let loadNumber = 0;
function loadPhoto(src) {
  const mine = ++loadNumber;                       // only the newest request wins
  const img = new Image();
  if (!/^(data|blob):/.test(src)) img.crossOrigin = 'anonymous';
  const fail = () => {
    if (mine !== loadNumber) return;
    say('That photo could not be read. Use the photo button or drop the file onto the page.');
    if (!analysis) $('welcome').hidden = false;
  };
  img.onload = () => {
    if (mine !== loadNumber) return;
    try {
      analysis = analyse(img);
      buildShow();
      clock = 0;
      $('welcome').hidden = true;
      $('message').hidden = true;
    } catch (e) {
      console.warn(e);
      fail();
    }
  };
  img.onerror = fail;
  img.src = src;
}

function openFile(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) { say('Please choose an image file.'); return; }
  const reader = new FileReader();
  reader.onload = () => loadPhoto(reader.result);
  reader.onerror = () => say('That file could not be opened.');
  reader.readAsDataURL(file);
}

function setName(value) {
  userName = cleanName(value);
  store.set('droneShowName', userName);
  $('welcome-name').value = userName;
  if (analysis) buildShow();
}
function askName() {
  const v = window.prompt('Name to write in drones (leave empty for none):', userName);
  if (v !== null) setName(v);
}
function replay() { clock = 0; live.rockets.length = 0; live.bursts.length = 0; live.wait = 0.6; }

// Always saves the finished portrait, whatever is on screen right now.
function save() {
  if (!show) { say('Choose a photo first.'); return; }
  const fw = { rockets: [], bursts: [] };
  const short = Math.min(W, H);
  const dx = Math.min(W * 0.4, show.pw / 2 + short * 0.12);
  [[-1, 0.06], [1, 0.12], [-1, 0.40], [1, 0.46], [-1, 0.74], [1, 0.80]].forEach(([side, h]) => {
    const x = clamp(W / 2 + side * dx, W * 0.07, W * 0.93);
    const y = clamp(show.top + show.ph * h, H * 0.08, horizon * 0.8);
    const b = makeBurst(x, y);
    b.silent = true;
    fw.bursts.push(b);
  });
  for (let i = 0; i < 33; i++) stepFireworks(fw, 0.55 / 33);    // open them up

  render(14, fw);
  const fileName = (userName.replace(/[\\/:*?"<>|]+/g, '').trim() || 'my') + '-drone-show.png';
  canvas.toBlob(blob => {                                       // takes its snapshot immediately
    if (!blob) { say('Could not save the picture.'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, 'image/png');
  render(clock, live);                                          // back to the live show
}

const SOUND_ON = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z';
const SOUND_OFF = 'M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z';
function showSoundState() {
  $('sound-icon').setAttribute('d', sound.on ? SOUND_ON : SOUND_OFF);
  const label = sound.on ? 'Turn sound off (M)' : 'Turn sound on (M)';
  $('btn-sound').title = label;
  $('btn-sound').setAttribute('aria-label', label);
}
function toggleSound() {
  // If sound was remembered as "on" but the browser has not allowed it yet, this click starts it.
  if (sound.on && !sound.running) sound.resume();
  else sound.set(!sound.on);
  showSoundState();
}

let idleTimer = 0;
function wake() {
  const bar = $('bar');
  bar.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => bar.classList.add('idle'), 2800);
}

function wireUp() {
  $('btn-photo').onclick = $('welcome-choose').onclick = () => $('file').click();
  $('btn-name').onclick = askName;
  $('btn-replay').onclick = replay;
  $('btn-save').onclick = save;
  $('btn-sound').onclick = toggleSound;
  $('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
  $('welcome-name').value = userName;
  $('welcome-name').oninput = e => { userName = cleanName(e.target.value); store.set('droneShowName', userName); };

  canvas.addEventListener('click', () => { if (show) clock = 4.8; });     // jump to the reveal

  window.addEventListener('pointermove', wake);
  window.addEventListener('pointerdown', e => {
    wake();
    if (!e.target.closest('#btn-sound')) sound.resume();
  });
  window.addEventListener('keydown', e => {
    wake();
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target.tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k !== 'm') sound.resume();
    if (k === 'u') $('file').click();
    else if (k === 'n') { e.preventDefault(); askName(); }
    else if (k === 'r') replay();
    else if (k === 's') save();
    else if (k === 'm') toggleSound();
  });

  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => { e.preventDefault(); openFile(e.dataTransfer.files[0]); });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 150);
  });
}

/* ------------------------------------------------------------------ start */
wireUp();
showSoundState();
resize();
wake();
const first = params.get('photo') || window.PHOTO_SRC;
if (first) loadPhoto(first); else $('welcome').hidden = false;
requestAnimationFrame(frame);

// A tiny handle for testing from the browser console, e.g. droneShow.seek(14)
window.droneShow = {
  seek(t) { clock = ((t % LOOP) + LOOP) % LOOP; },
  pause(v = true) { paused = v; },
  info() {
    return show && { drones: show.drones.length, spacing: +show.sp.toFixed(2), time: +clock.toFixed(2),
      face: show.face, box: show.box, separated: analysis.separated, soundRunning: sound.running };
  }
};
})();
