import type { Floor, PlumbDevice, PlumbKind, PlumbRun, Project, Pt, Room } from "../types";
import { inPoly, floorElevations } from "./elecPlan";
import { pointsForRoom } from "./geometry";
import { uid } from "./id";
import { analyzePlumb, emptyPlumbPlan, isFixture, limitsOf, PLUMB, SUPPLY_DIAMS, sizeOf, type PlumbAnalysis } from "./plumbing";

// ───────────────────────── Grille de routage ─────────────────────────

export interface Grid {
  floorId: string;
  cell: number;
  nx: number;
  ny: number;
  x0: number;
  y0: number;
  /** Numéro de la pièce de chaque case (−1 = hors du bâti). */
  room: Int16Array;
}

/** Grille de 10 cm : seules les cases à l'intérieur d'une pièce sont praticables. */
export function buildGrid(floor: Floor): Grid {
  const scale = floor.planScale || 40;
  const cell = Math.max(2, scale / 10);
  const polys = floor.rooms.map((r) => pointsForRoom(r, scale)).filter((p) => p.length >= 3);
  if (!polys.length) return { floorId: floor.id, cell, nx: 0, ny: 0, x0: 0, y0: 0, room: new Int16Array(0) };
  const xs = polys.flat().map((p) => p.x);
  const ys = polys.flat().map((p) => p.y);
  const x0 = Math.min(...xs) - cell;
  const y0 = Math.min(...ys) - cell;
  const nx = Math.ceil((Math.max(...xs) + cell - x0) / cell) + 1;
  const ny = Math.ceil((Math.max(...ys) + cell - y0) / cell) + 1;
  const room = new Int16Array(nx * ny).fill(-1);
  polys.forEach((poly, i) => {
    const px = poly.map((p) => p.x);
    const py = poly.map((p) => p.y);
    const [ax, bx, ay, by] = [Math.min(...px), Math.max(...px), Math.min(...py), Math.max(...py)];
    for (let cy = Math.max(0, Math.floor((ay - y0) / cell)); cy <= Math.min(ny - 1, Math.ceil((by - y0) / cell)); cy++)
      for (let cx = Math.max(0, Math.floor((ax - x0) / cell)); cx <= Math.min(nx - 1, Math.ceil((bx - x0) / cell)); cx++) {
        if (room[cy * nx + cx] >= 0) continue;
        if (inPoly({ x: x0 + (cx + 0.5) * cell, y: y0 + (cy + 0.5) * cell }, poly)) room[cy * nx + cx] = i;
      }
  });
  return { floorId: floor.id, cell, nx, ny, x0, y0, room };
}

const cellCenter = (g: Grid, idx: number): Pt => ({ x: g.x0 + ((idx % g.nx) + 0.5) * g.cell, y: g.y0 + (Math.floor(idx / g.nx) + 0.5) * g.cell });

/** Case praticable la plus proche d'un point (−1 s'il n'y en a aucune à moins de 6 m). */
export function nearestOpen(g: Grid, p: Pt): number {
  if (!g.nx) return -1;
  const cx = Math.min(g.nx - 1, Math.max(0, Math.floor((p.x - g.x0) / g.cell)));
  const cy = Math.min(g.ny - 1, Math.max(0, Math.floor((p.y - g.y0) / g.cell)));
  if (g.room[cy * g.nx + cx] >= 0) return cy * g.nx + cx;
  let best = -1;
  let bd = Infinity;
  const R = 60;
  for (let y = Math.max(0, cy - R); y <= Math.min(g.ny - 1, cy + R); y++)
    for (let x = Math.max(0, cx - R); x <= Math.min(g.nx - 1, cx + R); x++) {
      if (g.room[y * g.nx + x] < 0) continue;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (d < bd) {
        bd = d;
        best = y * g.nx + x;
      }
    }
  return best;
}

class Heap {
  private a: number[] = [];
  private k: number[] = [];
  get size() {
    return this.a.length;
  }
  push(key: number, val: number) {
    this.a.push(val);
    this.k.push(key);
    let i = this.a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.k[p] <= this.k[i]) break;
      [this.k[p], this.k[i]] = [this.k[i], this.k[p]];
      [this.a[p], this.a[i]] = [this.a[i], this.a[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const top: [number, number] = [this.k[0], this.a[0]];
    const lk = this.k.pop()!;
    const la = this.a.pop()!;
    if (this.a.length) {
      this.k[0] = lk;
      this.a[0] = la;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.a.length && this.k[l] < this.k[m]) m = l;
        if (r < this.a.length && this.k[r] < this.k[m]) m = r;
        if (m === i) break;
        [this.k[m], this.k[i]] = [this.k[i], this.k[m]];
        [this.a[m], this.a[i]] = [this.a[i], this.a[m]];
        i = m;
      }
    }
    return top;
  }
}

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/**
 * Plus court chemin à angle droit entre une case et un ensemble de cases d'arrivée.
 * Coûts : 1 par case (10 cm), un virage coûte `turnPen`, la traversée d'une paroi coûte `wallPen`.
 */
export function route(g: Grid, start: number, goals: Set<number>, wallPen: number, turnPen = 4): number[] | null {
  if (start < 0 || !g.nx) return null;
  const N = g.nx * g.ny;
  const dist = new Float32Array(N * 4).fill(Infinity);
  const prev = new Int32Array(N * 4).fill(-1);
  const h = new Heap();
  for (let d = 0; d < 4; d++) {
    dist[start * 4 + d] = 0;
    h.push(0, start * 4 + d);
  }
  while (h.size) {
    const [c, s] = h.pop();
    if (c > dist[s]) continue;
    const cellI = s >> 2;
    const d = s & 3;
    if (goals.has(cellI)) {
      const out: number[] = [];
      let cur = s;
      while (cur !== -1) {
        const ci = cur >> 2;
        if (out[out.length - 1] !== ci) out.push(ci);
        cur = prev[cur];
      }
      return out.reverse();
    }
    const cx = cellI % g.nx;
    const cy = Math.floor(cellI / g.nx);
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const x = cx + DX[nd];
      const y = cy + DY[nd];
      if (x < 0 || y < 0 || x >= g.nx || y >= g.ny) continue;
      const ni = y * g.nx + x;
      if (g.room[ni] < 0) continue;
      const step = 1 + (nd !== d && cellI !== start ? turnPen : 0) + (g.room[ni] !== g.room[cellI] ? wallPen : 0);
      const ns = ni * 4 + nd;
      const nc = c + step;
      if (nc < dist[ns]) {
        dist[ns] = nc;
        prev[ns] = s;
        h.push(nc, ns);
      }
    }
  }
  return null;
}

/** Points d'angle d'un chemin de cases, calés sur les centres des appareils de départ et d'arrivée. Renvoie le tracé complet. */
export function cellsToPolyline(g: Grid, cells: number[], a: Pt, b: Pt): Pt[] {
  const pts: Pt[] = cells.map((c) => cellCenter(g, c));
  const corners: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const dx1 = Math.sign(pts[i].x - pts[i - 1].x);
    const dy1 = Math.sign(pts[i].y - pts[i - 1].y);
    const dx2 = Math.sign(pts[i + 1].x - pts[i].x);
    const dy2 = Math.sign(pts[i + 1].y - pts[i].y);
    if (dx1 !== dx2 || dy1 !== dy2) corners.push(pts[i]);
  }
  if (pts.length > 1) corners.push(pts[pts.length - 1]);
  const poly = corners.map((p) => ({ ...p }));
  // calage sur les appareils : le premier / dernier tronçon reste droit
  const align = (i0: number, i1: number, target: Pt) => {
    const horizontal = Math.abs(poly[i0].y - poly[i1].y) < Math.abs(poly[i0].x - poly[i1].x);
    if (poly.length > 2) {
      if (horizontal) poly[i1].y = target.y;
      else poly[i1].x = target.x;
    }
    poly[i0] = { ...target };
  };
  if (poly.length >= 2) {
    align(0, 1, a);
    align(poly.length - 1, poly.length - 2, b);
  } else poly.push({ ...b });
  return poly;
}

// ───────────────────────── Outils géométriques ─────────────────────────

const mpx = (f: Floor) => f.planScale || 40;
const dM = (f: Floor, a: Pt, b: Pt) => (Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) / mpx(f);

export interface Edge {
  a: Pt;
  b: Pt;
  len: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  idx: number;
}

/** Murs d'une pièce avec leur normale dirigée vers l'intérieur. */
export function roomEdges(poly: Pt[]): Edge[] {
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let nx = -uy;
    let ny = ux;
    const mid = { x: (a.x + b.x) / 2 + nx * 3, y: (a.y + b.y) / 2 + ny * 3 };
    if (!inPoly(mid, poly)) {
      nx = -nx;
      ny = -ny;
    }
    return { a, b, len, ux, uy, nx, ny, idx: i };
  });
}

/** Rotation (°) d'un appareil posé contre ce mur : son devant regarde vers l'intérieur de la pièce. */
export const edgeRot = (e: Edge) => {
  const r = (Math.atan2(e.uy, e.ux) * 180) / Math.PI;
  return -e.uy * e.nx + e.ux * e.ny >= 0 ? r : r + 180;
};

interface Box {
  poly: Pt[];
}
function boxPoly(x: number, y: number, w: number, d: number, rotDeg: number, scale: number): Pt[] {
  const r = (rotDeg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const hw = (w / 2) * scale;
  const hd = (d / 2) * scale;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([u, v]) => ({ x: x + u * c - v * s, y: y + u * s + v * c }));
}
const overlap = (A: Pt[], B: Pt[]) => {
  const ctr = (P: Pt[]) => ({ x: P.reduce((s, p) => s + p.x, 0) / 4, y: P.reduce((s, p) => s + p.y, 0) / 4 });
  const sample = (P: Pt[]) => [ctr(P), ...P.map((p, i) => ({ x: (p.x * 0.9 + ctr(P).x * 0.1), y: (p.y * 0.9 + ctr(P).y * 0.1) + i * 0 }))];
  return sample(A).some((p) => inPoly(p, B)) || sample(B).some((p) => inPoly(p, A));
};

/** Pose des appareils contre les murs d'une pièce, en cherchant la place la plus proche d'un point (`hub`). */
function placeInRoom(room: Room, floor: Floor, kinds: PlumbKind[], taken: Box[], hub: Pt): PlumbDevice[] {
  const scale = mpx(floor);
  const poly = pointsForRoom(room, scale);
  if (poly.length < 3) return [];
  const edges = roomEdges(poly);
  const out: PlumbDevice[] = [];
  let last: Pt | null = null;
  for (const kind of kinds) {
    const sp = PLUMB[kind];
    let best: { dev: PlumbDevice; poly: Pt[]; score: number } | null = null;
    for (const e of edges) {
      if (e.len < sp.w * scale + 4) continue;
      const rot = edgeRot(e);
      for (let t = (sp.w / 2) * scale + 2; t <= e.len - (sp.w / 2) * scale - 2; t += scale * 0.1) {
        const off = (sp.d / 2) * scale + 1.5;
        const x = e.a.x + e.ux * t + e.nx * off;
        const y = e.a.y + e.uy * t + e.ny * off;
        const bp = boxPoly(x, y, sp.w, sp.d, rot, scale);
        if (!bp.every((p) => inPoly({ x: (p.x * 0.98 + x * 0.02), y: (p.y * 0.98 + y * 0.02) }, poly))) continue;
        if (taken.some((b) => overlap(bp, b.poly)) || out.some((o, i) => overlap(bp, boxPoly(o.x, o.y, sizeOf(o).w, sizeOf(o).d, o.rot ?? 0, scale)) && i >= 0)) continue;
        const target: Pt = (last as Pt | null) ?? hub;
        const score: number = Math.hypot(x - target.x, y - target.y);
        if (!best || score < best.score) {
          // l'appareil regarde vers l'intérieur : son axe « profondeur » suit la normale du mur
          best = { dev: { id: uid(), kind, x, y, rot }, poly: bp, score };
        }
      }
    }
    if (best) {
      out.push(best.dev);
      last = { x: best.dev.x, y: best.dev.y };
    }
  }
  return out;
}

/** Appareils par défaut d'une pièce, selon son type et sa surface. */
export function defaultKinds(room: Room): PlumbKind[] {
  const a = room.areaM2 || room.length * room.width;
  switch (room.type) {
    case "wc":
      return a >= 1.6 ? ["wc", "lave_mains"] : ["wc"];
    case "sdb":
      if (a >= 8) return ["double_douche", "double_vasque", "baignoire"];
      if (a >= 6.5) return ["douche", "lavabo", "baignoire"];
      return ["douche", "lavabo"];
    case "sde":
      return ["douche", "lavabo"];
    case "cuisine":
      return ["evier", "lave_vaisselle"];
    case "buanderie":
      return ["lave_linge"];
    default:
      return [];
  }
}

// ───────────────────────── Arbre d'évacuation ─────────────────────────

interface TRun {
  id: string;
  fromId: string;
  toId: string;
  pts: Pt[];
  diameter: number;
}

function segCells(g: Grid, a: Pt, b: Pt): number[] {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (g.cell * 0.5)));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const y = a.y + ((b.y - a.y) * i) / n;
    const cx = Math.floor((x - g.x0) / g.cell);
    const cy = Math.floor((y - g.y0) / g.cell);
    if (cx < 0 || cy < 0 || cx >= g.nx || cy >= g.ny) continue;
    const idx = cy * g.nx + cx;
    if (g.room[idx] >= 0 && out[out.length - 1] !== idx) out.push(idx);
  }
  return out;
}

function closestOnSeg(p: Pt, a: Pt, b: Pt): { pt: Pt; d: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  const pt = { x: a.x + dx * t, y: a.y + dy * t };
  return { pt, d: Math.hypot(p.x - pt.x, p.y - pt.y) };
}

// ───────────────────────── Placement automatique ─────────────────────────

export interface AutoOptions {
  /** Pose aussi les appareils par défaut dans chaque pièce (sinon : on garde ceux déjà placés). */
  place: boolean;
  /** Choisit la meilleure place pour l'arrivée, le ballon, les nourrices et la chute (sinon : on garde celles déjà placées). */
  optimizeInfra: boolean;
}

export interface AutoPlumbResult {
  devices: Map<string, PlumbDevice[]>;
  runs: PlumbRun[];
  analysis: PlumbAnalysis;
  summary: string[];
}

const TECH = new Set(["buanderie", "cellier", "garage"]);
const NOISY = new Set(["chambre", "salon", "sejour", "salle_manger", "bureau"]);

export function autoPlumb(project: Project, opt: AutoOptions): AutoPlumbResult | null {
  const floors = [...project.floors].sort((a, b) => a.level - b.level);
  if (!floors.some((f) => f.rooms.length)) return null;
  const ground = floors[0];
  const plan = project.plumbPlan ?? emptyPlumbPlan();
  const L = limitsOf(plan);
  const grids = new Map(floors.map((f) => [f.id, buildGrid(f)]));
  const polysOf = (f: Floor) => f.rooms.map((r) => pointsForRoom(r, mpx(f)));
  const insideAny = (f: Floor, p: Pt) => polysOf(f).some((poly) => poly.length >= 3 && inPoly(p, poly));
  const roomOfPt = (f: Floor, p: Pt) => f.rooms.find((r) => inPoly(p, pointsForRoom(r, mpx(f))));

  // ── 1. Appareils
  const devs = new Map<string, PlumbDevice[]>(floors.map((f) => [f.id, opt.place ? [] : (f.plumbDevices ?? []).map((d) => ({ ...d }))]));
  const hubRoom = ground.rooms.find((r) => TECH.has(r.type)) ?? floors.flatMap((f) => f.rooms).find((r) => TECH.has(r.type));
  const wetRooms = floors.flatMap((f) => f.rooms.filter((r) => defaultKinds(r).length).map((r) => ({ f, r })));
  const hubFloor = hubRoom ? (floors.find((f) => f.rooms.some((r) => r.id === hubRoom.id)) ?? ground) : ground;
  const centroid = (poly: Pt[]) => ({ x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length });
  const hub: Pt = hubRoom
    ? centroid(pointsForRoom(hubRoom, mpx(hubFloor)))
    : wetRooms.length
      ? { x: wetRooms.reduce((s, w) => s + centroid(pointsForRoom(w.r, mpx(w.f))).x, 0) / wetRooms.length, y: wetRooms.reduce((s, w) => s + centroid(pointsForRoom(w.r, mpx(w.f))).y, 0) / wetRooms.length }
      : { x: 0, y: 0 };

  if (opt.place) {
    for (const f of floors) {
      const taken: Box[] = [];
      for (const r of f.rooms) {
        const kinds = defaultKinds(r);
        if (!kinds.length) continue;
        const placed = placeInRoom(r, f, kinds, taken, hub);
        for (const d of placed) taken.push({ poly: boxPoly(d.x, d.y, sizeOf(d).w, sizeOf(d).d, d.rot ?? 0, mpx(f)) });
        devs.get(f.id)!.push(...placed);
      }
    }
  }

  const all = () => floors.flatMap((f) => (devs.get(f.id) ?? []).map((d) => ({ d, f })));
  const fixtures = () => all().filter((x) => isFixture(x.d.kind) || x.d.kind === "pac");
  if (!fixtures().length) return null;

  // ── 2. Infrastructure : arrivée, ballon, nourrices, chute, égout
  const drop = (kinds: PlumbKind[]) => {
    for (const f of floors) devs.set(f.id, (devs.get(f.id) ?? []).filter((d) => !kinds.includes(d.kind)));
  };
  if (opt.optimizeInfra) drop(["arrivee", "ballon", "pac", "nourrice_ef", "nourrice_ecs", "chute", "egout", "jonction"]);
  else drop(["jonction"]);

  const wallPoint = (f: Floor, room: Room, near: Pt, d: number, w: number): { x: number; y: number; rot: number } | null => {
    const scale = mpx(f);
    const poly = pointsForRoom(room, scale);
    if (poly.length < 3) return null;
    let best: { x: number; y: number; rot: number; s: number } | null = null;
    for (const e of roomEdges(poly)) {
      if (e.len < w * scale + 4) continue;
      for (let t = (w / 2) * scale + 2; t <= e.len - (w / 2) * scale - 2; t += scale * 0.25) {
        const off = (d / 2) * scale + 1.5;
        const x = e.a.x + e.ux * t + e.nx * off;
        const y = e.a.y + e.uy * t + e.ny * off;
        if (!inPoly({ x, y }, poly)) continue;
        const s = Math.hypot(x - near.x, y - near.y);
        if (!best || s < best.s) best = { x, y, rot: edgeRot(e), s };
      }
    }
    return best;
  };

  const fixturePos = (f: Floor) => (devs.get(f.id) ?? []).filter((d) => isFixture(d.kind) || d.kind === "pac" || d.kind === "ballon");

  // Local technique : pièce du rez-de-chaussée qui minimise la distance aux appareils (ou pièce technique existante)
  const techCandidates = ground.rooms.filter((r) => !NOISY.has(r.type));
  const costTo = (f: Floor, p: Pt) => {
    let s = 0;
    for (const x of all()) {
      if (!(isFixture(x.d.kind) || x.d.kind === "pac")) continue;
      s += dM(f, p, x.d) + (x.f.id !== f.id ? 3 : 0);
    }
    return s;
  };
  const roomScore = (r: Room) => {
    const c = centroid(pointsForRoom(r, mpx(ground)));
    return costTo(ground, c) - (TECH.has(r.type) ? 15 : 0) + (r.type === "wc" ? 4 : 0);
  };
  const techRoom = hubRoom && ground.rooms.some((r) => r.id === hubRoom.id) ? hubRoom : [...(techCandidates.length ? techCandidates : ground.rooms)].sort((a, b) => roomScore(a) - roomScore(b))[0];

  const ex = (k: PlumbKind) => all().find((x) => x.d.kind === k);
  const put = (f: Floor, kind: PlumbKind, pos: { x: number; y: number; rot?: number }, label?: string) => {
    const d: PlumbDevice = { id: uid(), kind, x: pos.x, y: pos.y, rot: pos.rot ?? 0, label };
    devs.get(f.id)!.push(d);
    return d;
  };

  const techC = techRoom ? centroid(pointsForRoom(techRoom, mpx(ground))) : hub;
  if (techRoom) {
    if (!ex("ballon")) {
      const p = wallPoint(ground, techRoom, techC, 0.6, 0.6);
      if (p) put(ground, "ballon", p);
    }
    const bal = ex("ballon");
    const near = bal ? { x: bal.d.x, y: bal.d.y } : techC;
    if (!ex("arrivee")) {
      // l'arrivée d'eau se place contre un mur extérieur de la pièce technique
      const poly = pointsForRoom(techRoom, mpx(ground));
      const edges = roomEdges(poly);
      const extIdx = techRoom.exteriorEdges?.length ? techRoom.exteriorEdges : edges.map((e) => e.idx);
      const cand = edges.filter((e) => extIdx.includes(e.idx));
      const e = (cand.length ? cand : edges).sort((a, b) => Math.hypot((a.a.x + a.b.x) / 2 - near.x, (a.a.y + a.b.y) / 2 - near.y) - Math.hypot((b.a.x + b.b.x) / 2 - near.x, (b.a.y + b.b.y) / 2 - near.y))[0];
      if (e) {
        const p = { x: (e.a.x + e.b.x) / 2 + e.nx * 6, y: (e.a.y + e.b.y) / 2 + e.ny * 6 };
        put(ground, "arrivee", p);
      }
    }
    for (const k of ["nourrice_ef", "nourrice_ecs"] as const) {
      if (ex(k)) continue;
      const p = wallPoint(ground, techRoom, near, 0.15, 0.4);
      if (p) put(ground, k, p);
    }
  }

  // Nourrices des étages : à l'aplomb de celles du rez-de-chaussée quand c'est possible, sinon dans la pièce la plus proche des appareils
  for (const f of floors.slice(1)) {
    const fx = fixturePos(f);
    if (!fx.length) continue;
    for (const k of ["nourrice_ef", "nourrice_ecs"] as const) {
      if ((devs.get(f.id) ?? []).some((d) => d.kind === k)) continue;
      const g0 = (devs.get(ground.id) ?? []).find((d) => d.kind === k);
      const ctr = { x: fx.reduce((s, d) => s + d.x, 0) / fx.length, y: fx.reduce((s, d) => s + d.y, 0) / fx.length };
      if (g0 && insideAny(f, g0)) {
        put(f, k, { x: g0.x, y: g0.y });
        continue;
      }
      const target = g0 ?? ctr;
      const r = roomOfPt(f, ctr) ?? f.rooms[0];
      const p = r ? wallPoint(f, r, target, 0.15, 0.4) : null;
      if (p) put(f, k, p);
    }
  }

  // ── Chute : position à l'aplomb sur tous les étages, contre un mur, qui minimise les distances (WC pondérés)
  const euFix = all().filter((x) => (isFixture(x.d.kind) || x.d.kind === "pac" || x.d.kind === "ballon") && PLUMB[x.d.kind].eu > 0);
  const w8 = (k: PlumbKind) => (k === "wc" ? 2 : k === "ballon" || k === "pac" ? 0.5 : k === "double_douche" ? 1.2 : 1);
  const exteriorDist = (p: Pt) => {
    const ep: Pt[] = [];
    for (const r of ground.rooms) {
      const poly = pointsForRoom(r, mpx(ground));
      const ei = r.exteriorEdges ?? [];
      ei.forEach((i) => ep.push({ x: (poly[i].x + poly[(i + 1) % poly.length].x) / 2, y: (poly[i].y + poly[(i + 1) % poly.length].y) / 2 }));
    }
    if (!ep.length) return 0;
    return Math.min(...ep.map((q) => dM(ground, p, q)));
  };
  const chuteCands: Pt[] = [];
  for (const r of ground.rooms) {
    if (NOISY.has(r.type)) continue;
    const scale = mpx(ground);
    for (const e of roomEdges(pointsForRoom(r, scale)))
      for (let t = scale * 0.3; t < e.len - scale * 0.3; t += scale * 0.4) {
        const p = { x: e.a.x + e.ux * t + e.nx * scale * 0.18, y: e.a.y + e.uy * t + e.ny * scale * 0.18 };
        if (floors.slice(1).every((f) => !fixturePos(f).length || insideAny(f, p))) chuteCands.push(p);
      }
  }
  if (!chuteCands.length) for (const r of ground.rooms) chuteCands.push(centroid(pointsForRoom(r, mpx(ground))));
  const stackCost = (p: Pt, set: typeof euFix) =>
    set.reduce((s, x) => {
      const d = dM(x.f, x.d, p);
      const lim = L.maxEu[(PLUMB[x.d.kind].eu || 40) as 32 | 40 | 50 | 100] ?? 8;
      return s + w8(x.d.kind) * (d + (x.f.id !== ground.id ? 1.5 : 0)) + 30 * Math.max(0, d * 0.85 - lim);
    }, 0) + exteriorDist(p);
  const bestCand = (set: typeof euFix) => {
    let best = chuteCands[0];
    let bc = Infinity;
    for (const c of chuteCands) {
      const s = stackCost(c, set);
      if (s < bc) {
        bc = s;
        best = c;
      }
    }
    return { p: best, cost: bc };
  };
  const stackPts: Pt[] = [];
  const existingChute = ex("chute");
  if (existingChute && !opt.optimizeInfra) {
    for (const x of all().filter((q) => q.d.kind === "chute" && q.f.id === ground.id)) stackPts.push({ x: x.d.x, y: x.d.y });
    if (!stackPts.length) stackPts.push({ x: existingChute.d.x, y: existingChute.d.y });
  } else if (euFix.length) {
    const one = bestCand(euFix);
    let chosen = [one.p];
    // deux chutes si l'appareil le plus éloigné est trop loin (longueur d'évacuation)
    if (euFix.length >= 4) {
      const far = [...euFix].sort((a, b) => dM(a.f, a.d, one.p) - dM(b.f, b.d, one.p))[euFix.length - 1];
      if (dM(far.f, far.d, one.p) > L.maxEu[40] * 1.4) {
        const seed2 = far.d;
        const A: typeof euFix = [];
        const B: typeof euFix = [];
        for (const x of euFix) (Math.hypot(x.d.x - one.p.x, x.d.y - one.p.y) <= Math.hypot(x.d.x - seed2.x, x.d.y - seed2.y) ? A : B).push(x);
        if (A.length && B.length) {
          const a = bestCand(A);
          const b = bestCand(B);
          if (a.cost + b.cost + 14 < one.cost) chosen = [a.p, b.p];
        }
      }
    }
    stackPts.push(...chosen);
  }
  // égout : au droit du mur extérieur le plus proche de chaque chute
  const egoutFor = (p: Pt): Pt => {
    let best: Pt | null = null;
    let bd = Infinity;
    for (const r of ground.rooms) {
      const poly = pointsForRoom(r, mpx(ground));
      const ei = r.exteriorEdges?.length ? r.exteriorEdges : poly.map((_, i) => i);
      for (const i of ei) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const c = closestOnSeg(p, a, b);
        if (c.d < bd) {
          bd = c.d;
          best = c.pt;
        }
      }
    }
    return best ?? p;
  };
  {
    const have = new Set<string>();
    for (const sp of stackPts) {
      for (const f of floors) {
        const needs = f.id === ground.id || fixturePos(f).some((d) => PLUMB[d.kind].eu > 0);
        if (needs && !((devs.get(f.id) ?? []).some((d) => d.kind === "chute" && Math.hypot(d.x - sp.x, d.y - sp.y) < 6))) put(f, "chute", sp);
      }
      const key = `${Math.round(sp.x)}:${Math.round(sp.y)}`;
      if (!have.has(key)) {
        have.add(key);
        const e = egoutFor(sp);
        if (!(devs.get(ground.id) ?? []).some((d) => d.kind === "egout" && Math.hypot(d.x - e.x, d.y - e.y) < 30)) put(ground, "egout", e);
      }
    }
  }
  if (!ex("egout") && ex("chute")) {
    const c = ex("chute")!;
    put(ground, "egout", egoutFor(c.d));
  }

  // ── 3. Tracés
  const runs: PlumbRun[] = [];
  const keptManual = (plan.runs ?? []).filter((r) => r.manual && !opt.optimizeInfra && !opt.place);
  const devById = () => {
    const m = new Map<string, { d: PlumbDevice; f: Floor }>();
    for (const x of all()) m.set(x.d.id, x);
    return m;
  };
  let byId = devById();
  const manualKeys = new Set(keptManual.filter((r) => byId.has(r.fromId) && byId.has(r.toId)).map((r) => `${r.net}:${r.fromId}:${r.toId}`));
  for (const r of keptManual) if (byId.has(r.fromId) && byId.has(r.toId)) runs.push(r);
  const hasManualInto = (net: string, id: string) => keptManual.some((r) => r.net === net && r.toId === id);
  const hasManualFrom = (net: string, id: string) => keptManual.some((r) => r.net === net && r.fromId === id);
  void manualKeys;

  const wallPen = Math.max(0, L.wallPenaltyM) * 10;
  const mkRun = (net: PlumbRun["net"], fromId: string, toId: string, pts: Pt[], floorId: string, diameter: number, material: PlumbRun["material"]): PlumbRun => ({
    id: uid(),
    net,
    fromId,
    toId,
    points: pts.slice(1, -1).map((p) => ({ floorId, x: p.x, y: p.y })),
    diameter,
    material,
    ortho: true,
  });
  const supplyMat = project.settings.sanitaire.supplyMaterial === "multicouche" ? "multicouche" : "per";

  const routeSimple = (f: Floor, a: Pt, b: Pt): Pt[] => {
    const g = grids.get(f.id)!;
    const sa = nearestOpen(g, a);
    const sb = nearestOpen(g, b);
    const cells = sa >= 0 && sb >= 0 ? route(g, sa, new Set([sb]), wallPen) : null;
    if (cells) return cellsToPolyline(g, cells, a, b);
    return [a, { x: b.x, y: a.y }, b];
  };

  byId = devById();
  const sources = {
    ef: (f: Floor) => (devs.get(f.id) ?? []).find((d) => d.kind === "nourrice_ef") ?? all().find((x) => x.d.kind === "arrivee")?.d,
    ecs: (f: Floor) => (devs.get(f.id) ?? []).find((d) => d.kind === "nourrice_ecs") ?? all().find((x) => x.d.kind === "nourrice_ecs")?.d ?? all().find((x) => x.d.kind === "ballon")?.d,
  };
  const arrivee = all().find((x) => x.d.kind === "arrivee");
  const ballon = all().find((x) => x.d.kind === "ballon");
  const nEfG = all().find((x) => x.d.kind === "nourrice_ef" && x.f.id === ground.id);
  const nEcsG = all().find((x) => x.d.kind === "nourrice_ecs" && x.f.id === ground.id);

  const addSupply = (net: "ef" | "ecs", from: { d: PlumbDevice; f: Floor }, to: { d: PlumbDevice; f: Floor }) => {
    if (runs.some((r) => r.net === net && r.fromId === from.d.id && r.toId === to.d.id)) return;
    if (from.f.id !== to.f.id) {
      // colonne montante : même position, étage différent
      runs.push({ id: uid(), net, fromId: from.d.id, toId: to.d.id, points: [], diameter: 20, material: supplyMat, ortho: true });
      return;
    }
    const pts = routeSimple(from.f, from.d, to.d);
    runs.push(mkRun(net, from.d.id, to.d.id, pts, from.f.id, 16, supplyMat));
  };

  // réseau principal : arrivée → ballon, arrivée → nourrice EF, ballon → nourrice ECS
  if (arrivee && ballon && !hasManualInto("ef", ballon.d.id)) addSupply("ef", arrivee, ballon);
  if (arrivee && nEfG && !hasManualInto("ef", nEfG.d.id)) addSupply("ef", arrivee, nEfG);
  if (ballon && nEcsG && !hasManualInto("ecs", nEcsG.d.id)) addSupply("ecs", ballon, nEcsG);
  for (const f of floors.slice(1)) {
    const ne = (devs.get(f.id) ?? []).find((d) => d.kind === "nourrice_ef");
    const nc = (devs.get(f.id) ?? []).find((d) => d.kind === "nourrice_ecs");
    if (ne && nEfG && !hasManualInto("ef", ne.id)) addSupply("ef", nEfG, { d: ne, f });
    if (nc && nEcsG && !hasManualInto("ecs", nc.id)) addSupply("ecs", nEcsG, { d: nc, f });
  }
  // appareils : une alimentation par point d'eau, depuis la nourrice de l'étage (ou l'arrivée / le ballon à défaut)
  for (const x of all()) {
    const sp = PLUMB[x.d.kind];
    if (!(isFixture(x.d.kind) || x.d.kind === "pac")) continue;
    if (sp.ef && !hasManualInto("ef", x.d.id)) {
      const s = sources.ef(x.f);
      if (s) {
        const sf = all().find((q) => q.d.id === s.id)!;
        addSupply("ef", sf, x);
      }
    }
    if (sp.ecs && !hasManualInto("ecs", x.d.id)) {
      const s = sources.ecs(x.f);
      if (s) {
        const sf = all().find((q) => q.d.id === s.id)!;
        addSupply("ecs", sf, x);
      }
    }
  }

  // évacuations : un arbre par chute et par étage
  const chuteByFloor = (f: Floor) => (devs.get(f.id) ?? []).filter((d) => d.kind === "chute");
  const egoutDev = all().find((x) => x.d.kind === "egout");
  const newJunctions: { d: PlumbDevice; f: Floor }[] = [];
  for (const f of floors) {
    const g = grids.get(f.id)!;
    const chs = chuteByFloor(f);
    const euList = (devs.get(f.id) ?? []).filter((d) => (isFixture(d.kind) || d.kind === "pac" || d.kind === "ballon") && PLUMB[d.kind].eu > 0 && !hasManualFrom("eu", d.id));
    if (!chs.length) continue;
    // liaison chute (rez-de-chaussée) → égout
    if (f.id === ground.id && egoutDev) {
      for (const c of chs) {
        if (hasManualFrom("eu", c.id)) continue;
        const near = [...all().filter((x) => x.d.kind === "egout")].sort((a, b) => Math.hypot(a.d.x - c.x, a.d.y - c.y) - Math.hypot(b.d.x - c.x, b.d.y - c.y))[0];
        const pts = routeSimple(f, c, near.d);
        runs.push(mkRun("eu", c.id, near.d.id, pts, f.id, 100, "pvc"));
      }
    }
    // appareils rattachés à la chute la plus proche
    const assign = new Map<string, PlumbDevice[]>(chs.map((c) => [c.id, []]));
    for (const d of euList) {
      const c = [...chs].sort((a, b) => Math.hypot(a.x - d.x, a.y - d.y) - Math.hypot(b.x - d.x, b.y - d.y))[0];
      assign.get(c.id)!.push(d);
    }
    for (const c of chs) {
      const list = assign.get(c.id)!;
      list.sort((a, b) => (a.kind === "wc" ? -1 : b.kind === "wc" ? 1 : 0) || Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y));
      const tree: TRun[] = [];
      const devPos = new Map<string, Pt>([[c.id, { x: c.x, y: c.y }]]);
      for (const d of list) {
        const dp = { x: d.x, y: d.y };
        const sa = nearestOpen(g, dp);
        // cases de l'arbre : tous les tracés déjà posés + la chute
        const owner = new Map<number, { run: TRun; seg: number }>();
        for (const tr of tree) for (let s = 0; s < tr.pts.length - 1; s++) for (const ci of segCells(g, tr.pts[s], tr.pts[s + 1])) if (!owner.has(ci)) owner.set(ci, { run: tr, seg: s });
        const devCells = new Map<number, string>();
        for (const [id, p] of devPos) {
          const ci = nearestOpen(g, p);
          if (ci >= 0) devCells.set(ci, id);
        }
        const goals = new Set<number>([...owner.keys(), ...devCells.keys()]);
        const cells = sa >= 0 && goals.size ? route(g, sa, goals, wallPen) : null;
        if (!cells) {
          // repli : tracé en L jusqu'à la chute
          const pts = [dp, { x: c.x, y: dp.y }, { x: c.x, y: c.y }];
          tree.push({ id: uid(), fromId: d.id, toId: c.id, pts, diameter: PLUMB[d.kind].eu });
          continue;
        }
        const goalCell = cells[cells.length - 1];
        const hitDev = devCells.get(goalCell);
        if (hitDev) {
          const to = devPos.get(hitDev)!;
          const pts = cellsToPolyline(g, cells, dp, to);
          tree.push({ id: uid(), fromId: d.id, toId: hitDev, pts, diameter: PLUMB[d.kind].eu });
          continue;
        }
        const own = owner.get(goalCell)!;
        const gc = cellCenter(g, goalCell);
        // point de piquage = projection sur le segment touché
        const cl = closestOnSeg(gc, own.run.pts[own.seg], own.run.pts[own.seg + 1]);
        const J: PlumbDevice = { id: uid(), kind: "jonction", x: cl.pt.x, y: cl.pt.y };
        newJunctions.push({ d: J, f });
        devPos.set(J.id, { x: J.x, y: J.y });
        const R = own.run;
        const run1: TRun = { id: uid(), fromId: R.fromId, toId: J.id, pts: [...R.pts.slice(0, own.seg + 1), { x: J.x, y: J.y }], diameter: R.diameter };
        const run2: TRun = { id: uid(), fromId: J.id, toId: R.toId, pts: [{ x: J.x, y: J.y }, ...R.pts.slice(own.seg + 1)], diameter: R.diameter };
        tree.splice(tree.indexOf(R), 1, run1, run2);
        tree.push({ id: uid(), fromId: d.id, toId: J.id, pts: cellsToPolyline(g, cells, dp, { x: J.x, y: J.y }), diameter: PLUMB[d.kind].eu });
      }
      for (const tr of tree) runs.push({ ...mkRun("eu", tr.fromId, tr.toId, tr.pts, f.id, tr.diameter, "pvc") });
    }
  }
  for (const j of newJunctions) devs.get(j.f.id)!.push(j.d);

  // ── 4. Diamètres : repris de l'analyse (débits, appareils en amont)
  const tmp: Project = {
    ...project,
    floors: project.floors.map((f) => ({ ...f, plumbDevices: devs.get(f.id) ?? [] })),
    plumbPlan: { runs, limits: plan.limits ?? emptyPlumbPlan().limits },
  };
  const an0 = analyzePlumb(tmp);
  for (const r of runs) {
    const i = an0.runs[r.id];
    if (!i) continue;
    if (r.net === "eu") r.diameter = Math.max(r.diameter, i.recDiam);
    else r.diameter = (SUPPLY_DIAMS.find((d) => d >= i.recDiam) ?? 25) as number;
    if (r.net !== "eu" && r.material === "multicouche" && r.diameter > 25) r.diameter = 25;
  }
  const analysis = analyzePlumb({ ...tmp, plumbPlan: { runs, limits: tmp.plumbPlan!.limits } });
  const total = (n: PlumbRun["net"]) => runs.filter((r) => r.net === n).reduce((s, r) => s + (analysis.runs[r.id]?.length ?? 0), 0);
  const summary = [
    `${all().filter((x) => isFixture(x.d.kind) || x.d.kind === "pac").length} appareil(s), ${stackPts.length || chuteByFloor(ground).length} chute(s), local technique : ${techRoom?.name ?? "—"}.`,
    `Eau froide ${total("ef").toFixed(1)} m · eau chaude ${total("ecs").toFixed(1)} m · évacuation ${total("eu").toFixed(1)} m (hors ventilation primaire).`,
  ];
  void elevOf;
  return { devices: devs, runs, analysis, summary };
}
const elevOf = floorElevations;

/** Recalcule le tracé d'un tube entre ses deux appareils (même étage) : chemin le plus court, peu de virages, peu de parois traversées. */
export function rerouteRun(project: Project, run: PlumbRun): PlumbRun {
  const devs = new Map<string, { d: PlumbDevice; f: Floor }>();
  for (const f of project.floors) for (const d of f.plumbDevices ?? []) devs.set(d.id, { d, f });
  const a = devs.get(run.fromId);
  const b = devs.get(run.toId);
  if (!a || !b || a.f.id !== b.f.id) return run;
  const g = buildGrid(a.f);
  const L = limitsOf(project.plumbPlan);
  const sa = nearestOpen(g, a.d);
  const sb = nearestOpen(g, b.d);
  const cells = sa >= 0 && sb >= 0 ? route(g, sa, new Set([sb]), Math.max(0, L.wallPenaltyM) * 10) : null;
  const pts = cells ? cellsToPolyline(g, cells, a.d, b.d) : [{ x: a.d.x, y: a.d.y }, { x: b.d.x, y: a.d.y }, { x: b.d.x, y: b.d.y }];
  return { ...run, ortho: true, manual: false, points: pts.slice(1, -1).map((p) => ({ floorId: a.f.id, x: p.x, y: p.y })) };
}

/** Aimante un appareil au mur le plus proche (dos au mur, face vers la pièce) s'il en est à moins de 30 cm. */
export function snapToWall(floor: Floor, kind: PlumbKind, p: Pt, size: { w: number; d: number }): { x: number; y: number; rot: number } | null {
  const scale = mpx(floor);
  const room = floor.rooms.find((r) => inPoly(p, pointsForRoom(r, scale)));
  if (!room) return null;
  const poly = pointsForRoom(room, scale);
  let best: { x: number; y: number; rot: number; dist: number } | null = null;
  for (const e of roomEdges(poly)) {
    const t = (p.x - e.a.x) * e.ux + (p.y - e.a.y) * e.uy;
    const dist = (p.x - e.a.x) * e.nx + (p.y - e.a.y) * e.ny;
    const half = (size.w / 2) * scale;
    if (dist < 0 || dist > (size.d / 2 + 0.3) * scale || e.len < size.w * scale) continue;
    const tc = Math.min(e.len - half - 1, Math.max(half + 1, t));
    const off = (size.d / 2) * scale + 1.5;
    if (!best || dist < best.dist) best = { x: e.a.x + e.ux * tc + e.nx * off, y: e.a.y + e.uy * tc + e.ny * off, rot: edgeRot(e), dist };
  }
  void kind;
  return best ? { x: best.x, y: best.y, rot: best.rot } : null;
}

/** Crée les tubes qui manquent (eau froide, eau chaude, évacuation) pour un appareil, ou pour tous si `onlyId` est absent. */
export function connectMissing(project: Project, onlyId?: string): PlumbRun[] {
  const plan = project.plumbPlan ?? emptyPlumbPlan();
  const all: { d: PlumbDevice; f: Floor }[] = project.floors.flatMap((f) => (f.plumbDevices ?? []).map((d) => ({ d, f })));
  const created: PlumbRun[] = [];
  const runsNow = () => [...plan.runs, ...created];
  const hasInto = (net: PlumbRun["net"], id: string) => runsNow().some((r) => r.net === net && r.toId === id);
  const hasFrom = (net: PlumbRun["net"], id: string) => runsNow().some((r) => r.net === net && r.fromId === id);
  const nearest = (kind: PlumbKind, ref: { d: PlumbDevice; f: Floor }, sameFloor: boolean) =>
    all
      .filter((x) => x.d.kind === kind && (!sameFloor || x.f.id === ref.f.id))
      .sort((a, b) => Math.hypot(a.d.x - ref.d.x, a.d.y - ref.d.y) - Math.hypot(b.d.x - ref.d.x, b.d.y - ref.d.y))[0];
  const mat = project.settings.sanitaire.supplyMaterial === "multicouche" ? "multicouche" : "per";
  const mk = (net: PlumbRun["net"], from: { d: PlumbDevice; f: Floor } | undefined, to: { d: PlumbDevice; f: Floor }) => {
    if (!from || from.d.id === to.d.id) return;
    const run: PlumbRun = {
      id: uid(),
      net,
      fromId: net === "eu" ? to.d.id : from.d.id,
      toId: net === "eu" ? from.d.id : to.d.id,
      points: [],
      diameter: net === "eu" ? (to.d.kind === "chute" ? 100 : PLUMB[to.d.kind].eu || 40) : 16,
      material: net === "eu" ? "pvc" : mat,
      ortho: true,
    };
    const tmp: Project = { ...project, plumbPlan: { runs: [...plan.runs, ...created, run], limits: plan.limits } };
    created.push(rerouteRun(tmp, run));
  };
  for (const x of all) {
    if (onlyId && x.d.id !== onlyId) continue;
    const sp = PLUMB[x.d.kind];
    const needsWater = isFixture(x.d.kind) || x.d.kind === "pac";
    if (needsWater && sp.ef && !hasInto("ef", x.d.id)) mk("ef", nearest("nourrice_ef", x, true) ?? nearest("arrivee", x, false), x);
    if (needsWater && sp.ecs && !hasInto("ecs", x.d.id)) mk("ecs", nearest("nourrice_ecs", x, true) ?? nearest("ballon", x, false), x);
    if (x.d.kind === "ballon" && !hasInto("ef", x.d.id)) mk("ef", nearest("nourrice_ef", x, true) ?? nearest("arrivee", x, false), x);
    if (x.d.kind === "nourrice_ef" && !hasInto("ef", x.d.id)) mk("ef", nearest("arrivee", x, false) ?? all.find((q) => q.d.kind === "nourrice_ef" && q.d.id !== x.d.id), x);
    if (x.d.kind === "nourrice_ecs" && !hasInto("ecs", x.d.id)) mk("ecs", nearest("ballon", x, false) ?? all.find((q) => q.d.kind === "nourrice_ecs" && q.d.id !== x.d.id), x);
    const eu = (isFixture(x.d.kind) || x.d.kind === "pac" || x.d.kind === "ballon") && sp.eu > 0;
    if (eu && !hasFrom("eu", x.d.id)) mk("eu", nearest("chute", x, true) ?? nearest("egout", x, false), x);
    if (x.d.kind === "chute" && x.f.id === project.floors[0]?.id && !hasFrom("eu", x.d.id) && !all.some((q) => q.d.kind === "chute" && q.f.level < x.f.level)) mk("eu", nearest("egout", x, false), x);
  }
  return created;
}
