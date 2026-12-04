import type { IsolantProduct, Pt, Room } from "../types";

/** Une pente de toit qui descend jusqu'à un mur de la pièce : pied-droit (hauteur du mur sous la pente) et inclinaison. */
export interface RampantDef {
  /** Pied-droit : hauteur du mur vertical à l'aplomb du bas de la pente, en cm. */
  kneeCm: number;
  /** Inclinaison de la pente par rapport à l'horizontale, en degrés. */
  angleDeg: number;
}

/** Composition d'un rampant, du toit vers la pièce : chevrons + isolant entre, isolant sous chevrons, frein-vapeur, ossature, placo. */
export interface RampantSpec {
  rafterHeightMm: number;
  rafterWidthMm: number;
  rafterSpacingCm: number;
  /** Isolant posé entre les chevrons (une partie de l'épaisseur est « dans » les chevrons). */
  isoBetweenId: string;
  /** Isolant croisé sous les chevrons, qui coupe le pont thermique du bois ("" = aucun). */
  isoUnderId: string;
  vaporBarrier: boolean;
  /** Entraxe des fourrures F530 (ossature du placo sous les chevrons). */
  furringSpacingCm: number;
  /** Deux plaques de placo superposées sur les rampants. */
  doublePlaco: boolean;
  /** Isoler aussi la partie de plafond plat (au-dessus du faîtage bas) avec `isoFlatId`. */
  flatInsulated: boolean;
  isoFlatId: string;
}

export const DEFAULT_RAMPANT_SPEC: RampantSpec = {
  rafterHeightMm: 200,
  rafterWidthMm: 60,
  rafterSpacingCm: 60,
  isoBetweenId: "lv032-200",
  isoUnderId: "lv032-100",
  vaporBarrier: true,
  furringSpacingCm: 50,
  doublePlaco: false,
  flatInsulated: false,
  isoFlatId: "lv032-200",
};

export const specOf = (room: Room): RampantSpec => ({ ...DEFAULT_RAMPANT_SPEC, ...(room.rampantSpec ?? {}) });

/** Hauteur minimale réglementaire d'une surface habitable (loi Carrez) : 1,80 m. */
export const CARREZ_MIN_H = 1.8;

export const hasRampants = (room: Room) => Object.keys(room.rampants ?? {}).length > 0;

export interface RoofRegion {
  edge: number;
  kneeM: number;
  angleDeg: number;
  /** Polygone (m) de la partie de pièce couverte par cette pente. */
  poly: Pt[];
  planM2: number;
  /** Surface réelle de la pente (plan ÷ cos(inclinaison)) : c'est ce que l'on couvre de placo et d'isolant. */
  slopeM2: number;
  /** Distance horizontale du mur jusqu'au point où la pente atteint la hauteur sous plafond. */
  runM: number;
  /** Longueur de la pente, du mur au faîtage (ou au plafond plat). */
  slopeLenM: number;
  /** Largeur de la pente, mesurée le long du mur. */
  widthM: number;
  rafterCount: number;
  habitableM2: number;
}

export interface RoofModel {
  scale: number;
  H: number;
  regions: RoofRegion[];
  flat: { poly: Pt[]; m2: number };
  floorM2: number;
  rampantM2: number;
  flatM2: number;
  /** Surface à finir (placo, peinture) au-dessus de la pièce : pentes + plafond plat. */
  ceilingM2: number;
  volume: number;
  habitableM2: number;
  lowM2: number;
  /** Hauteur moyenne de chaque paroi (m) : un mur sous la pente est plus bas, un pignon est un trapèze. */
  edgeHeights: number[];
  maxH: number;
}

export function roomScaleOf(room: Room): number {
  const pts = room.points;
  if (pts && pts.length >= 3 && room.areaM2 > 0.05) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[(i + 1) % pts.length];
      a += pts[i].x * q.y - q.x * pts[i].y;
    }
    const s = Math.sqrt(Math.abs(a) / 2 / room.areaM2);
    if (Number.isFinite(s) && s > 1e-6) return s;
  }
  return 40;
}

const area = (p: Pt[]) => {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i].x * q.y - q.x * p[i].y;
  }
  return Math.abs(a) / 2;
};
const centroid = (p: Pt[]): Pt => {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    const f = p[i].x * q.y - q.x * p[i].y;
    a += f;
    cx += (p[i].x + q.x) * f;
    cy += (p[i].y + q.y) * f;
  }
  return Math.abs(a) < 1e-12 ? (p[0] ?? { x: 0, y: 0 }) : { x: cx / (3 * a), y: cy / (3 * a) };
};

/** Garde la partie du polygone où ax·x + ay·y + c ≥ 0. */
function clipHalf(poly: Pt[], ax: number, ay: number, c: number): Pt[] {
  if (poly.length === 0) return poly;
  const out: Pt[] = [];
  const v = (q: Pt) => ax * q.x + ay * q.y + c;
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const sc = v(cur);
    const sp = v(prev);
    if (sc >= 0) {
      if (sp < 0) {
        const t = sp / (sp - sc);
        out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
      }
      out.push(cur);
    } else if (sp >= 0) {
      const t = sp / (sp - sc);
      out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
    }
  }
  return out;
}

/** Hauteur sous plafond ou sous pente en tout point de la pièce (modèle utilisé aussi par la 3D). */
export function ceilingHeightAt(model: Pick<RoofModel, "H"> & { lines: { ax: number; ay: number; c: number }[] }, p: Pt): number {
  let h = model.H;
  for (const l of model.lines) h = Math.min(h, l.ax * p.x + l.ay * p.y + l.c);
  return h;
}

export interface RoofLine {
  edge: number;
  ax: number;
  ay: number;
  c: number;
  kneeM: number;
  tan: number;
  cos: number;
  /** Normale vers l'intérieur de la pièce et direction du mur. */
  n: Pt;
  u: Pt;
  P: Pt;
}

/** Plans de pente de la pièce : f(p) = ax·x + ay·y + c donne la hauteur de la pente au point p (en m, plan en m). */
export function roofLines(room: Room, scale = roomScaleOf(room)): { lines: RoofLine[]; pts: Pt[] } {
  const raw = room.points && room.points.length >= 3 ? room.points : [];
  const pts = raw.map((p) => ({ x: p.x / scale, y: p.y / scale }));
  const lines: RoofLine[] = [];
  if (pts.length < 3) return { lines, pts };
  let a2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[(i + 1) % pts.length];
    a2 += pts[i].x * q.y - q.x * pts[i].y;
  }
  const ccw = a2 >= 0;
  for (const [k, def] of Object.entries(room.rampants ?? {})) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= pts.length) continue;
    const P = pts[i];
    const Q = pts[(i + 1) % pts.length];
    const len = Math.hypot(Q.x - P.x, Q.y - P.y);
    if (len < 1e-6) continue;
    const u = { x: (Q.x - P.x) / len, y: (Q.y - P.y) / len };
    const n = ccw ? { x: -u.y, y: u.x } : { x: u.y, y: -u.x };
    const ang = Math.min(80, Math.max(5, def.angleDeg || 35));
    const tan = Math.tan((ang * Math.PI) / 180);
    const knee = Math.max(0, (def.kneeCm ?? 100) / 100);
    // f(p) = knee + ((p − P)·n)·tan
    const ax = n.x * tan;
    const ay = n.y * tan;
    const c = knee - (P.x * ax + P.y * ay);
    lines.push({ edge: i, ax, ay, c, kneeM: knee, tan, cos: Math.cos((ang * Math.PI) / 180), n, u, P });
  }
  return { lines, pts };
}

export function roofModel(room: Room, scaleIn?: number): RoofModel | null {
  if (!hasRampants(room)) return null;
  const scale = scaleIn ?? roomScaleOf(room);
  const { lines, pts } = roofLines(room, scale);
  if (!lines.length || pts.length < 3) return null;
  const H = Math.max(0.5, room.height || 2.5);
  const floorM2 = area(pts);

  const regions: RoofRegion[] = [];
  let volume = 0;
  let habitable = 0;
  const spec = specOf(room);
  for (const li of lines) {
    let poly = pts;
    // sous le plafond plat…
    poly = clipHalf(poly, -li.ax, -li.ay, H - li.c);
    // …et là où CETTE pente est la plus basse
    for (const lj of lines) {
      if (lj === li) continue;
      poly = clipHalf(poly, lj.ax - li.ax, lj.ay - li.ay, lj.c - li.c);
    }
    const planM2 = area(poly);
    if (planM2 < 1e-4) continue;
    const cen = centroid(poly);
    volume += planM2 * Math.min(H, li.ax * cen.x + li.ay * cen.y + li.c);
    const hab = clipHalf(poly, li.ax, li.ay, li.c - CARREZ_MIN_H);
    const habM2 = area(hab);
    habitable += habM2;
    const dMax = Math.max(...poly.map((p) => (p.x - li.P.x) * li.n.x + (p.y - li.P.y) * li.n.y));
    const proj = poly.map((p) => (p.x - li.P.x) * li.u.x + (p.y - li.P.y) * li.u.y);
    const widthM = Math.max(...proj) - Math.min(...proj);
    const slopeLenM = Math.max(0, dMax) / li.cos;
    regions.push({
      edge: li.edge,
      kneeM: li.kneeM,
      angleDeg: Math.atan(li.tan) * (180 / Math.PI),
      poly,
      planM2,
      slopeM2: planM2 / li.cos,
      runM: Math.max(0, dMax),
      slopeLenM,
      widthM,
      rafterCount: Math.ceil(widthM / Math.max(0.2, spec.rafterSpacingCm / 100)) + 1,
      habitableM2: habM2,
    });
  }
  // partie plate : partout où aucune pente n'a atteint le plafond
  let flat = pts;
  for (const li of lines) flat = clipHalf(flat, li.ax, li.ay, li.c - H);
  const flatM2 = area(flat);
  volume += flatM2 * H;
  if (H >= CARREZ_MIN_H) habitable += flatM2;

  // hauteur moyenne de chaque paroi : on échantillonne le long de la paroi
  const edgeHeights = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const N = 48;
    let sum = 0;
    for (let s = 0; s <= N; s++) {
      const t = s / N;
      const x = p.x + (q.x - p.x) * t;
      const y = p.y + (q.y - p.y) * t;
      let h = H;
      for (const li of lines) {
        const d = Math.max(0, (x - li.P.x) * li.n.x + (y - li.P.y) * li.n.y);
        h = Math.min(h, li.kneeM + d * li.tan);
      }
      sum += (s === 0 || s === N ? 0.5 : 1) * h;
    }
    return sum / N;
  });

  const rampantM2 = regions.reduce((a, r) => a + r.slopeM2, 0);
  return {
    scale,
    H,
    regions,
    flat: { poly: flat, m2: flatM2 },
    floorM2,
    rampantM2,
    flatM2,
    ceilingM2: rampantM2 + flatM2,
    volume,
    habitableM2: Math.min(floorM2, habitable),
    lowM2: Math.max(0, floorM2 - habitable),
    edgeHeights,
    maxH: H,
  };
}

/** Hauteur de la pente au bout d'une distance horizontale d du mur (pour les cotes affichées). */
export const rampantHeightAt = (kneeCm: number, angleDeg: number, dM: number) => kneeCm / 100 + dM * Math.tan((angleDeg * Math.PI) / 180);

/** Distance horizontale du mur où la pente atteint une hauteur donnée (1,80 m, hauteur sous plafond…). */
export const rampantRunTo = (kneeCm: number, angleDeg: number, hM: number) => Math.max(0, (hM - kneeCm / 100) / Math.tan((angleDeg * Math.PI) / 180));

export interface RampantThermal {
  betweenMm: number;
  underMm: number;
  woodFraction: number;
  /** R de la couche entre chevrons avec le pont thermique du bois (m².K/W). */
  rBetween: number;
  rUnder: number;
  /** R total du rampant, résistances superficielles et placo comprises. */
  rTotal: number;
}

/** Résistance thermique d'un rampant : bois des chevrons (λ 0,13) en parallèle de l'isolant, puis couche croisée sous les chevrons. */
export function rampantThermal(spec: RampantSpec, isolants: IsolantProduct[]): RampantThermal {
  const find = (id: string) => isolants.find((i) => i.id === id);
  const iso = find(spec.isoBetweenId);
  const under = spec.isoUnderId ? find(spec.isoUnderId) : undefined;
  const betweenMm = Math.min(iso?.thickness ?? 0, spec.rafterHeightMm);
  const f = Math.min(0.5, Math.max(0, spec.rafterWidthMm / (spec.rafterSpacingCm * 10)));
  const rIso = iso ? betweenMm / 1000 / iso.lambda : 0;
  const rWood = betweenMm / 1000 / 0.13;
  const rBetween = betweenMm > 0 ? 1 / ((1 - f) / Math.max(1e-6, rIso) + f / Math.max(1e-6, rWood)) : 0;
  const rUnder = under ? under.thickness / 1000 / under.lambda : 0;
  // Rsi 0,10 + Rse 0,10 (pente ventilée) + placo 13 mm (≈ 0,05)
  const rTotal = 0.1 + 0.1 + 0.05 + rBetween + rUnder;
  return { betweenMm, underMm: under?.thickness ?? 0, woodFraction: f, rBetween, rUnder, rTotal };
}
