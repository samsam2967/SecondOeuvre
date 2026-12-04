import type { Pt, TileLayoutData } from "../types";
import { PATTERNS, type Cell, type LayoutStats } from "./tileLayout";

export interface CutInfo {
  n: number;
  w: number;
  h: number;
  rect: boolean;
  row?: number;
  col?: number;
  sliver: boolean;
  poly: Pt[];
}

/** Coupes numérotées C1, C2… dans l'ordre de pose (rangée, puis colonne) : la même numérotation à l'écran et dans les exports. */
export function numberCuts(cells: Cell[]): CutInfo[] {
  return cells
    .filter((c) => !c.full)
    .sort((a, b) => (a.row ?? 0) - (b.row ?? 0) || (a.col ?? 0) - (b.col ?? 0))
    .map((c, i) => ({ n: i + 1, w: c.w, h: c.h, rect: c.rect !== false, row: c.row, col: c.col, sliver: !!c.sliver, poly: c.poly }));
}

export const cmFmt = (m: number) => (Math.round(m * 1000) / 10).toLocaleString("fr-FR", { maximumFractionDigits: 1 });
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const centroidOf = (p: Pt[]): Pt => {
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
  return Math.abs(a) < 1e-9 ? p[0] : { x: cx / (3 * a), y: cy / (3 * a) };
};

/** Plan de calepinage d'une pièce en SVG autonome : carreaux, numéros et cotes des coupes, longueur de chaque mur. */
export function layoutSvg(points: Pt[], cells: Cell[], cuts: CutInfo[]): { svg: string; width: number; height: number } {
  const pad = 0.6;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  const w = Math.max(...xs) - Math.min(...xs) + pad * 2;
  const h = Math.max(...ys) - Math.min(...ys) + pad * 2;
  const fs = Math.max(w, h) / 85;
  const byPoly = new Map(cuts.map((c) => [c.poly, c]));
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${w} ${h}" width="${Math.round(w * 100)}" height="${Math.round(h * 100)}" font-family="Arial, Helvetica, sans-serif">`);
  out.push(`<rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="#fff"/>`);
  for (const c of cells) {
    const fill = c.sliver ? "#f3a6a6" : c.full ? "#d8e6dc" : "#f7cf9e";
    out.push(`<path d="M${c.poly.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join("L")}Z" fill="${fill}" stroke="${c.sliver ? "#b91c1c" : "#5f8a70"}" stroke-width="${fs * 0.07}"/>`);
  }
  out.push(`<path d="M${points.map((p) => `${p.x},${p.y}`).join("L")}Z" fill="none" stroke="#1c1917" stroke-width="${fs * 0.22}"/>`);
  // numéros + cotes des coupes
  for (const c of cuts) {
    const m = centroidOf(c.poly);
    const big = c.w > fs * 4.2 && c.h > fs * 2.6;
    if (!(c.w > fs * 1.8 && c.h > fs * 1.2)) continue;
    const common = `text-anchor="middle" fill="#7c2d12" stroke="#fff" stroke-width="${fs * 0.22}" paint-order="stroke"`;
    if (big) {
      out.push(`<text x="${m.x}" y="${m.y - fs * 0.1}" font-size="${fs}" font-weight="700" ${common}>C${c.n}</text>`);
      out.push(`<text x="${m.x}" y="${m.y + fs * 1.0}" font-size="${fs * 0.95}" ${common}>${cmFmt(c.w)}×${cmFmt(c.h)}</text>`);
    } else out.push(`<text x="${m.x}" y="${m.y + fs * 0.35}" font-size="${fs}" ${common}>C${c.n}</text>`);
  }
  void byPoly;
  // longueur de chaque mur, côté extérieur
  const cen = centroidOf(points);
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 0.25) continue;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    let nx = (b.y - a.y) / l;
    let ny = -(b.x - a.x) / l;
    if ((mx - cen.x) * nx + (my - cen.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const flip = ang > 90 || ang < -90 ? 180 : 0;
    out.push(`<g transform="translate(${mx + nx * fs * 1.2} ${my + ny * fs * 1.2}) rotate(${ang + flip})"><text text-anchor="middle" dominant-baseline="middle" font-size="${fs * 1.05}" font-weight="700" fill="#0e7490">${cmFmt(l)} cm</text></g>`);
  }
  out.push("</svg>");
  return { svg: out.join(""), width: Math.round(w * 100), height: Math.round(h * 100) };
}

export interface RoomExport {
  floorName: string;
  roomName: string;
  tileName: string;
  tileSize: string;
  priceM2: number;
  data: TileLayoutData;
  stats: LayoutStats;
  points: Pt[];
  /** Pièce dont cette pose est le prolongement (porte ou passage) et carreaux déjà comptés avec elle. */
  linkedFrom?: string;
  sharedTiles?: number;
}

const ORIGIN: Record<string, string> = { hg: "haut gauche", hd: "haut droit", bg: "bas gauche", bd: "bas droit" };

/** Une fiche complète (A4) pour une pièce : paramètres, bilan, plan coté et tableau de toutes les coupes. */
export function roomSheetHtml(r: RoomExport): string {
  const cuts = numberCuts(r.stats.cells);
  const { svg } = layoutSvg(r.points, r.stats.cells, cuts);
  const d = r.data;
  const groups = new Map<string, number>();
  for (const c of cuts) {
    const k = `${cmFmt(c.w)} × ${cmFmt(c.h)} cm${c.rect ? "" : " (forme)"}`;
    groups.set(k, (groups.get(k) ?? 0) + 1);
  }
  const rows = cuts
    .map(
      (c) =>
        `<tr${c.sliver ? ' class="bad"' : ""}><td>C${c.n}</td><td>${c.row ? `R${c.row} · C${c.col}` : "—"}</td><td>${cmFmt(c.w)} × ${cmFmt(c.h)}</td><td>${c.rect ? "rectangle" : "forme à découper"}</td></tr>`,
    )
    .join("");
  return `<section class="page">
<h1>${esc(r.roomName)} <small>${esc(r.floorName)}</small></h1>
<p class="sub">Calepinage — ${esc(r.tileName)} (${esc(r.tileSize)})${r.linkedFrom ? ` — pose prolongée depuis « ${esc(r.linkedFrom)} » : mêmes carreaux, mêmes joints, au travers de la porte` : ""}</p>
<table class="kv"><tr><td>Pose</td><td>${esc(PATTERNS[d.pattern].label)}</td><td>Joint</td><td>${d.jointMm} mm</td></tr>
<tr><td>Point de départ</td><td>coin ${d.centered ? "— pose centrée" : ORIGIN[d.origin ?? "hg"]}</td><td>Décalage</td><td>${cmFmt(d.offX)} / ${cmFmt(d.offY)} cm</td></tr>
<tr><td>Surface de la pièce</td><td>${r.stats.roomArea.toFixed(2)} m²</td><td>Carreaux à acheter</td><td>${r.stats.total - (r.sharedTiles ?? 0)} (${((r.stats.total - (r.sharedTiles ?? 0)) * r.stats.tileArea).toFixed(2)} m²) — perte ${r.stats.wastePct.toFixed(1)} %${r.sharedTiles ? `<br>dont ${r.sharedTiles} carreau(x) commun(s) avec la pièce voisine, déjà compté(s) là-bas` : ""}</td></tr>
<tr><td>Carreaux entiers</td><td>${r.stats.full}</td><td>Coupes</td><td>${r.stats.cut}${r.stats.slivers ? ` dont ${r.stats.slivers} chute(s) < ${d.minCutCm} cm` : ""}</td></tr></table>
<div class="plan">${svg}</div>
<p class="legend"><span class="k" style="background:#d8e6dc"></span> carreau entier <span class="k" style="background:#f7cf9e"></span> coupe <span class="k" style="background:#f3a6a6"></span> fine coupe (&lt; ${d.minCutCm} cm) · cotes des murs en <b style="color:#0e7490">bleu</b>, coupes : numéro et cotes en cm</p>
${cuts.length ? `<h2>Coupes à préparer (${cuts.length})</h2><p class="sub">${[...groups.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} × ${k}`).join(" · ")}</p>
<table class="cuts"><thead><tr><th>N°</th><th>Position (rangée · colonne)</th><th>Cotes (cm)</th><th>Forme</th></tr></thead><tbody>${rows}</tbody></table>
<p class="sub">Position comptée depuis le coin de départ. « Forme à découper » : coupe en L ou oblique, cotes du rectangle englobant.</p>` : "<p>Aucune coupe : tous les carreaux sont entiers.</p>"}
</section>`;
}

const CSS = `body{font-family:Arial,Helvetica,sans-serif;color:#1c1917;margin:0}
.page{padding:14mm 12mm;page-break-after:always}
h1{font-size:20px;margin:0 0 2px}h1 small{font-weight:400;color:#78716c;font-size:13px}
h2{font-size:15px;margin:14px 0 4px}.sub{color:#57534e;font-size:12px;margin:2px 0 8px}
table{border-collapse:collapse;width:100%;font-size:12px}
.kv td{padding:3px 6px;border:1px solid #e7e5e4}.kv td:nth-child(odd){background:#f5f5f4;font-weight:700;width:18%}
.cuts th,.cuts td{border:1px solid #e7e5e4;padding:3px 6px;text-align:left}.cuts th{background:#f5f5f4}.bad td{color:#b91c1c;font-weight:700}
.plan{margin:10px 0;text-align:center}.plan svg{max-width:100%;height:auto;max-height:150mm;border:1px solid #e7e5e4}
.legend{font-size:11px;color:#57534e}.k{display:inline-block;width:11px;height:11px;border:1px solid #999;vertical-align:-1px;margin:0 2px 0 8px}
@page{size:A4;margin:0}@media print{.page{padding:12mm}}`;

export const exportDocument = (sections: string[], title: string) =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${sections.join("")}</body></html>`;

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const safeName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "piece";

/** Ouvre la fiche (ou plusieurs, une page par pièce) dans une fenêtre d'impression : « Enregistrer en PDF ». */
export function printSheets(sections: string[], title: string) {
  const w = window.open("", "_blank");
  if (!w) {
    alert("Le navigateur a bloqué la fenêtre d'impression : autorise les fenêtres pop-up pour ce site.");
    return;
  }
  w.document.open();
  w.document.write(exportDocument(sections, title));
  w.document.close();
  w.focus();
  window.setTimeout(() => w.print(), 350);
}

export function exportSvg(r: RoomExport) {
  const { svg } = layoutSvg(r.points, r.stats.cells, numberCuts(r.stats.cells));
  downloadBlob(`calepinage-${safeName(r.roomName)}.svg`, new Blob([svg], { type: "image/svg+xml" }));
}

export function exportPng(r: RoomExport) {
  const { svg, width, height } = layoutSvg(r.points, r.stats.cells, numberCuts(r.stats.cells));
  const k = Math.min(3, 4000 / Math.max(width, height)) || 1;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement("canvas");
    cv.width = Math.round(width * k);
    cv.height = Math.round(height * k);
    const g = cv.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    cv.toBlob((b) => b && downloadBlob(`calepinage-${safeName(r.roomName)}.png`, b), "image/png");
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

export function exportCsv(r: RoomExport) {
  const cuts = numberCuts(r.stats.cells);
  const lines = ["N°;Rangée;Colonne;Cote 1 (cm);Cote 2 (cm);Forme;Fine coupe", ...cuts.map((c) => [`C${c.n}`, c.row ?? "", c.col ?? "", cmFmt(c.w), cmFmt(c.h), c.rect ? "rectangle" : "forme", c.sliver ? "oui" : ""].join(";"))];
  downloadBlob(`coupes-${safeName(r.roomName)}.csv`, new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" }));
}
