import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { Project } from "../types";
import { pointsForRoom } from "./geometry";
import { analyzePlumb, kindName, NET_INFO, PLUMB, plumbLines, runCotes } from "./plumbing";

const sp = (t: string) => t.replace(/[\u202f\u00a0]/g, " ");
const n1 = (n: number, d = 1) => sp(n.toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** Fiche de traçage : un plan coté par étage, le tableau des tubes avec leurs cotes, puis la liste de matériel. */
export function exportPlumbPdf(project: Project) {
  const an = analyzePlumb(project);
  const plan = project.plumbPlan;
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const W = 297;
  const H = 210;
  const title = (t: string) => {
    doc.setFillColor(28, 25, 23);
    doc.rect(0, 0, W, 14, "F");
    doc.setTextColor(247, 243, 238);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(t, 10, 9);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text(sp(project.settings.projectName || ""), W - 10, 9, { align: "right" });
    doc.setTextColor(28, 25, 23);
  };

  let first = true;
  for (const f of project.floors) {
    const devs = f.plumbDevices ?? [];
    if (!devs.length) continue;
    if (!first) doc.addPage();
    first = false;
    title(`Plan de plomberie — ${sp(f.name)}`);
    const sc = f.planScale || 40;
    const polys = f.rooms.map((r) => ({ r, pts: pointsForRoom(r, sc) }));
    const all = polys.flatMap((p) => p.pts).concat(devs.map((d) => ({ x: d.x, y: d.y })));
    const x0 = Math.min(...all.map((p) => p.x)) - 20;
    const y0 = Math.min(...all.map((p) => p.y)) - 20;
    const bw = Math.max(...all.map((p) => p.x)) + 20 - x0;
    const bh = Math.max(...all.map((p) => p.y)) + 20 - y0;
    const areaW = W - 20;
    const areaH = H - 14 - 24;
    const k = Math.min(areaW / bw, areaH / bh);
    const ox = 10 + (areaW - bw * k) / 2;
    const oy = 18 + (areaH - bh * k) / 2;
    const X = (x: number) => ox + (x - x0) * k;
    const Y = (y: number) => oy + (y - y0) * k;

    doc.setLineWidth(0.25);
    doc.setDrawColor(100, 116, 139);
    doc.setTextColor(100, 116, 139);
    doc.setFontSize(7);
    for (const { r, pts } of polys) {
      pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length];
        doc.line(X(p.x), Y(p.y), X(q.x), Y(q.y));
      });
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      doc.text(sp(r.name), X(cx), Y(cy), { align: "center" });
    }

    // tubes
    const runs = (plan?.runs ?? []).filter((r) => an.runs[r.id]);
    for (const r of runs) {
      const i = an.runs[r.id];
      const [cr, cg, cb] = rgb(NET_INFO[r.net].color);
      doc.setDrawColor(cr, cg, cb);
      doc.setLineWidth(r.net === "eu" ? Math.max(0.3, r.diameter / 100) : r.diameter / 40);
      for (let s = 1; s < i.path.length; s++) {
        const a = i.path[s - 1];
        const b = i.path[s];
        if (a.floorId !== f.id || b.floorId !== f.id) continue;
        doc.line(X(a.x), Y(a.y), X(b.x), Y(b.y));
        const len = Math.hypot(b.x - a.x, b.y - a.y) / sc;
        if (len * sc * k > 7) {
          doc.setFontSize(5.5);
          doc.setTextColor(15, 23, 42);
          const horiz = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
          doc.text(`${Math.round(len * 100)}`, (X(a.x) + X(b.x)) / 2 + (horiz ? 0 : 1.6), (Y(a.y) + Y(b.y)) / 2 + (horiz ? 2.2 : 0), { align: "center" });
        }
      }
    }
    // appareils
    doc.setLineWidth(0.3);
    for (const d of devs) {
      const spc = PLUMB[d.kind];
      const [cr, cg, cb] = rgb(spc.color);
      doc.setDrawColor(cr, cg, cb);
      doc.setFillColor(Math.round(cr * 0.3 + 255 * 0.7), Math.round(cg * 0.3 + 255 * 0.7), Math.round(cb * 0.3 + 255 * 0.7));
      const w = Math.max((d.w ?? spc.w) * sc * k, 2.2);
      const h = Math.max((d.d ?? spc.d) * sc * k, 2.2);
      const rot = ((d.rot ?? 0) * Math.PI) / 180;
      const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([u, v]) => [X(d.x) + u * Math.cos(rot) - v * Math.sin(rot), Y(d.y) + u * Math.sin(rot) + v * Math.cos(rot)]);
      doc.lines(
        corners.slice(1).map((c, i) => [c[0] - corners[i][0], c[1] - corners[i][1]]),
        corners[0][0],
        corners[0][1],
        [1, 1],
        "FD",
        true,
      );
      doc.setFontSize(5.5);
      doc.setTextColor(15, 23, 42);
      doc.text(spc.short, X(d.x), Y(d.y) + 0.8, { align: "center" });
    }
    doc.setTextColor(28, 25, 23);
    doc.setFontSize(8);
    doc.text(`Échelle indicative 1 : ${Math.round(1000 / (sc * k))}  ·  cotes en cm sur chaque tronçon  ·  bleu = eau froide, rouge = eau chaude, gris = évacuation`, 10, H - 6);
  }
  if (first) {
    title("Plan de plomberie");
    doc.setFontSize(11);
    doc.text("Aucun élément posé : place des appareils (ou lance le placement automatique) avant d'exporter.", 10, 30);
  }

  // tableau des tubes
  doc.addPage();
  title("Tubes à poser — cotes de traçage");
  const body: string[][] = [];
  for (const r of plan?.runs ?? []) {
    const i = an.runs[r.id];
    if (!i) continue;
    const dev = (id: string) => {
      const d = project.floors.flatMap((f) => f.plumbDevices ?? []).find((x) => x.id === id);
      return d ? kindName(d) : "?";
    };
    const cotes = runCotes(project, r, i.path);
    const pts = cotes
      .map((c) => `${c.label}: ${c.roomName} (${n1(c.fromLeft, 2)} m du bord gauche, ${n1(c.fromTop, 2)} m du bord haut)${c.next ? ` puis ${n1(c.next.len, 2)} m ${c.next.dir}` : ""}`)
      .join("\n");
    body.push([NET_INFO[r.net].short, `${sp(dev(r.fromId))} > ${sp(dev(r.toId))}`, `Ø${r.diameter} ${r.material === "pvc" ? "PVC" : r.material === "per" ? "PER" : "multicouche"}`, `${n1(i.length)} m`, sp(pts)]);
  }
  autoTable(doc, {
    startY: 18,
    head: [["Réseau", "Tube", "Diamètre", "Longueur", "Points de passage"]],
    body,
    styles: { fontSize: 6.5, cellPadding: 1.2, valign: "top" },
    headStyles: { fillColor: [28, 25, 23] },
    columnStyles: { 0: { cellWidth: 14 }, 1: { cellWidth: 52 }, 2: { cellWidth: 24 }, 3: { cellWidth: 18 }, 4: { cellWidth: "auto" } },
    margin: { left: 10, right: 10 },
  });

  // matériel
  const lines = plumbLines(project);
  if (lines.length) {
    doc.addPage();
    title("Matériel de plomberie d'après le plan");
    const prices = project.settings.sanitaire.prices;
    let total = 0;
    const rows = lines.map((l) => {
      const t = l.qty * (prices[l.key] ?? 0);
      total += t;
      return [sp(l.category), sp(l.name), `${n1(l.qty, 0)} ${l.unit}`, sp((prices[l.key] ?? 0).toLocaleString("fr-FR", { style: "currency", currency: "EUR" })), sp(t.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })), sp(l.note ?? "")];
    });
    autoTable(doc, {
      startY: 18,
      head: [["Catégorie", "Désignation", "Quantité", "Prix unitaire", "Total", "Note"]],
      body: rows,
      foot: [["", "Total HT estimé", "", "", sp(total.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })), ""]],
      styles: { fontSize: 7, cellPadding: 1.2 },
      headStyles: { fillColor: [28, 25, 23] },
      footStyles: { fillColor: [240, 236, 230], textColor: [28, 25, 23] },
      margin: { left: 10, right: 10 },
    });
  }
  doc.save(`plomberie-fiche-de-tracage.pdf`);
}
