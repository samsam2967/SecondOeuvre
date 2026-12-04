import type { Floor, PlumbDevice, PlumbKind, PlumbLimits, PlumbNet, PlumbPlan, PlumbRun, Project } from "../types";
import { floorElevations, roomAt } from "./elecPlan";
import { pointsForRoom as pointsForRoomLocal } from "./geometry";
import type { Issue, Status } from "./vmcPlan";

export type { Issue, Status };

// ───────────────────────── Catalogue des éléments ─────────────────────────

export interface PlumbLineSpec {
  /** Clé du prix dans Matériaux → Sanitaire. */
  key: string;
  name: string;
  qty: number;
}

export interface PlumbSpec {
  label: string;
  short: string;
  color: string;
  group: "appareil" | "infra" | "deco";
  /** Encombrement au sol (m). */
  w: number;
  d: number;
  /** Arrivée d'eau froide / eau chaude à raccorder, et diamètre mini de l'évacuation (0 = aucune). */
  ef: boolean;
  ecs: boolean;
  eu: 0 | 32 | 40 | 50 | 100;
  /** Nombre de robinets (points de puisage). */
  taps: number;
  /** Débit par robinet (l/s). */
  qEf: number;
  qEcs: number;
  /** Débit de base d'évacuation (l/s, EN 12056). */
  du: number;
  /** Montée du tuyau d'alimentation depuis son niveau de pose, et descente de l'évacuation (m). */
  rise: number;
  drop: number;
  /** Flexibles de raccordement. */
  flex: number;
  /** Matériel à acheter pour cet élément (clé de prix + nom + quantité). */
  lines: PlumbLineSpec[];
}

const L = (key: string, name: string, qty = 1): PlumbLineSpec => ({ key, name, qty });

export const PLUMB: Record<PlumbKind, PlumbSpec> = {
  arrivee: { label: "Arrivée d'eau (compteur)", short: "EF", color: "#1d4ed8", group: "infra", w: 0.3, d: 0.3, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 0.3, drop: 0, flex: 0, lines: [L("reducteur_pression", "Réducteur de pression + filtre")] },
  ballon: { label: "Ballon d'eau chaude", short: "BAL", color: "#dc2626", group: "infra", w: 0.6, d: 0.6, ef: true, ecs: false, eu: 32, taps: 0, qEf: 0, qEcs: 0, du: 0.1, rise: 1.0, drop: 0.2, flex: 0, lines: [L("groupe_securite", "Groupe de sécurité ballon")] },
  pac: { label: "PAC air/eau (raccords d'eau)", short: "PAC", color: "#0f766e", group: "infra", w: 1.1, d: 0.45, ef: true, ecs: false, eu: 32, taps: 1, qEf: 0.05, qEcs: 0, du: 0.1, rise: 0.3, drop: 0.2, flex: 0, lines: [L("disconnecteur", "Disconnecteur / clapet anti-retour (PAC)")] },
  nourrice_ef: { label: "Nourrice eau froide", short: "NF", color: "#2563eb", group: "infra", w: 0.4, d: 0.15, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 1.0, drop: 0, flex: 0, lines: [] },
  nourrice_ecs: { label: "Nourrice eau chaude", short: "NC", color: "#ef4444", group: "infra", w: 0.4, d: 0.15, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 1.0, drop: 0, flex: 0, lines: [] },
  chute: { label: "Chute EU/EV (ventilée)", short: "CH", color: "#78716c", group: "infra", w: 0.2, d: 0.2, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 0, drop: 0, flex: 0, lines: [] },
  egout: { label: "Sortie vers regard / égout", short: "RG", color: "#57534e", group: "infra", w: 0.3, d: 0.3, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 0, drop: 0, flex: 0, lines: [] },
  jonction: { label: "Jonction (Y / piquage)", short: "Y", color: "#a8a29e", group: "infra", w: 0.1, d: 0.1, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 0, drop: 0, flex: 0, lines: [] },
  wc: { label: "WC suspendu", short: "WC", color: "#64748b", group: "appareil", w: 0.36, d: 0.55, ef: true, ecs: false, eu: 100, taps: 1, qEf: 0.1, qEcs: 0, du: 2.0, rise: 0.3, drop: 0.3, flex: 0, lines: [L("wc_suspendu", "WC suspendu + abattant"), L("bati_wc", "Bâti-support")] },
  lavabo: { label: "Lavabo / meuble vasque", short: "LV", color: "#0ea5e9", group: "appareil", w: 0.8, d: 0.5, ef: true, ecs: true, eu: 32, taps: 1, qEf: 0.1, qEcs: 0.1, du: 0.5, rise: 0.6, drop: 0.5, flex: 2, lines: [L("meuble_vasque", "Meuble vasque"), L("vasque", "Vasque"), L("mitigeur_vasque", "Mitigeur vasque"), L("siphon", "Siphon lavabo / vasque")] },
  double_vasque: { label: "Double vasque", short: "2LV", color: "#0284c7", group: "appareil", w: 1.4, d: 0.5, ef: true, ecs: true, eu: 40, taps: 2, qEf: 0.1, qEcs: 0.1, du: 1.0, rise: 0.6, drop: 0.5, flex: 4, lines: [L("meuble_vasque", "Meuble vasque"), L("vasque", "Vasque", 2), L("mitigeur_vasque", "Mitigeur vasque", 2), L("siphon", "Siphon lavabo / vasque", 2)] },
  lave_mains: { label: "Lave-mains", short: "LM", color: "#38bdf8", group: "appareil", w: 0.35, d: 0.25, ef: true, ecs: false, eu: 32, taps: 1, qEf: 0.05, qEcs: 0, du: 0.3, rise: 0.8, drop: 0.6, flex: 1, lines: [L("lave_mains", "Lave-mains"), L("mitigeur_lave_mains", "Mitigeur de lave-mains")] },
  bidet: { label: "Bidet", short: "BD", color: "#7dd3fc", group: "appareil", w: 0.4, d: 0.6, ef: true, ecs: true, eu: 32, taps: 1, qEf: 0.1, qEcs: 0.1, du: 0.5, rise: 0.3, drop: 0.3, flex: 2, lines: [L("bidet", "Bidet"), L("mitigeur_bidet", "Mitigeur de bidet"), L("siphon", "Siphon lavabo / vasque")] },
  douche: { label: "Douche", short: "DO", color: "#06b6d4", group: "appareil", w: 0.9, d: 0.9, ef: true, ecs: true, eu: 40, taps: 1, qEf: 0.2, qEcs: 0.2, du: 0.8, rise: 1.2, drop: 0.1, flex: 0, lines: [L("douche_receveur", "Receveur de douche"), L("paroi", "Paroi de douche"), L("mitigeur_douche", "Mitigeur douche thermostatique"), L("apply_etanche_kit", "Kit étanchéité receveur")] },
  double_douche: { label: "Double douche", short: "2DO", color: "#0891b2", group: "appareil", w: 1.6, d: 0.9, ef: true, ecs: true, eu: 50, taps: 2, qEf: 0.2, qEcs: 0.2, du: 1.6, rise: 1.2, drop: 0.1, flex: 0, lines: [L("douche_receveur", "Receveur de douche"), L("paroi", "Paroi de douche"), L("mitigeur_douche", "Mitigeur douche thermostatique", 2), L("apply_etanche_kit", "Kit étanchéité receveur")] },
  baignoire: { label: "Baignoire", short: "BA", color: "#0e7490", group: "appareil", w: 1.7, d: 0.75, ef: true, ecs: true, eu: 40, taps: 1, qEf: 0.33, qEcs: 0.33, du: 0.8, rise: 0.6, drop: 0.1, flex: 0, lines: [L("baignoire", "Baignoire"), L("mitigeur_baignoire", "Mitigeur bain-douche")] },
  evier: { label: "Évier de cuisine", short: "EV", color: "#475569", group: "appareil", w: 1.2, d: 0.6, ef: true, ecs: true, eu: 40, taps: 1, qEf: 0.2, qEcs: 0.2, du: 0.8, rise: 0.6, drop: 0.5, flex: 2, lines: [L("evier", "Évier inox / céramique"), L("mitigeur_evier", "Mitigeur évier"), L("siphon", "Siphon évier"), L("bonde", "Bonde évier")] },
  lave_vaisselle: { label: "Lave-vaisselle", short: "LVA", color: "#94a3b8", group: "appareil", w: 0.6, d: 0.6, ef: true, ecs: false, eu: 40, taps: 1, qEf: 0.1, qEcs: 0, du: 0.8, rise: 0.5, drop: 0.5, flex: 1, lines: [L("kit_lave_linge", "Kit raccordement lave-linge / lave-vaisselle")] },
  lave_linge: { label: "Lave-linge", short: "LL", color: "#94a3b8", group: "appareil", w: 0.6, d: 0.6, ef: true, ecs: false, eu: 40, taps: 1, qEf: 0.2, qEcs: 0, du: 0.8, rise: 0.8, drop: 0.8, flex: 1, lines: [L("kit_lave_linge", "Kit raccordement lave-linge / lave-vaisselle")] },
  robinet_ext: { label: "Robinet extérieur", short: "RE", color: "#22c55e", group: "appareil", w: 0.15, d: 0.15, ef: true, ecs: false, eu: 0, taps: 1, qEf: 0.2, qEcs: 0, du: 0, rise: 0.5, drop: 0, flex: 0, lines: [L("robinet_exterieur", "Robinet extérieur antigel")] },
  seche_serviettes: { label: "Sèche-serviettes", short: "SS", color: "#d6d3d1", group: "deco", w: 0.5, d: 0.1, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 0, drop: 0, flex: 0, lines: [L("seche_serviette", "Sèche-serviettes électrique")] },
  miroir: { label: "Miroir", short: "MI", color: "#d6d3d1", group: "deco", w: 0.6, d: 0.05, ef: false, ecs: false, eu: 0, taps: 0, qEf: 0, qEcs: 0, du: 0, rise: 0, drop: 0, flex: 0, lines: [L("miroir", "Miroir")] },
};

export const PLUMB_GROUPS: { id: PlumbSpec["group"]; label: string; kinds: PlumbKind[] }[] = [
  { id: "appareil", label: "Appareils sanitaires", kinds: ["wc", "lavabo", "double_vasque", "lave_mains", "bidet", "douche", "double_douche", "baignoire", "evier", "lave_vaisselle", "lave_linge", "robinet_ext"] },
  { id: "infra", label: "Réseau : arrivée, production, nourrices, chute", kinds: ["arrivee", "ballon", "pac", "nourrice_ef", "nourrice_ecs", "chute", "egout"] },
  { id: "deco", label: "Autres (comptés, sans raccordement)", kinds: ["seche_serviettes", "miroir"] },
];

export const NET_INFO: Record<PlumbNet, { label: string; short: string; color: string }> = {
  ef: { label: "Eau froide", short: "EF", color: "#2563eb" },
  ecs: { label: "Eau chaude", short: "ECS", color: "#dc2626" },
  eu: { label: "Évacuation EU / EV", short: "EU", color: "#78716c" },
};

export const SUPPLY_DIAMS = [16, 20, 25] as const;
export const EU_DIAMS = [32, 40, 50, 100] as const;
/** Diamètre intérieur (mm) des tubes d'alimentation, selon le diamètre extérieur. */
export const INNER_MM: Record<number, number> = { 16: 12.4, 20: 16, 25: 20.4 };

export const defaultPlumbLimits: PlumbLimits = {
  vMax: 2,
  ecsVolumeL: 3,
  slopeCmPerM: 1.5,
  dropAvailCm: 12,
  maxEu: { 32: 3, 40: 5, 50: 8, 100: 10 },
  wallPenaltyM: 0.6,
};
export const emptyPlumbPlan = (): PlumbPlan => ({ runs: [], limits: structuredClone(defaultPlumbLimits) });

export const limitsOf = (plan?: PlumbPlan): PlumbLimits => ({
  ...defaultPlumbLimits,
  ...(plan?.limits ?? {}),
  maxEu: { ...defaultPlumbLimits.maxEu, ...(plan?.limits?.maxEu ?? {}) },
});

export const specOf = (k: PlumbKind) => PLUMB[k];
export const isFixture = (k: PlumbKind) => PLUMB[k].group === "appareil";
export const isEfSource = (k: PlumbKind) => k === "arrivee" || k === "nourrice_ef";
export const isEcsSource = (k: PlumbKind) => k === "ballon" || k === "nourrice_ecs";

/** Dimensions d'un élément posé (m), en tenant compte d'une taille saisie à la main. */
export const sizeOf = (d: PlumbDevice) => ({ w: d.w ?? PLUMB[d.kind].w, d: d.d ?? PLUMB[d.kind].d });

/** Un tube d'alimentation ou d'évacuation est-il permis entre ces deux éléments ? Renvoie un message d'erreur sinon. */
export function runRule(net: PlumbNet, from: PlumbKind, to: PlumbKind): string | null {
  const sp = PLUMB[to];
  if (net === "ef") {
    if (!isEfSource(from)) return "L'eau froide part de l'arrivée d'eau ou d'une nourrice eau froide.";
    if (to === "ballon" || to === "nourrice_ef" || to === "pac") return null;
    if (isFixture(to) && sp.ef) return null;
    return "Ce point n'a pas d'arrivée d'eau froide.";
  }
  if (net === "ecs") {
    if (!isEcsSource(from)) return "L'eau chaude part du ballon ou d'une nourrice eau chaude.";
    if (to === "nourrice_ecs") return null;
    if (isFixture(to) && sp.ecs) return null;
    return "Ce point n'a pas d'arrivée d'eau chaude.";
  }
  const src = isFixture(from) || from === "ballon" || from === "pac" || from === "jonction" || from === "chute";
  if (!src || (isFixture(from) && PLUMB[from].eu === 0)) return "L'évacuation part d'un appareil (ou d'une jonction / de la chute).";
  if (to === "chute" || to === "egout" || to === "jonction") return null;
  return "L'évacuation arrive à une chute, une jonction ou la sortie d'égout.";
}

// ───────────────────────── Tracés ─────────────────────────

export interface PPt {
  floorId: string;
  x: number;
  y: number;
}

/** Points du tube : appareil de départ, points de passage (avec coudes à angle droit si demandé), appareil d'arrivée. */
export function resolvePts(run: PlumbRun, a: { dev: PlumbDevice; floor: Floor }, b: { dev: PlumbDevice; floor: Floor }): PPt[] {
  const raw: PPt[] = [
    { floorId: a.floor.id, x: a.dev.x, y: a.dev.y },
    ...run.points.map((p) => ({ floorId: p.floorId, x: p.x, y: p.y })),
    { floorId: b.floor.id, x: b.dev.x, y: b.dev.y },
  ];
  const out: PPt[] = [];
  raw.forEach((p, i) => {
    if (i > 0 && run.ortho) {
      const q = raw[i - 1];
      if (q.floorId === p.floorId && Math.abs(q.x - p.x) > 6 && Math.abs(q.y - p.y) > 6) out.push({ floorId: p.floorId, x: p.x, y: q.y });
    }
    out.push(p);
  });
  return out;
}

/** Retire les points confondus ou alignés (le tube ne change pas, il y a moins de points à manipuler). */
export function simplifyPts<T extends { floorId: string; x: number; y: number }>(pts: T[], tol = 0.5): T[] {
  const out: T[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.floorId === p.floorId && Math.hypot(last.x - p.x, last.y - p.y) < tol) continue;
    out.push(p);
  }
  let again = true;
  while (again) {
    again = false;
    for (let i = 1; i < out.length - 1; i++) {
      const a = out[i - 1];
      const b = out[i];
      const c = out[i + 1];
      if (a.floorId !== b.floorId || b.floorId !== c.floorId) continue;
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
      if (Math.abs(cross) < 1 && dot > 0) {
        out.splice(i, 1);
        again = true;
        break;
      }
    }
  }
  return out;
}

// ───────────────────────── Analyse ─────────────────────────

export interface PlumbRunInfo {
  id: string;
  net: PlumbNet;
  /** Longueur totale (m) = horizontale + verticale + montées / descentes aux appareils. */
  length: number;
  horiz: number;
  vert: number;
  rises: number;
  bends: number;
  /** Débit retenu (l/s) après simultanéité (alimentation) ou débit de calcul (évacuation). */
  flow: number;
  taps: number;
  velocity: number;
  recDiam: number;
  /** Volume d'eau chaude cumulé depuis le ballon (L), pour l'eau chaude. */
  volumeL: number;
  status: Status;
  msgs: string[];
  path: PPt[];
  /** Répartition de la longueur par pièce (m, montées comprises) ; clé « __commun » = hors pièce. */
  byRoom: Record<string, number>;
}

export interface PlumbStack {
  ids: string[];
  /** Hauteur de la chute + ventilation primaire (m), Ø100. */
  lengthM: number;
}

export interface PlumbAnalysis {
  runs: Record<string, PlumbRunInfo>;
  devStatus: Record<string, Status>;
  issues: Issue[];
  /** Mètres de tube par réseau et par diamètre (sans perte), ventilation comprise. */
  meters: { ef: Record<number, number>; ecs: Record<number, number>; eu: Record<number, number> };
  bends: number;
  /** Longueur de chaque appareil jusqu'à l'égout et pente nécessaire. */
  euPaths: Record<string, { length: number; dropCm: number; sinkId?: string }>;
  stacks: PlumbStack[];
  ok: boolean;
  deviceCount: number;
}

export interface DevRef {
  dev: PlumbDevice;
  floor: Floor;
}

export const kindName = (d: PlumbDevice) => d.label || PLUMB[d.kind].label;

export function deviceMap(floors: Floor[]): Map<string, DevRef> {
  const m = new Map<string, DevRef>();
  for (const f of floors) for (const d of f.plumbDevices ?? []) m.set(d.id, { dev: d, floor: f });
  return m;
}

/** Diamètre d'évacuation conseillé selon les appareils situés en amont (repère prudent, DTU 60.11 / notice font foi). */
export function recEuDiam(duSum: number, hasWc: boolean, minEu: number): 32 | 40 | 50 | 100 {
  if (hasWc) return 100;
  const byDu = duSum <= 0.6 ? 32 : duSum <= 1.0 ? 40 : duSum <= 3.0 ? 50 : 100;
  const m = Math.max(byDu, minEu);
  return (EU_DIAMS.find((d) => d >= m) ?? 100) as 32 | 40 | 50 | 100;
}

/** Coefficient de simultanéité pour n points de puisage. */
export const simult = (n: number) => (n <= 1 ? 1 : Math.max(0.2, 1 / Math.sqrt(n - 1)));

export function analyzePlumb(project: Project): PlumbAnalysis {
  const plan = project.plumbPlan ?? emptyPlumbPlan();
  const Lm = limitsOf(plan);
  const floors = project.floors;
  const S = project.settings.sanitaire;
  const elev = floorElevations(floors, project.settings.elec.slabM ?? 0.3);
  const devs = deviceMap(floors);
  const runs = plan.runs.filter((r) => devs.has(r.fromId) && devs.has(r.toId));
  const issues: Issue[] = [];
  const push = (level: Status, text: string, ref?: string) => issues.push({ level, text, ref });
  const rank = { ok: 0, warn: 1, error: 2 };

  const roomName = (r: DevRef) => roomAt(r.floor, r.dev)?.name;
  const devName = (id: string) => {
    const d = devs.get(id)!;
    const rn = roomName(d);
    return `${kindName(d.dev)}${rn ? ` (${rn})` : ""}`;
  };

  const byTo = new Map<string, PlumbRun[]>();
  const byFrom = new Map<string, PlumbRun[]>();
  for (const r of runs) {
    byTo.set(r.toId, [...(byTo.get(r.toId) ?? []), r]);
    byFrom.set(r.fromId, [...(byFrom.get(r.fromId) ?? []), r]);
  }

  // ── Chutes : regroupées en colonnes (à l'aplomb d'un étage à l'autre)
  const chutes = [...devs.values()].filter((d) => d.dev.kind === "chute").sort((a, b) => a.floor.level - b.floor.level);
  const stacksRaw: DevRef[][] = [];
  const stackOf = new Map<string, number>();
  for (const c of chutes) {
    const sc = c.floor.planScale || 40;
    let idx = stacksRaw.findIndex((s) => s.some((o) => o.floor.id !== c.floor.id && Math.hypot(o.dev.x - c.dev.x, o.dev.y - c.dev.y) / sc <= 0.35));
    if (idx < 0) {
      const near = stacksRaw.findIndex((s) => s.some((o) => o.floor.id !== c.floor.id && Math.hypot(o.dev.x - c.dev.x, o.dev.y - c.dev.y) / sc <= 2));
      if (near >= 0) {
        const o = stacksRaw[near][0];
        push("warn", `${devName(c.dev.id)} : chute décalée de ${Math.round((Math.hypot(o.dev.x - c.dev.x, o.dev.y - c.dev.y) / sc) * 100)} cm par rapport à celle de « ${o.floor.name} ». Une chute doit être à l'aplomb d'un étage à l'autre.`, c.dev.id);
      }
      stacksRaw.push([c]);
      idx = stacksRaw.length - 1;
    } else stacksRaw[idx].push(c);
    stackOf.set(c.dev.id, idx);
  }
  const lowerOfStack = (id: string): DevRef | undefined => {
    const i = stackOf.get(id);
    if (i === undefined) return undefined;
    return stacksRaw[i][0];
  };
  const stacks: PlumbStack[] = stacksRaw.map((s) => {
    const zBot = Math.min(...s.map((o) => elev.get(o.floor.id) ?? 0));
    const zTop = Math.max(...s.map((o) => (elev.get(o.floor.id) ?? 0) + o.floor.height));
    return { ids: s.map((o) => o.dev.id), lengthM: zTop - zBot + (S.chuteBelowM ?? 0.5) + (S.roofRiseM ?? 1.5) };
  });

  // ── Débits : alimentation (avec simultanéité)
  const memoQ = new Map<string, { q: number; n: number }>();
  const demand = (r: PlumbRun, seen = new Set<string>()): { q: number; n: number } => {
    const hit = memoQ.get(r.id);
    if (hit) return hit;
    if (seen.has(r.id)) return { q: 0, n: 0 };
    seen.add(r.id);
    const to = devs.get(r.toId)!;
    const sp = PLUMB[to.dev.kind];
    let res = { q: 0, n: 0 };
    if (isFixture(to.dev.kind) || to.dev.kind === "pac") {
      res = { q: (r.net === "ef" ? sp.qEf : sp.qEcs) * Math.max(1, sp.taps), n: Math.max(1, sp.taps) };
    } else {
      const children = to.dev.kind === "ballon" && r.net === "ef" ? (byFrom.get(to.dev.id) ?? []).filter((x) => x.net === "ecs") : (byFrom.get(to.dev.id) ?? []).filter((x) => x.net === r.net);
      for (const c of children) {
        const d = demand(c, seen);
        res = { q: res.q + d.q, n: res.n + d.n };
      }
    }
    memoQ.set(r.id, res);
    return res;
  };

  // ── Évacuation : débits de base et appareils en amont
  const duMemo = new Map<string, { du: number; wc: boolean; minEu: number }>();
  const upstream = (devId: string, seen = new Set<string>()): { du: number; wc: boolean; minEu: number } => {
    const hit = duMemo.get(devId);
    if (hit) return hit;
    if (seen.has(devId)) return { du: 0, wc: false, minEu: 0 };
    seen.add(devId);
    const d = devs.get(devId)!;
    const sp = PLUMB[d.dev.kind];
    let res: { du: number; wc: boolean; minEu: number } = { du: sp.du, wc: d.dev.kind === "wc", minEu: sp.eu };
    for (const c of (byTo.get(devId) ?? []).filter((x) => x.net === "eu")) {
      const u = upstream(c.fromId, seen);
      res = { du: res.du + u.du, wc: res.wc || u.wc, minEu: Math.max(res.minEu, u.minEu) };
    }
    duMemo.set(devId, res);
    return res;
  };

  // ── Volume d'eau chaude cumulé depuis le ballon
  const volMemo = new Map<string, number>();
  const infoPre: Record<string, { length: number }> = {};

  const info: Record<string, PlumbRunInfo> = {};
  const meters = { ef: {} as Record<number, number>, ecs: {} as Record<number, number>, eu: {} as Record<number, number> };
  const add = (net: PlumbNet, diam: number, m: number) => {
    meters[net][diam] = (meters[net][diam] ?? 0) + m;
  };
  let bendsTotal = 0;

  for (const r of runs) {
    const a = devs.get(r.fromId)!;
    const b = devs.get(r.toId)!;
    const pts = resolvePts(r, a, b);
    let horiz = 0;
    let vert = 0;
    let bends = 0;
    const byRoom: Record<string, number> = {};
    const addRoom = (id: string | undefined, m: number) => {
      const k = id ?? "__commun";
      byRoom[k] = (byRoom[k] ?? 0) + m;
    };
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      const fp = floors.find((f) => f.id === p.floorId)!;
      const fq = floors.find((f) => f.id === q.floorId)!;
      if (p.floorId === q.floorId) {
        const m = Math.hypot(q.x - p.x, q.y - p.y) / (fp.planScale || 40);
        horiz += m;
        addRoom(roomAt(fp, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })?.id, m);
      } else {
        const m = Math.abs((elev.get(fq.id) ?? 0) - (elev.get(fp.id) ?? 0));
        vert += m;
        addRoom(undefined, m);
        bends += 2;
      }
    }
    for (let i = 2; i < pts.length; i++) {
      const [p, q, s] = [pts[i - 2], pts[i - 1], pts[i]];
      if (p.floorId !== q.floorId || q.floorId !== s.floorId) continue;
      const v1 = { x: q.x - p.x, y: q.y - p.y };
      const v2 = { x: s.x - q.x, y: s.y - q.y };
      const n = Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y);
      if (n > 0 && (v1.x * v2.x + v1.y * v2.y) / n < Math.cos((25 * Math.PI) / 180)) bends++;
    }
    // montées et descentes aux extrémités
    const riseA = r.net === "eu" ? PLUMB[a.dev.kind].drop : PLUMB[a.dev.kind].rise;
    const riseB = r.net === "eu" ? PLUMB[b.dev.kind].drop : PLUMB[b.dev.kind].rise;
    addRoom(roomAt(a.floor, a.dev)?.id, riseA);
    addRoom(roomAt(b.floor, b.dev)?.id, riseB);
    const rises = riseA + riseB;
    const length = horiz + vert + rises;

    const msgs: string[] = [];
    let status: Status = "ok";
    const raise = (s: Status, m: string) => {
      msgs.push(m);
      if (rank[s] > rank[status]) status = s;
    };
    let flow = 0;
    let taps = 0;
    let velocity = 0;
    let recDiam = r.diameter;
    if (r.net === "eu") {
      const u = upstream(r.fromId);
      flow = 0.5 * Math.sqrt(Math.max(u.du, 0.1));
      recDiam = recEuDiam(u.du, u.wc, u.minEu);
      if (r.diameter < recDiam) raise(r.diameter < recDiam && u.wc && r.diameter < 100 ? "error" : "warn", `Diamètre insuffisant : Ø${r.diameter} pour ${u.wc ? "un WC en amont" : `${u.du.toFixed(1)} l/s de débit de base`} — Ø${recDiam} conseillé.`);
    } else {
      const d = demand(r);
      taps = d.n;
      flow = d.q * simult(d.n);
      const di = (INNER_MM[r.diameter] ?? 12.4) / 1000;
      velocity = flow / 1000 / ((Math.PI * di * di) / 4);
      recDiam = SUPPLY_DIAMS.find((dd) => flow / 1000 / ((Math.PI * ((INNER_MM[dd] ?? 12.4) / 1000) ** 2) / 4) <= Lm.vMax) ?? 25;
      if (velocity > Lm.vMax * 1.25) raise("error", `Vitesse de l'eau ${velocity.toFixed(1)} m/s (max ${Lm.vMax}) : bruit et pertes de charge — Ø${recDiam} conseillé.`);
      else if (velocity > Lm.vMax) raise("warn", `Vitesse de l'eau ${velocity.toFixed(1)} m/s (max ${Lm.vMax}) : Ø${recDiam} conseillé.`);
    }

    info[r.id] = { id: r.id, net: r.net, length, horiz, vert, rises, bends, flow, taps, velocity, recDiam, volumeL: 0, status, msgs, path: pts, byRoom };
    infoPre[r.id] = { length };
    add(r.net, r.diameter, length);
    bendsTotal += bends;
  }

  // Volume d'eau chaude cumulé (parcours ballon → point de puisage)
  const volOf = (r: PlumbRun, seen = new Set<string>()): number => {
    if (volMemo.has(r.id)) return volMemo.get(r.id)!;
    if (seen.has(r.id)) return 0;
    seen.add(r.id);
    const di = (INNER_MM[r.diameter] ?? 12.4) / 1000;
    const own = ((Math.PI * di * di) / 4) * infoPre[r.id].length * 1000;
    const parent = (byTo.get(r.fromId) ?? []).find((x) => x.net === "ecs");
    const v = own + (parent ? volOf(parent, seen) : 0);
    volMemo.set(r.id, v);
    return v;
  };
  for (const r of runs.filter((x) => x.net === "ecs")) {
    const i = info[r.id];
    i.volumeL = volOf(r);
    const to = devs.get(r.toId)!;
    if (isFixture(to.dev.kind) && i.volumeL > Lm.ecsVolumeL) {
      const secs = Math.round(i.volumeL / Math.max(0.05, PLUMB[to.dev.kind].qEcs || 0.1));
      i.msgs.push(`${i.volumeL.toFixed(1)} L d'eau à tirer avant l'eau chaude (≈ ${secs} s) : repère ${Lm.ecsVolumeL} L — rapproche le ballon / la nourrice ou réduis le diamètre.`);
      if (i.status === "ok") i.status = "warn";
    }
  }

  // Chemin de chaque appareil jusqu'à l'égout
  const euPaths: PlumbAnalysis["euPaths"] = {};
  for (const d of devs.values()) {
    const sp = PLUMB[d.dev.kind];
    if (!(isFixture(d.dev.kind) || d.dev.kind === "ballon" || d.dev.kind === "pac") || sp.eu === 0) continue;
    let cur = d.dev.id;
    let total = 0;
    let first: PlumbRun | undefined;
    let reached: string | undefined;
    for (let g = 0; g < 60; g++) {
      const cd = devs.get(cur)!;
      if (cd.dev.kind === "egout") {
        reached = cur;
        break;
      }
      let out = (byFrom.get(cur) ?? []).find((x) => x.net === "eu");
      if (!out && cd.dev.kind === "chute") {
        const low = lowerOfStack(cd.dev.id);
        if (low && low.dev.id !== cd.dev.id) {
          cur = low.dev.id;
          continue;
        }
      }
      if (!out) break;
      first = first ?? out;
      total += info[out.id].horiz;
      cur = out.toId;
    }
    euPaths[d.dev.id] = { length: total, dropCm: total * Lm.slopeCmPerM, sinkId: reached };
    if (!first && !reached) continue;
    if (!reached) {
      push("error", `${devName(d.dev.id)} : l'évacuation n'arrive pas jusqu'à la sortie d'égout.`, d.dev.id);
      continue;
    }
    const dia = (first?.diameter ?? sp.eu) as 32 | 40 | 50 | 100;
    const maxL = Lm.maxEu[dia] ?? 8;
    if (total > maxL) push("error", `${devName(d.dev.id)} : ${total.toFixed(1)} m jusqu'à l'égout (repère ${maxL} m en Ø${dia}) — rapproche la chute ou ventile.`, d.dev.id);
    else if (total > maxL * 0.85) push("warn", `${devName(d.dev.id)} : ${total.toFixed(1)} m jusqu'à l'égout, proche du repère (${maxL} m en Ø${dia}).`, d.dev.id);
    if (euPaths[d.dev.id].dropCm > Lm.dropAvailCm) push("error", `${devName(d.dev.id)} : pente impossible — ${total.toFixed(1)} m × ${Lm.slopeCmPerM} cm/m = ${euPaths[d.dev.id].dropCm.toFixed(1)} cm pour ${Lm.dropAvailCm} cm disponibles dans le plancher.`, d.dev.id);
    else if (euPaths[d.dev.id].dropCm > Lm.dropAvailCm * 0.85) push("warn", `${devName(d.dev.id)} : pente de ${euPaths[d.dev.id].dropCm.toFixed(1)} cm, proche des ${Lm.dropAvailCm} cm disponibles.`, d.dev.id);
  }

  // Colonnes : ventilation primaire en Ø100
  for (const s of stacks) add("eu", 100, s.lengthM);

  // Messages par tube dans le diagnostic
  for (const r of runs) {
    const i = info[r.id];
    const name = `${devName(r.fromId)} → ${devName(r.toId)}`;
    i.msgs.forEach((m) => push(i.status === "error" && /insuffisant|Vitesse/.test(m) ? "error" : "warn", `${NET_INFO[r.net].short} · ${name} — ${m}`, r.id));
  }

  // Raccordement de chaque appareil
  const devStatus: Record<string, Status> = {};
  const all = [...devs.values()];
  const fixtures = all.filter((d) => isFixture(d.dev.kind));
  for (const d of all) {
    const sp = PLUMB[d.dev.kind];
    const miss: string[] = [];
    const into = (net: PlumbNet) => (byTo.get(d.dev.id) ?? []).some((r) => r.net === net);
    const outOf = (net: PlumbNet) => (byFrom.get(d.dev.id) ?? []).some((r) => r.net === net);
    if (isFixture(d.dev.kind) || d.dev.kind === "pac") {
      if (sp.ef && !into("ef")) miss.push("eau froide");
      if (sp.ecs && !into("ecs")) miss.push("eau chaude");
      if (sp.eu && !outOf("eu")) miss.push(d.dev.kind === "pac" ? "évacuation des condensats" : "évacuation");
    }
    if (d.dev.kind === "ballon") {
      if (!into("ef")) miss.push("arrivée d'eau froide");
      if (!outOf("ecs")) miss.push("départ eau chaude");
    }
    if (d.dev.kind === "nourrice_ef" && !into("ef")) miss.push("alimentation");
    if (d.dev.kind === "nourrice_ecs" && !into("ecs")) miss.push("alimentation en eau chaude");
    if ((d.dev.kind === "nourrice_ef" || d.dev.kind === "nourrice_ecs") && !outOf(d.dev.kind === "nourrice_ef" ? "ef" : "ecs")) miss.push("départs vers les appareils");
    if (d.dev.kind === "jonction" && !outOf("eu")) miss.push("sortie");
    if (d.dev.kind === "chute" && !outOf("eu") && !(lowerOfStack(d.dev.id) && lowerOfStack(d.dev.id)!.dev.id !== d.dev.id)) miss.push("liaison vers l'égout");
    if (miss.length) {
      devStatus[d.dev.id] = "error";
      push("error", `${devName(d.dev.id)} : pas de ${miss.join(", ")}.`, d.dev.id);
    } else devStatus[d.dev.id] = "ok";
  }

  if (fixtures.length === 0 && all.length === 0) push("warn", "Place des appareils sanitaires sur le plan, ou lance le placement automatique.");
  if (all.length > 0) {
    if (!all.some((d) => d.dev.kind === "arrivee")) push("error", "Aucune arrivée d'eau placée.");
    if (!all.some((d) => d.dev.kind === "egout")) push("error", "Aucune sortie d'égout placée.");
    if (fixtures.some((d) => PLUMB[d.dev.kind].eu >= 32) && !all.some((d) => d.dev.kind === "chute") && fixtures.some((d) => d.dev.kind === "wc"))
      push("warn", "Aucune chute placée : les évacuations rejoignent directement l'égout (possible seulement au rez-de-chaussée).");
    if (fixtures.some((d) => PLUMB[d.dev.kind].ecs) && !all.some((d) => d.dev.kind === "ballon")) push("warn", "Des appareils demandent de l'eau chaude mais aucun ballon n'est placé.");
  }

  // Pièces humides sans appareil
  for (const f of floors)
    for (const room of f.rooms) {
      const here = (k: PlumbKind) => (f.plumbDevices ?? []).some((d) => d.kind === k && roomAt(f, d)?.id === room.id);
      if (all.length === 0) break;
      if (room.type === "wc" && !here("wc")) push("warn", `${room.name} : pièce WC sans WC placé.`);
      if (room.type === "cuisine" && !here("evier")) push("warn", `${room.name} : cuisine sans évier placé.`);
      if ((room.type === "sdb" || room.type === "sde") && !(here("douche") || here("double_douche") || here("baignoire"))) push("warn", `${room.name} : salle d'eau sans douche ni baignoire placée.`);
    }

  const ok = !issues.some((i) => i.level === "error") && all.length > 0;
  if (ok && issues.length === 0) push("ok", "Tout est raccordé et dans les limites réglées : diamètres, vitesses, longueurs, pentes.");
  return { runs: info, devStatus, issues, meters, bends: bendsTotal, euPaths, stacks, ok, deviceCount: all.length };
}

// ───────────────────────── Matériel ─────────────────────────

export interface PlumbLine {
  /** Clé du prix dans Matériaux → Sanitaire. */
  key: string;
  name: string;
  category: string;
  unit: string;
  /** Quantité totale à acheter (pertes comprises, arrondie à l'unité d'achat). */
  qty: number;
  note?: string;
  /** Part de chaque pièce dans la quantité (même unité, pertes comprises). La somme peut être inférieure à `qty` : le reste est commun. */
  byRoom: Record<string, number>;
}

const CAT = { app: "Appareils", ali: "Alimentation", eva: "Évacuation" };

/** Liste de matériel complète d'après le plan de plomberie (appareils, tubes, raccords, accessoires). */
export function plumbLines(project: Project): PlumbLine[] {
  const S = project.settings.sanitaire;
  const plan = project.plumbPlan ?? emptyPlumbPlan();
  const floors = project.floors;
  const devs = deviceMap(floors);
  if (devs.size === 0) return [];
  const an = analyzePlumb(project);
  const runs = plan.runs.filter((r) => devs.has(r.fromId) && devs.has(r.toId));
  const wasteK = 1 + Math.max(0, S.wastePct ?? 0) / 100;
  const supplyMat = S.supplyMaterial ?? "per";

  const lines = new Map<string, PlumbLine>();
  const upsert = (key: string, name: string, category: string, unit: string, qty: number, byRoom: Record<string, number> = {}, note?: string) => {
    if (qty <= 0.0001) return;
    const k = `${key}|${name}`;
    const cur = lines.get(k);
    if (cur) {
      cur.qty += qty;
      for (const [rid, v] of Object.entries(byRoom)) cur.byRoom[rid] = (cur.byRoom[rid] ?? 0) + v;
      if (note && !cur.note) cur.note = note;
    } else lines.set(k, { key, name, category, unit, qty, byRoom: { ...byRoom }, note });
  };
  const rid = (d: DevRef) => roomAt(d.floor, d.dev)?.id;

  // ── Appareils et accessoires de chaque élément
  for (const d of devs.values()) {
    const sp = PLUMB[d.dev.kind];
    const room = rid(d);
    for (const l of sp.lines) upsert(l.key, l.name, CAT.app, "u", l.qty, room ? { [room]: l.qty } : {});
    if (sp.flex > 0) upsert("flexible", "Flexibles de raccordement", CAT.ali, "u", sp.flex, room ? { [room]: sp.flex } : {});
  }

  // ── Tubes d'alimentation
  const perKey = (diam: number) => (supplyMat === "multicouche" ? `multicouche_${diam}` : `per_${diam}_ml`);
  const perName = (diam: number) => (supplyMat === "multicouche" ? `Tube multicouche Ø${diam}` : `Tube PER Ø${diam}`);
  let supplyM = 0;
  let lagM = 0;
  const supplyByRoom: Record<string, number> = {};
  const lagByRoom: Record<string, number> = {};
  const efRuns = runs.filter((r) => r.net !== "eu");
  for (const r of efRuns) {
    const i = an.runs[r.id];
    const raw = i.length;
    supplyM += raw;
    const insul = r.net === "ecs" || S.insulateEf !== false;
    if (insul) lagM += raw;
    const byRoom: Record<string, number> = {};
    for (const [k, v] of Object.entries(i.byRoom)) {
      if (k === "__commun") continue;
      byRoom[k] = v * wasteK;
      supplyByRoom[k] = (supplyByRoom[k] ?? 0) + v * wasteK;
      if (insul) lagByRoom[k] = (lagByRoom[k] ?? 0) + v * wasteK;
    }
    const diamKey = supplyMat === "multicouche" && r.diameter === 25 ? 25 : r.diameter;
    upsert(perKey(diamKey), perName(diamKey), CAT.ali, "m", raw * wasteK, byRoom, `mesuré sur le plan (EF + ECS)`);
  }
  // tubes : arrondi à la barre / couronne (mètre entier)
  for (const l of lines.values()) if (l.unit === "m") l.qty = Math.ceil(l.qty - 1e-9);
  if (lagM > 0) upsert("isolant_tube_ml", "Isolant tubes (calorifuge)", CAT.ali, "m", Math.ceil(lagM * wasteK), lagByRoom, "ECS obligatoire, EF recommandé");
  if (supplyM > 0 && S.fourreau !== false) upsert("fourreau_ml", "Fourreau annelé (tubes sous chape / dalle)", CAT.ali, "m", Math.ceil(supplyM * wasteK), supplyByRoom, "DTU 60.1 : tubes noyés sous fourreau");

  // ── Nourrices
  for (const d of devs.values()) {
    if (d.dev.kind !== "nourrice_ef" && d.dev.kind !== "nourrice_ecs") continue;
    const ports = runs.filter((r) => r.fromId === d.dev.id).length;
    if (ports === 0) continue;
    const size = ports <= 3 ? 3 : ports <= 4 ? 4 : 6;
    const n = ports <= 6 ? 1 : Math.ceil(ports / 6);
    upsert(`collecteur_${size}`, `Collecteur / nourrice ${size} sorties`, CAT.ali, "u", n, {}, d.dev.kind === "nourrice_ef" ? "eau froide" : "eau chaude");
  }
  // ── Vannes, raccords, colliers
  const fixtureRuns = efRuns.filter((r) => {
    const t = devs.get(r.toId)!.dev.kind;
    return isFixture(t) || t === "pac";
  }).length;
  const vannes = fixtureRuns + [...devs.values()].filter((d) => d.dev.kind === "arrivee").length + 2 * [...devs.values()].filter((d) => d.dev.kind === "ballon").length;
  upsert("vanne", "Vannes d'arrêt", CAT.ali, "u", vannes, {}, "1/4 de tour — 1 par appareil, 1 à l'arrivée, 2 au ballon");
  upsert("raccord_per", "Raccords PER à sertir / glissement", CAT.ali, "u", efRuns.length * 2 + efRuns.reduce((s, r) => s + (supplyMat === "multicouche" ? an.runs[r.id].bends : 0), 0), {}, "2 par tube + 1 par coude en multicouche");
  upsert("collier", "Colliers / chevilles tubes", CAT.ali, "u", Math.ceil(supplyM / 0.8), {}, "1 point de fixation tous les 80 cm");

  // ── Évacuation : tubes PVC
  const pvcByRoom = (diam: number) => {
    const o: Record<string, number> = {};
    for (const r of runs.filter((x) => x.net === "eu" && x.diameter === diam))
      for (const [k, v] of Object.entries(an.runs[r.id].byRoom)) if (k !== "__commun") o[k] = (o[k] ?? 0) + v * wasteK;
    return o;
  };
  for (const diam of EU_DIAMS) {
    const m = an.meters.eu[diam] ?? 0;
    if (m <= 0) continue;
    upsert(`pvc_${diam}`, `PVC Ø${diam}`, CAT.eva, "m", Math.ceil(m * wasteK), pvcByRoom(diam), diam === 100 ? "WC, chutes, ventilation primaire, collecteur" : undefined);
  }
  const euRuns = runs.filter((r) => r.net === "eu");
  const totalPvc = EU_DIAMS.reduce((s, d) => s + (an.meters.eu[d] ?? 0), 0);
  // coudes : ceux du tracé + 1 à chaque appareil (descente)
  const elbows: Record<number, number> = { 32: 0, 40: 0, 50: 0, 100: 0 };
  for (const r of euRuns) elbows[r.diameter] = (elbows[r.diameter] ?? 0) + an.runs[r.id].bends;
  for (const d of devs.values()) {
    const sp = PLUMB[d.dev.kind];
    const out = runs.find((r) => r.fromId === d.dev.id && r.net === "eu");
    if (out && sp.eu > 0) elbows[out.diameter] = (elbows[out.diameter] ?? 0) + 1;
  }
  for (const diam of EU_DIAMS) upsert(`coude_pvc_${diam}`, `Coude PVC Ø${diam}`, CAT.eva, "u", elbows[diam] ?? 0, {}, "87°30 ou 2 × 45°");
  // Y / piquages
  let y50 = 0;
  let y100 = 0;
  for (const d of devs.values()) {
    if (d.dev.kind !== "jonction") continue;
    const out = runs.find((r) => r.fromId === d.dev.id && r.net === "eu");
    if (out && out.diameter >= 100) y100++;
    else y50++;
  }
  for (const r of euRuns) if (devs.get(r.toId)!.dev.kind === "chute") y100++;
  upsert("y_pvc_50", "Culotte Y PVC (Ø32 à Ø50)", CAT.eva, "u", y50, {}, "1 par piquage");
  upsert("y_pvc_100", "Culotte Y PVC Ø100", CAT.eva, "u", y100, {}, "piquages sur chute et collecteur Ø100");
  const manchons = Math.ceil(totalPvc / 3);
  upsert("manchon_pvc", "Manchons PVC (barres de 3 m)", CAT.eva, "u", manchons);
  const joints = (Object.values(elbows).reduce((s, n) => s + n, 0)) * 2 + (y50 + y100) * 3 + manchons * 2 + euRuns.length * 2;
  if (totalPvc > 0) upsert("colle_pvc", "Kit décapant + colle PVC", CAT.eva, "u", Math.max(1, Math.ceil(joints / 30)), {}, "1 kit pour environ 30 joints");
  const stackM = an.stacks.reduce((s, st) => s + st.lengthM, 0);
  if (stackM > 0) {
    upsert("collier_pvc", "Colliers PVC (chute)", CAT.eva, "u", Math.ceil(stackM / 1.2), {}, "1 collier tous les 1,2 m");
    upsert("chapeau_vent", "Chapeau de ventilation primaire (sortie toiture)", CAT.eva, "u", an.stacks.length);
  }
  return [...lines.values()];
}

/** Total d'un tableau de mètres. */
export const sumM = (o: Record<number, number>) => Object.values(o).reduce((s, n) => s + n, 0);

/** Mètres mesurés sur le plan, tous réseaux (pour l'affichage et la comparaison au forfait). */
export function plumbPlanTotals(project: Project) {
  if (!project.floors.some((f) => (f.plumbDevices ?? []).length)) return null;
  const a = analyzePlumb(project);
  return { ef: sumM(a.meters.ef), ecs: sumM(a.meters.ecs), eu: sumM(a.meters.eu), analysis: a };
}

// ───────────────────────── Fiche de traçage ─────────────────────────

export interface CotePoint {
  label: string;
  floorName: string;
  roomName: string;
  /** Distance au bord gauche et au bord haut de la pièce (m), mesurée dans le sens du plan. */
  fromLeft: number;
  fromTop: number;
  /** Longueur du tronçon qui part de ce point (m) et sa direction sur le plan. */
  next?: { len: number; dir: string };
}

const dirOf = (dx: number, dy: number) => (Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "vers la droite" : "vers la gauche") : dy >= 0 ? "vers le bas" : "vers le haut");

/** Points d'un tube avec leur position dans la pièce, pour reporter le tracé sur le chantier. */
export function runCotes(project: Project, run: PlumbRun, path: PPt[]): CotePoint[] {
  const out: CotePoint[] = [];
  path.forEach((p, i) => {
    const f = project.floors.find((x) => x.id === p.floorId);
    if (!f) return;
    const sc = f.planScale || 40;
    const room = roomAt(f, p);
    let left = 0;
    let top = 0;
    if (room) {
      const poly = pointsForRoomLocal(room, sc);
      left = (p.x - Math.min(...poly.map((q) => q.x))) / sc;
      top = (p.y - Math.min(...poly.map((q) => q.y))) / sc;
    }
    const nx = path[i + 1];
    out.push({
      label: i === 0 ? "Départ" : i === path.length - 1 ? "Arrivée" : `Point ${i}`,
      floorName: f.name,
      roomName: room?.name ?? "hors pièce",
      fromLeft: left,
      fromTop: top,
      next: nx && nx.floorId === p.floorId ? { len: Math.hypot(nx.x - p.x, nx.y - p.y) / sc, dir: dirOf(nx.x - p.x, nx.y - p.y) } : undefined,
    });
  });
  void run;
  return out;
}
