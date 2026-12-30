// v0.157.0: draws a planned build (plans.mjs cells) as a picture, so the model that designed it can look at it before
// anything is placed. Three views: straight from the front, the front from the right, the back from the left.
import fs from "node:fs";
import { encodePng } from "./png.mjs";
import { solidBlock } from "./plans.mjs";

const COLORS = JSON.parse(fs.readFileSync(new URL("./blockcolors.json", import.meta.url), "utf8"));   // average colours: side, top
const rgb = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
const colorOf = (id) => { const [a, b] = String(COLORS[id] || "b0a090").split(" "); return [rgb(a), rgb(b || a)]; };

/** The parts of one cell that are filled: [x0, y0, z0, x1, y1, z1] in 0..1. */
export function boxesOf(c) {
  const id = c.id, p = c.props || {};
  if (/_slab$/.test(id)) return p.type === "top" ? [[0, 0.5, 0, 1, 1, 1]] : [[0, 0, 0, 1, 0.5, 1]];
  if (/_stairs$/.test(id)) {
    const up = p.half === "top", low = up ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1], [a, b] = up ? [0, 0.5] : [0.5, 1];
    // plan z grows away from the front; "+z" in the props means towards the front
    return [low, { "+x": [0.5, a, 0, 1, b, 1], "-x": [0, a, 0, 0.5, b, 1], "+z": [0, a, 0, 1, b, 0.5], "-z": [0, a, 0.5, 1, b, 1] }[p.facing] || [0, a, 0, 1, b, 0.5]];
  }
  if (/_carpet$|_pressure_plate$/.test(id)) return [[0, 0, 0, 1, 0.08, 1]];
  if (/_trapdoor$/.test(id)) return p.open === "true" ? [{ "+x": [0, 0, 0, 0.18, 1, 1], "-x": [0.82, 0, 0, 1, 1, 1], "+z": [0, 0, 0.82, 1, 1, 1] }[p.facing] || [0, 0, 0, 1, 1, 0.18]] : [p.half === "top" ? [0, 0.82, 0, 1, 1, 1] : [0, 0, 0, 1, 0.18, 1]];
  if (/_door$/.test(id)) return [/x$/.test(p.facing || "") ? [0.4, 0, 0, 0.6, 1, 1] : [0, 0, 0.4, 1, 1, 0.6]];
  if (/_bed$/.test(id)) return [[0, 0, 0, 1, 0.55, 1]];
  if (/_wall$/.test(id)) return [[0.25, 0, 0.25, 0.75, 1, 0.75]];
  if (/_fence$|_fence_gate$|_pane$|^iron_bars$/.test(id)) return [[0.36, 0, 0.36, 0.64, 1, 0.64]];
  if (/^(?:soul_)?lantern$|_banner$|_sign$|^flower_pot$|^bell$/.test(id)) return [[0.3, 0, 0.3, 0.7, 0.65, 0.7]];
  if (/candle$|torch$|^chain$|^end_rod$|_button$/.test(id)) return [[0.42, 0, 0.42, 0.58, 0.8, 0.58]];
  if (!solidBlock(id) && !/leaves$|glass$/.test(id)) return [[0.25, 0, 0.25, 0.75, 0.7, 0.75]];
  return [[0, 0, 0, 1, 1, 1]];
}

/** One view into buf at column x0. turn = 1 straight from the front, 0 the front from the right, 2 the back from the left. */
function view(buf, W, H, x0, vw, plan, turn) {
  const { w, d, h } = plan, back = turn === 2, S = 0.5, C = 0.866, m = 2;
  // on the screen: u to the right, v down, depth towards the viewer
  const at = turn === 1 ? (x, y, z) => [x, -y - z * 0.3, y * 0.3 - z] : (x, y, z) => { const X = back ? w - x : x, Z = back ? d - z : z; return [(X + Z) * C, (X - Z) * S - y, X - Z + y * 0.9]; };
  const cs = [[-m, 0], [w + m, 0]].flatMap(([x]) => [[x, 0, -m], [x, 0, d + m], [x, h, -m], [x, h, d + m]]).map((p) => at(...p));
  const u0 = Math.min(...cs.map((p) => p[0])), u1 = Math.max(...cs.map((p) => p[0])), v0 = Math.min(...cs.map((p) => p[1])), v1 = Math.max(...cs.map((p) => p[1]));
  const k = Math.min((vw - 12) / (u1 - u0), (H - 12) / (v1 - v0)), ox = x0 + (vw - (u1 - u0) * k) / 2 - u0 * k, oy = (H - (v1 - v0) * k) / 2 - v0 * k;
  const zb = new Float32Array(vw * H).fill(-1e9);
  const quad = (p, e1, e2, col, shade, edge) => {   // p + s e1 + t e2
    const [a, b, c] = [at(...p), at(p[0] + e1[0], p[1] + e1[1], p[2] + e1[2]), at(p[0] + e2[0], p[1] + e2[1], p[2] + e2[2])];
    const P = [a[0] * k + ox, a[1] * k + oy, a[2]], A = [(b[0] - a[0]) * k, (b[1] - a[1]) * k, b[2] - a[2]], B = [(c[0] - a[0]) * k, (c[1] - a[1]) * k, c[2] - a[2]];
    const det = A[0] * B[1] - A[1] * B[0]; if (Math.abs(det) < 1e-6) return;
    const xs = [P[0], P[0] + A[0], P[0] + B[0], P[0] + A[0] + B[0]], ys = [P[1], P[1] + A[1], P[1] + B[1], P[1] + A[1] + B[1]];
    const ea = 0.7 / Math.max(1, Math.hypot(A[0], A[1])), eb = 0.7 / Math.max(1, Math.hypot(B[0], B[1]));
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(H - 1, Math.ceil(Math.max(...ys))); y++) for (let x = Math.max(x0, Math.floor(Math.min(...xs))); x <= Math.min(x0 + vw - 1, Math.ceil(Math.max(...xs))); x++) {
      const dx = x + 0.5 - P[0], dy = y + 0.5 - P[1], s = (dx * B[1] - dy * B[0]) / det, t = (dy * A[0] - dx * A[1]) / det;
      if (s < -0.001 || t < -0.001 || s > 1.001 || t > 1.001) continue;
      const z = P[2] + s * A[2] + t * B[2], i = y * vw + x - x0;
      if (z <= zb[i]) continue;
      zb[i] = z;
      const q = edge && (s < ea || t < eb || s > 1 - ea || t > 1 - eb) ? shade * 0.8 : shade, o = (y * W + x) * 3;
      for (let j = 0; j < 3; j++) buf[o + j] = Math.max(0, Math.min(255, col[j] * q));
    }
  };
  // the visible sides: the top, the front (or the back) and the right (or the left) one
  const box = (x, y, z, [a, b, c, e, f, g], [side, top], hide = [false, false, false], edge = true) => {
    const X0 = x + a, X1 = x + e, Y0 = y + b, Y1 = y + f, Z0 = z + c, Z1 = z + g;
    if (!hide[0]) quad([X0, Y1, Z0], [X1 - X0, 0, 0], [0, 0, Z1 - Z0], top, 1.03, edge);
    if (!hide[1]) quad([X0, Y0, back ? Z1 : Z0], [X1 - X0, 0, 0], [0, Y1 - Y0, 0], side, 0.88, edge);
    if (!hide[2]) quad([back ? X0 : X1, Y0, Z0], [0, 0, Z1 - Z0], [0, Y1 - Y0, 0], side, 0.7, edge);
  };
  for (let x = -m; x < w + m; x++) for (let z = -m; z < d + m; z++) { const g = (x + z) % 2 ? [122, 168, 84] : [116, 161, 79]; quad([x, 0, z], [1, 0, 0], [0, 0, 1], g, 1, false); }
  const solid = new Set(plan.cells.filter((c) => solidBlock(c.id)).map((c) => `${c.x},${c.y},${c.z}`)), has = (x, y, z) => solid.has(`${x},${y},${z}`);
  for (const c of plan.cells) {
    const hide = solidBlock(c.id) ? [has(c.x, c.y + 1, c.z), has(c.x, c.y, c.z + (back ? 1 : -1)), has(c.x + (back ? -1 : 1), c.y, c.z)] : undefined;
    for (const b of boxesOf(c)) box(c.x, c.y, c.z, b, colorOf(c.id), hide);
  }
}

/** The plan as a PNG buffer: the front, the front from the right, the back from the left. */
export function drawPlan(plan, { width = 1260, height = 460 } = {}) {
  const buf = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const o = (y * width + x) * 3, t = y / height; buf[o] = 178 + 40 * t; buf[o + 1] = 208 + 24 * t; buf[o + 2] = 240; }
  const third = Math.floor(width / 3);
  [1, 0, 2].forEach((turn, i) => view(buf, width, height, i * third, third - 3, plan, turn));
  for (let y = 0; y < height; y++) for (const x of [third, 2 * third]) buf.fill(255, (y * width + x - 3) * 3, (y * width + x) * 3);
  return encodePng({ width, height, data: buf });
}

/** The front as letters, for a model that cannot read pictures: { legend, rows (top first) }. */
export function frontMap(plan) {
  const near = new Map(), names = [];
  for (const c of plan.cells) { const k = `${c.x},${c.y}`, o = near.get(k); if (!o || c.z < o.z) near.set(k, c); }
  const letter = (id) => { let i = names.indexOf(id); if (i < 0) i = names.push(id) - 1; return "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[i] || "?"; };
  const rows = [];
  for (let y = plan.h - 1; y >= 0; y--) rows.push(Array.from({ length: plan.w }, (_, x) => { const c = near.get(`${x},${y}`); return c ? letter(c.id) : "."; }).join(""));
  return { rows, legend: names.map((id) => `${letter(id)}=${id}`).join(" ") };
}

/** What is wrong with a plan that can be counted: [text]. */
export function planFlaws(plan) {
  const out = [], at = new Map(plan.cells.map((c) => [`${c.x},${c.y},${c.z}`, c])), seen = new Set();
  let loose = 0; const spots = [];
  for (const c of plan.cells) {
    const k0 = `${c.x},${c.y},${c.z}`; if (seen.has(k0)) continue;
    const group = [c]; seen.add(k0); let ground = false;
    for (let i = 0; i < group.length; i++) { const g = group[i]; if (g.y === 0) ground = true;
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (Math.abs(x) + Math.abs(y) + Math.abs(z) < 3) { const k = `${g.x + x},${g.y + y},${g.z + z}`; if (at.has(k) && !seen.has(k)) { seen.add(k); group.push(at.get(k)); } } }
    if (!ground) { loose += group.length; spots.push(`${c.id} at ${c.x} ${c.y} ${c.z}`); }
  }
  if (loose) out.push(`${loose} blocks float in the air without touching the rest (${spots.slice(0, 3).join(", ")})`);
  const kinds = new Set(plan.cells.map((c) => c.id.replace(/_(stairs|slab|wall|fence|planks|log)$/, "")));
  if (kinds.size < 3) out.push(`only ${kinds.size} material${kinds.size > 1 ? "s" : ""}: it looks flat`);
  for (const r of (plan.closed || []).filter((r) => r.door).slice(0, 3)) out.push(`a closed room (${r.n} places to stand, one at ${r.x} ${r.y} ${r.z}) has no way in or out: whoever is inside is trapped; give it a doorway 2 high`);
  if (plan.errors?.length) out.push(`left out: ${plan.errors.slice(0, 6).join("; ")}`);
  return out;
}
