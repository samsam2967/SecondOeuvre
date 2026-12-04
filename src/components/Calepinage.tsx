import { useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { useStore } from "../store";
import { HelpBox } from "./HelpBox";
import { pointsForRoom } from "../utils/geometry";
import { layoutRoot, linkCandidates, linkedMembers, resolveLayout, roomPtsM, sharedTileCount } from "../utils/tileZone";
import { exportCsv, exportPng, exportSvg, printSheets, roomSheetHtml, type RoomExport } from "../utils/tileExport";
import { computeLayout, wallAngle, effectiveAngle, isStaggered, optimizeLayout, PATTERNS, type PatternId } from "../utils/tileLayout";
import type { Pt, TileLayoutData } from "../types";
import { bgRect } from "../utils/planBackground";

type Mode = "move" | "pan";
type Drag =
  | { k: "grid"; sx: number; sy: number; ox: number; oy: number }
  | { k: "pan"; sx: number; sy: number; vx: number; vy: number }
  | null;

const btn = "rounded-lg border border-black/15 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-black/5 disabled:opacity-40";
const btnOn = "rounded-lg border border-black bg-black px-3 py-1.5 text-xs font-semibold text-white";
const card = "rounded-xl border border-black/10 bg-white p-4";
const inp = "w-full rounded-lg border border-black/15 bg-white px-2 py-1 text-sm";
const f1 = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 1 });

export function Calepinage() {
  const { project, setTileLayout, patchSettings, updateRoom } = useStore();
  const floors = project.floors;
  const [floorId, setFloorId] = useState(floors[0]?.id ?? "");
  const [roomId, setRoomId] = useState("");
  const [mode, setMode] = useState<Mode>("move");
  const [draft, setDraft] = useState<TileLayoutData | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, w: 25 });
  const [busy, setBusy] = useState(false);
  const [optPattern, setOptPattern] = useState<PatternId | "auto" | "actuelle">("actuelle");
  const [showLabels, setShowLabels] = useState(true);
  const drag = useRef<Drag>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const floor = floors.find((f) => f.id === floorId) ?? floors[0];
  const room = floor?.rooms.find((r) => r.id === roomId) ?? floor?.rooms[0];
  const scale = floor?.planScale || 40;
  const tiles = project.settings.carrelage.tiles ?? [];
  const saved = room ? project.tileLayouts?.[room.id] : undefined;
  // Le contour vient TOUJOURS du plan : toute modification dans « Plans & pièces » est reprise ici immédiatement.
  const livePts = useMemo<Pt[]>(() => (room ? pointsForRoom(room, scale).map((p) => ({ x: p.x / scale, y: p.y / scale })) : []), [room, scale]);
  // Pose prolongée depuis la pièce voisine (porte ou passage) : on applique la grille et les réglages de cette pièce de référence.
  const rl = useMemo(() => (room && saved?.linkedTo ? resolveLayout(project, room.id) : null), [project, room, saved]);
  const linked = !!rl?.anchor && !!room && rl.rootId !== room.id;
  const data = useMemo<TileLayoutData | null>(() => {
    if (linked && rl && saved) return { ...rl.data, points: livePts.length >= 3 ? livePts : saved.points, linkedTo: saved.linkedTo };
    const b = draft ?? saved ?? null;
    return b ? { ...b, points: livePts.length >= 3 ? livePts : b.points } : null;
  }, [draft, saved, livePts, linked, rl]);
  const tile = data ? (tiles.find((t) => t.id === data.tileId) ?? tiles[0]) : undefined;
  const ar = 0.7;

  const stats = useMemo(
    () => (data && tile && data.points.length >= 3 ? computeLayout(data.points, tile, data, true, linked ? rl?.anchor : undefined) : null),
    [data, tile, linked, rl],
  );

  /** Carreaux des pièces liées (même grille), affichés en filigrane pour voir la continuité au travers de la porte. */
  const ghosts = useMemo(() => {
    if (!data || !tile || !room || !saved) return [] as { id: string; cells: ReturnType<typeof computeLayout>["cells"]; pts: Pt[] }[];
    const rootId = linked && rl ? rl.rootId : room.id;
    const rootData = project.tileLayouts?.[rootId];
    if (!rootData) return [];
    const find = (id: string) => floors.flatMap((f) => f.rooms.map((r) => ({ f, r }))).find((x) => x.r.id === id);
    const rr = find(rootId);
    if (!rr) return [];
    const rootPts = roomPtsM(rr.f, rr.r);
    const out: { id: string; cells: ReturnType<typeof computeLayout>["cells"]; pts: Pt[] }[] = [];
    for (const id of [rootId, ...linkedMembers(project.tileLayouts, rootId)]) {
      if (id === room.id) continue;
      const x = find(id);
      if (!x) continue;
      const pts = roomPtsM(x.f, x.r);
      out.push({ id, pts, cells: computeLayout(pts, tile, rootData, true, id === rootId ? undefined : rootPts).cells });
    }
    return out;
  }, [data, tile, room, saved, linked, rl, project.tileLayouts, floors]);
  const sharedHere = useMemo(() => (room && stats && tile && saved ? sharedTileCount(project, tile, room.id, stats) : 0), [project, room, stats, tile, saved]);

  // Récapitulatif de toutes les pièces calepinées
  const summary = useMemo(() => {
    const rows: { roomId: string; name: string; tileName: string; priceM2: number; s: ReturnType<typeof computeLayout>; shared: number; linkedName?: string; tileId: string }[] = [];
    for (const f of project.floors)
      for (const r of f.rooms) {
        const rd = resolveLayout(project, r.id);
        const d = rd?.data;
        const t = d && tiles.find((x) => x.id === d.tileId);
        const pts = roomPtsM(f, r);
        if (!d || !t || pts.length < 3) continue;
        const inGroup = !!rd && (rd.rootId !== r.id || linkedMembers(project.tileLayouts, r.id).length > 0);
        const s = computeLayout(pts, t, d, inGroup, rd?.anchor);
        // carreau qui traverse la porte ou le passage = un seul carreau posé des deux côtés
        const shared = inGroup ? sharedTileCount(project, t, r.id, s) : 0;
        const linkedName = rd && rd.rootId !== r.id ? project.floors.flatMap((x) => x.rooms).find((x) => x.id === rd.rootId)?.name : undefined;
        rows.push({ roomId: r.id, name: r.name, tileName: t.name, priceM2: t.priceM2, s, shared, linkedName, tileId: t.id });
      }
    return rows;
  }, [project.floors, project.tileLayouts, tiles]);
  /**
   * Chutes réemployées d'une pièce à l'autre : les carreaux coupés dans une pièce laissent des morceaux qui servent
   * dans une autre pièce, à travers un mur, si c'est le même carreau. Mise en commun par référence de carreau.
   */
  const [poolChutes, setPoolChutes] = useState(true);
  const pools = useMemo(() => {
    const m = new Map<string, { name: string; rooms: number; own: number; pooled: number; tileArea: number; priceM2: number }>();
    for (const r of summary) {
      const g = m.get(r.tileId) ?? { name: r.tileName, rooms: 0, own: 0, pooled: 0, tileArea: r.s.tileArea, priceM2: r.priceM2 };
      g.rooms++;
      g.own += r.s.total - r.shared;
      m.set(r.tileId, g);
    }
    for (const [id, g] of m) {
      const rs = summary.filter((r) => r.tileId === id);
      const full = rs.reduce((a, r) => a + r.s.full, 0);
      const cutArea = rs.reduce((a, r) => a + r.s.cutArea, 0);
      g.pooled = Math.min(g.own, full + Math.ceil((cutArea / g.tileArea) * 1.1 - 1e-9));
    }
    return [...m.values()];
  }, [summary]);
  const sumBought = pools.reduce((a, g) => a + (poolChutes && g.rooms > 1 ? g.pooled : g.own) * g.tileArea, 0);
  const sumRoom = summary.reduce((a, r) => a + r.s.roomArea, 0);
  const sumCost = pools.reduce((a, g) => a + (poolChutes && g.rooms > 1 ? g.pooled : g.own) * g.tileArea * g.priceM2, 0);

  /** Données complètes d'une pièce pour l'export (calculées à part : pas besoin de la sélectionner). */
  const exportOf = (roomId: string): RoomExport | null => {
    for (const f of project.floors) {
      const r = f.rooms.find((x) => x.id === roomId);
      if (!r) continue;
      const rd = resolveLayout(project, r.id);
      const d = rd?.data;
      const t = d && tiles.find((x) => x.id === d.tileId);
      const pts = roomPtsM(f, r);
      if (!d || !t || pts.length < 3) return null;
      const st = computeLayout(pts, t, d, true, rd?.anchor);
      const rootName = rd && rd.rootId !== r.id ? project.floors.flatMap((x) => x.rooms).find((x) => x.id === rd.rootId)?.name : undefined;
      return {
        linkedFrom: rootName,
        sharedTiles: rd && (rd.rootId !== r.id || linkedMembers(project.tileLayouts, r.id).length > 0) ? sharedTileCount(project, t, r.id, st) : 0,
        floorName: f.name,
        roomName: r.name,
        tileName: t.name,
        tileSize: `${Math.round(t.tileL * 1000) / 10} × ${Math.round(t.tileW * 1000) / 10} cm`,
        priceM2: t.priceM2,
        data: d,
        stats: st,
        points: pts,
      };
    }
    return null;
  };
  const exportButtons = (roomId: string) => {
    const x = () => exportOf(roomId);
    return (
      <span className="inline-flex flex-wrap gap-1">
        <button className={btn} title="Fiche A4 avec plan coté et liste des coupes : Imprimer ou Enregistrer en PDF" onClick={() => { const e = x(); if (e) printSheets([roomSheetHtml(e)], `Calepinage ${e.roomName}`); }}>PDF</button>
        <button className={btn} onClick={() => { const e = x(); if (e) exportPng(e); }}>PNG</button>
        <button className={btn} onClick={() => { const e = x(); if (e) exportSvg(e); }}>SVG</button>
        <button className={btn} title="Liste des coupes, ouvrable dans Excel" onClick={() => { const e = x(); if (e) exportCsv(e); }}>CSV coupes</button>
      </span>
    );
  };

  if (!floor) return <div className={card}>Ajoute d'abord un étage et des pièces dans « Plans & pièces ».</div>;

  const baseData = (points: Pt[]): TileLayoutData => ({
    points,
    tileId: room?.tileSolId && tiles.some((t) => t.id === room.tileSolId) ? room.tileSolId : (tiles[0]?.id ?? ""),
    pattern: "droit",
    swap: false,
    offX: 0,
    offY: 0,
    jointMm: room?.jointMm && room.jointMm > 0 ? room.jointMm : project.settings.carrelage.jointMm || 3,
    minCutCm: 5,
  });
  const commit = (d: TileLayoutData | null) => {
    if (room) setTileLayout(room.id, d);
    if (room && d && (room.jointMm ?? 0) !== d.jointMm) updateRoom(room.floorId, room.id, { jointMm: d.jointMm });
    setDraft(null);
  };
  /** Même largeur de joint pour toutes les pièces (réglage des pièces + calepinages existants). */
  const applyJointToAll = (mm: number) => {
    for (const f of project.floors)
      for (const r of f.rooms) {
        updateRoom(f.id, r.id, { jointMm: mm });
        const d = project.tileLayouts?.[r.id];
        if (d) setTileLayout(r.id, { ...d, jointMm: mm });
      }
  };
  const nudgeGrid = (dxCm: number, dyCm: number) => data && commit({ ...data, centered: false, offX: data.offX + dxCm / 100, offY: data.offY + dyCm / 100 });
  const update = (patch: Partial<TileLayoutData>) => data && commit({ ...data, ...patch });

  const fit = (pts: Pt[] | undefined) => {
    if (!pts || pts.length < 2) return setView({ x: 0, y: 0, w: (floor.planWidth || 1000) / scale });
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const bw = Math.max(...xs) - Math.min(...xs);
    const bh = Math.max(...ys) - Math.min(...ys);
    const w = Math.max(bw * 1.4, (bh * 1.4) / ar, 2);
    setView({ x: (Math.min(...xs) + Math.max(...xs)) / 2 - w / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 - (w * ar) / 2, w });
  };

  const importFromPlan = () => {
    if (!room) return;
    commit(baseData(livePts));
    fit(livePts);
    setMode("move");
  };

  const toM = (e: { clientX: number; clientY: number }): Pt => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const r = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: r.x, y: r.y };
  };

  const onDown = (e: RPointerEvent<SVGSVGElement>) => {
    const p = toM(e);
    if (mode === "move" && data && !linked) {
      svgRef.current?.setPointerCapture(e.pointerId);
      drag.current = { k: "grid", sx: p.x, sy: p.y, ox: data.offX, oy: data.offY };
    } else {
      svgRef.current?.setPointerCapture(e.pointerId);
      drag.current = { k: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    }
  };
  const { undo, canUndo } = useStore();
  const onMove = (e: RPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.k === "pan") {
      const r = svgRef.current!.getBoundingClientRect();
      const k = view.w / r.width;
      setView((v) => ({ ...v, x: d.vx - (e.clientX - d.sx) * k, y: d.vy - (e.clientY - d.sy) * k }));
    } else if (d.k === "grid" && data) {
      const p = toM(e);
      const rad = (effectiveAngle(data) * Math.PI) / 180;
      // le décalage se règle dans le repère des murs (pièce remise d'équerre)
      const wa = (wallAngle(data.points) * Math.PI) / 180;
      const ddx = p.x - d.sx;
      const ddy = p.y - d.sy;
      const dx = ddx * Math.cos(wa) + ddy * Math.sin(wa);
      const dy = -ddx * Math.sin(wa) + ddy * Math.cos(wa);
      const mx = data.origin === "hd" || data.origin === "bd" ? -1 : 1;
      const my = data.origin === "bg" || data.origin === "bd" ? -1 : 1;
      const ex = dx * mx;
      const ey = dy * my;
      setDraft({ ...data, centered: false, offX: d.ox + ex * Math.cos(rad) + ey * Math.sin(rad), offY: d.oy - ex * Math.sin(rad) + ey * Math.cos(rad) });
    }
  };
  const onUp = () => {
    drag.current = null;
    if (draft) commit(draft);
  };

  const optimize = () => {
    if (!data || !tile) return;
    setBusy(true);
    setTimeout(() => {
      // par défaut on optimise LA pose choisie (chevron → chevron, bâtons rompus → bâtons rompus…) ; « auto » compare toutes les poses
      const pats: PatternId[] = optPattern === "actuelle" ? [data.pattern] : optPattern === "auto" ? ["droit", "demi", "tiers", "quinconce", "diag", "chevron", "batons"] : [optPattern];
      // pièces liées : on optimise la pose de la pièce de référence pour l'ensemble (carreaux traversant les portes comptés une fois)
      const rootId = linked && rl ? rl.rootId : room!.id;
      const rootData = project.tileLayouts?.[rootId] ?? data;
      const rootFloor = floors.find((f) => f.rooms.some((r) => r.id === rootId)) ?? floor;
      const rootRoom2 = rootFloor.rooms.find((r) => r.id === rootId)!;
      const rootPts = roomPtsM(rootFloor, rootRoom2);
      const members = linkedMembers(project.tileLayouts, rootId)
        .map((id) => floors.flatMap((f) => f.rooms.map((r) => ({ f, r }))).find((x) => x.r.id === id))
        .filter((x): x is { f: typeof floor; r: typeof rootRoom2 } => !!x)
        .map((x) => roomPtsM(x.f, x.r));
      const best = optimizeLayout(rootPts, tile, { ...rootData, points: rootPts } as typeof data, pats, members);
      if (rootId === room!.id) commit({ ...data, ...best });
      else setTileLayout(rootId, { ...rootData, points: rootPts, ...best });
      setBusy(false);
    }, 30);
  };

  const cm = (m: number) => (Math.round(m * 1000) / 10).toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  /** Chaque coupe numérotée (C1, C2…) avec ses cotes exactes, sa position et sa forme. */
  const cuts = useMemo(() => {
    const list: { n: number; w: number; h: number; rect: boolean; row?: number; col?: number; sliver: boolean; poly: Pt[] }[] = [];
    stats?.cells
      .filter((c) => !c.full)
      .sort((a, b) => (a.row ?? 0) - (b.row ?? 0) || (a.col ?? 0) - (b.col ?? 0))
      .forEach((c, i) => list.push({ n: i + 1, w: c.w, h: c.h, rect: c.rect !== false, row: c.row, col: c.col, sliver: !!c.sliver, poly: c.poly }));
    return list;
  }, [stats]);
  const cutByN = useMemo(() => new Map(cuts.map((c) => [c.poly, c])), [cuts]);
  const cutGroups = useMemo(() => {
    const m = new Map<string, number>();
    cuts.forEach((c) => {
      const k = `${cm(c.w)} × ${cm(c.h)} cm${c.rect ? "" : " (forme)"}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [cuts]);
  const copyCuts = () => {
    const txt = ["N°\tPosition\tCote 1 × cote 2 (cm)\tForme", ...cuts.map((c) => `C${c.n}\t${c.row ? `rangée ${c.row}, col. ${c.col}` : "-"}\t${cm(c.w)} × ${cm(c.h)}\t${c.rect ? "rectangle" : "forme à découper"}`)].join("\n");
    void navigator.clipboard?.writeText(txt);
  };

  const lbl = showLabels && !!stats && stats.cells.length < 700;
  const fs = view.w / 90;
  const centroid = (poly: Pt[]) => ({ x: poly.reduce((a, p) => a + p.x, 0) / poly.length, y: poly.reduce((a, p) => a + p.y, 0) / poly.length });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl uppercase">Calepinage du sol</h1>
        <p className="text-sm text-black/60">
          Le contour vient du plan ; choisis un carreau du catalogue Carrelage, puis laisse le site optimiser pour limiter les pertes.
        </p>
      </div>

      <HelpBox id="calepinage">
        <ol>
          <li><b>Choisis l'étage et la pièce</b> en haut. Le plan de l'étage (image importée dans « Plans & pièces ») s'affiche en transparence sous la pièce. Son échelle doit être réglée pour que les mètres soient justes.</li>
          <li><b>Contour de la pièce</b> : il est repris automatiquement de « Plans & pièces » et se met à jour dès que tu modifies la pièce là-bas.</li>
          <li><b>Se déplacer</b> : « Déplacer la vue » et « Zoom » servent à se promener sur le plan.</li>
          <li><b>Carreau</b> : choisis-le dans la liste. C'est le catalogue de l'onglet Carrelage (format, prix au m²) : pour en ajouter un, va d'abord là-bas.</li>
          <li><b>Motif, joint, coupe mini</b> : motif droit, décalé ou diagonal ; largeur du joint ; « Coupe mini » = en dessous de cette largeur, la coupe est jugée trop étroite à poser et passe en rouge.</li>
          <li><b>Optimiser</b> : le site essaie tous les motifs, les deux sens et des centaines de décalages, puis garde celui qui demande le moins de carreaux sans chute trop étroite.</li>
          <li><b>Déplacer le calepinage à la main</b> : mode « Déplacer le calepinage », puis glisse sur le plan (ou saisis le décalage X / Y en cm). Utile pour centrer la pose sur une porte ou un joint de référence.</li>
          <li><b>Lire le résultat</b> : vert = carreau entier, orange = coupe (avec ses cotes en cm), rouge = chute trop étroite. À droite : carreaux entiers / coupés, total à acheter, perte, coût et estimation avec réemploi des chutes.</li>
          <li><b>Tableau du bas</b> : récapitule toutes les pièces calepinées. Le bouton « Utiliser cette perte dans le chiffrage Carrelage » met le pourcentage de perte réel dans les réglages du poste Carrelage.</li>
        </ol>
        <p>Le calepinage de chaque pièce est enregistré avec le projet (sauvegarde automatique dans ton compte).</p>
      </HelpBox>

      <div className={`${card} flex flex-wrap items-end gap-3`}>
        <label className="text-xs font-semibold">
          Étage
          <select className={inp} value={floor.id} onChange={(e) => { setFloorId(e.target.value); setRoomId(""); setDraft(null); }}>
            {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold">
          Pièce
          <select className={inp} value={room?.id ?? ""} onChange={(e) => { setRoomId(e.target.value); setDraft(null); }}>
            {floor.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-1.5">
          {([["move", "Déplacer le calepinage"], ["pan", "Déplacer la vue"]] as [Mode, string][]).map(([m, l]) => (
            <button key={m} className={mode === m ? btnOn : btn} onClick={() => setMode(m)}>{l}</button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button className={btn} onClick={() => setView((v) => ({ ...v, w: v.w * 0.8 }))}>Zoom +</button>
          <button className={btn} onClick={() => setView((v) => ({ ...v, w: v.w * 1.25 }))}>Zoom −</button>
          <button className={btn} onClick={() => fit(data?.points)}>Ajuster la vue</button>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} /> Cotes des coupes</label>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <div className={`${card} p-2`}>
          <svg
            ref={svgRef}
            viewBox={`${view.x} ${view.y} ${view.w} ${view.w * ar}`}
            className="w-full touch-none select-none rounded-lg bg-[#f4f3ee]"
            style={{ aspectRatio: "10 / 7", cursor: mode === "move" ? "grab" : "move" }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onContextMenu={(e) => e.preventDefault()}
          >
            {floor.planImage && <image href={floor.planImage} x={bgRect(floor).x / scale} y={bgRect(floor).y / scale} width={bgRect(floor).w / scale} height={bgRect(floor).h / scale} opacity={0.55} preserveAspectRatio="none" />}
            {ghosts.map((g) => (
              <g key={`gh-${g.id}`} style={{ pointerEvents: "none" }}>
                {g.cells.map((c, i) => (
                  <path key={i} d={`M${c.poly.map((p) => `${p.x},${p.y}`).join("L")}Z`} fill={c.full ? "#d8e6dc" : "#f7cf9e"} fillOpacity={0.4} stroke="#5f8a70" strokeOpacity={0.5} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                ))}
                <polygon points={g.pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#0e7490" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
              </g>
            ))}
            {stats?.cells.map((c, i) => {
              const ct = cutByN.get(c.poly);
              return (
                <path
                  key={i}
                  d={`M${c.poly.map((p) => `${p.x},${p.y}`).join("L")}Z`}
                  fill={c.sliver ? "#f3a6a6" : c.full ? "#d8e6dc" : "#f7cf9e"}
                  fillOpacity={0.9}
                  stroke={c.sliver ? "#b91c1c" : "#5f8a70"}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                >
                  {ct && <title>{`Coupe C${ct.n} : ${cm(ct.w)} × ${cm(ct.h)} cm${ct.rect ? "" : " (forme à découper)"}${ct.row ? ` — rangée ${ct.row}, colonne ${ct.col}` : ""}`}</title>}
                </path>
              );
            })}
            {lbl && cuts.map((c) => {
              const m = centroid(c.poly);
              const big = c.w > fs * 4.2 && c.h > fs * 2.6;
              const mid = c.w > fs * 1.8 && c.h > fs * 1.2;
              if (!mid) return null;
              return (
                <text key={c.n} x={m.x} y={m.y} fontSize={fs} textAnchor="middle" fill="#7c2d12" stroke="#fff" strokeWidth={fs * 0.22} paintOrder="stroke" style={{ pointerEvents: "none" }}>
                  {big ? (
                    <>
                      <tspan x={m.x} dy={-fs * 0.15} fontWeight={700}>C{c.n}</tspan>
                      <tspan x={m.x} dy={fs * 1.05}>{cm(c.w)}×{cm(c.h)}</tspan>
                    </>
                  ) : (
                    <tspan>C{c.n}</tspan>
                  )}
                </text>
              );
            })}
            {data && data.points.length > 0 && (
              <polygon points={data.points.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#111" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            )}
          </svg>
          <div className="flex flex-wrap items-center gap-2 px-2 pt-1 text-[11px]">
            <button className={btn} disabled={!canUndo} onClick={undo} title="Annule la dernière modification (Ctrl+Z)">↶ Retour</button>
            <span className="text-black/50">Contour synchronisé avec « Plans & pièces » : modifie la forme ou les dimensions de la pièce là-bas, le calepinage se met à jour tout seul.</span>
          </div>
          <p className="px-2 pt-1 text-[11px] text-black/50">
            Vert = carreau entier · orange = coupe · rouge = chute trop étroite. {mode === "move" ? "Glisse sur le plan pour décaler tout le calepinage." : ""} Survole une coupe (C1, C2…) pour voir ses cotes ; la liste complète est à droite.
          </p>
        </div>

        <div className="space-y-3 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:self-start xl:overflow-y-auto xl:pr-1">
          {!data || data.points.length < 3 ? (
            <div className={card}>
              <div className="mb-2 text-sm font-semibold">Calepinage de {room?.name ?? "la pièce"}</div>
              <p className="mb-2 text-xs text-black/60">Le contour est repris automatiquement du plan et suivra toutes ses modifications.</p>
              <button className={btn} onClick={importFromPlan} disabled={!room || livePts.length < 3}>Commencer le calepinage de cette pièce</button>
              {floor && room && linkCandidates(floor, room).filter((c) => project.tileLayouts?.[c.id]).map((c) => (
                <button key={c.id} className={`${btn} mt-2 block`} onClick={() => {
                  const root = project.tileLayouts![layoutRoot(project.tileLayouts, c.id)];
                  setTileLayout(room.id, { ...baseData(livePts), linkedTo: c.id, tileId: root.tileId });
                  fit(livePts);
                }}>
                  Prolonger la pose de « {c.name} » (au travers du {c.via})
                </button>
              ))}
              {room && livePts.length < 3 && <p className="mt-2 text-xs text-red-600">Cette pièce n'a pas de contour : dessine-la d'abord dans « Plans & pièces ».</p>}
            </div>
          ) : (
            <div className={`${card} space-y-3`}>
              {(() => {
                const cands = floor && room ? linkCandidates(floor, room) : [];
                if (!cands.length && !saved?.linkedTo) return null;
                const setLink = (v: string) => {
                  if (!room || !saved) return;
                  const root = v ? project.tileLayouts?.[layoutRoot(project.tileLayouts, v)] : undefined;
                  setTileLayout(room.id, { ...saved, linkedTo: v || undefined, ...(root ? { tileId: root.tileId } : {}) });
                };
                return (
                  <div className="rounded-lg border border-cyan-300 bg-cyan-50 p-2 text-xs">
                    <div className="mb-1 font-semibold text-cyan-900">Prolonger la pose de la pièce voisine</div>
                    <select className={inp} value={saved?.linkedTo ?? ""} onChange={(e) => setLink(e.target.value)}>
                      <option value="">Pose indépendante — la grille repart du coin de cette pièce</option>
                      {cands.map((c) => {
                        const has = !!project.tileLayouts?.[c.id];
                        const cyc = !!room && layoutRoot(project.tileLayouts, c.id) === room.id;
                        return (
                          <option key={c.id} value={c.id} disabled={!has || cyc}>
                            {c.name} — {c.via}{!has ? " (pas encore calepinée)" : cyc ? " (suit déjà cette pièce)" : ""}
                          </option>
                        );
                      })}
                    </select>
                    <p className="mt-1 text-[11px] text-cyan-900/80">
                      {linked
                        ? "Mêmes carreaux, même grille et mêmes joints que la pièce de référence : les carreaux continuent au travers de la porte, et un carreau coupé à la cloison sert des deux côtés. Les réglages se font depuis la pièce de référence."
                        : "Les carreaux continuent d'une pièce à l'autre au travers d'une porte ou d'un passage, sans couper un carreau de part et d'autre."}
                    </p>
                    {linked && rl && (
                      <button className={`${btn} mt-1`} onClick={() => { const f = floors.find((x) => x.rooms.some((r) => r.id === rl.rootId)); if (f) { setFloorId(f.id); setRoomId(rl.rootId); } }}>
                        Aller à la pièce de référence
                      </button>
                    )}
                  </div>
                );
              })()}
              <div className={linked ? "pointer-events-none select-none space-y-3 opacity-50" : "space-y-3"}>
              <label className="block text-xs font-semibold">
                Carreau (catalogue Carrelage)
                <select className={inp} value={tile?.id ?? ""} onChange={(e) => update({ tileId: e.target.value })}>
                  {tiles.map((t) => <option key={t.id} value={t.id}>{t.name} — {Math.round(t.tileL * 100)}×{Math.round(t.tileW * 100)} cm · {f1(t.priceM2)} €/m²</option>)}
                </select>
              </label>
              <div>
                <div className="mb-1 text-xs font-semibold">Pose en quinconce (carreaux décalés d'une rangée à l'autre)</div>
                <div className="grid grid-cols-2 gap-2">
                  <button className={!isStaggered(data) && data.pattern !== "diag" && data.pattern !== "chevron" && data.pattern !== "batons" ? btnOn : btn} onClick={() => update({ pattern: "droit" })}>Non — joints alignés</button>
                  <button className={isStaggered(data) ? btnOn : btn} onClick={() => update({ pattern: "quinconce", shiftPct: data.shiftPct ?? 50 })}>Oui — en quinconce</button>
                  <button className={data.pattern === "chevron" ? btnOn : btn} onClick={() => update({ pattern: "chevron", angleDeg: data.pattern === "chevron" ? data.angleDeg : 0 })}>Chevron (en V)</button>
                  <button className={data.pattern === "batons" ? btnOn : btn} onClick={() => update({ pattern: "batons", angleDeg: data.pattern === "batons" ? data.angleDeg : 0 })}>Bâtons rompus</button>
                </div>
                {(data.pattern === "chevron" || data.pattern === "batons") && (
                  <p className="mt-1 text-[11px] text-black/50">
                    {data.pattern === "chevron"
                      ? "Chevron : carreaux rectangulaires coupés à 45° à chaque bout, posés en V autour d'une ligne centrale. Le sens se tourne avec « Angle de pose » (ajoute 90° pour changer de sens)."
                      : "Bâtons rompus (point de Hongrie) : carreaux entiers posés à 90° les uns des autres. Le motif est parfait si la longueur est un multiple de la largeur (ex. 60×10, 90×15)."}
                    {" "}Prévois 15 à 25 % de chutes (mesuré sur la pièce) et commence la pose au centre d'un mur, sur la ligne de repère tracée au laser.
                  </p>
                )}
              </div>
              {isStaggered(data) && (
                <div className="space-y-2 rounded-lg bg-black/[0.03] p-2">
                  <div className="text-xs font-semibold">Décalage d'une rangée sur la précédente</div>
                  <div className="flex flex-wrap gap-1.5">
                    {[[50, "1/2"], [33, "1/3"], [25, "1/4"], [20, "1/5"], [10, "10 %"]].map(([v, l]) => (
                      <button key={v} className={data.pattern === "quinconce" && (data.shiftPct ?? 50) === v ? btnOn : btn} onClick={() => update({ pattern: "quinconce", shiftPct: v as number })}>{l}</button>
                    ))}
                    <label className="flex items-center gap-1 text-xs">
                      libre
                      <input className="w-16 rounded-lg border border-black/15 bg-white px-2 py-1 text-sm" type="number" min={1} max={99} value={data.pattern === "quinconce" ? (data.shiftPct ?? 50) : data.pattern === "demi" ? 50 : 33} onChange={(e) => update({ pattern: "quinconce", shiftPct: Math.min(99, Math.max(1, Number(e.target.value))) })} />
                      % du carreau
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs font-semibold">Répartition
                      <select className={inp} value={data.shiftMode ?? "alterne"} onChange={(e) => update({ pattern: "quinconce", shiftPct: data.shiftPct ?? (data.pattern === "tiers" ? 33 : 50), shiftMode: e.target.value as "alterne" | "progressif" })}>
                        <option value="alterne">Une rangée sur deux décalée</option>
                        <option value="progressif">Chaque rangée décalée de plus</option>
                      </select>
                    </label>
                    <label className="text-xs font-semibold">Sens du décalage
                      <select className={inp} value={data.shiftAxis ?? "rangees"} onChange={(e) => update({ shiftAxis: e.target.value as "rangees" | "colonnes" })}>
                        <option value="rangees">Rangées (décalage horizontal)</option>
                        <option value="colonnes">Colonnes (décalage vertical)</option>
                      </select>
                    </label>
                  </div>
                  <p className="text-[11px] text-black/50">Un décalage de 1/2 sur un carreau long (ex. 20×120 cm) est déconseillé : les carreaux rectifiés peuvent bomber ; 1/3 ou 1/4 est la règle usuelle (DTU 52.2).</p>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs font-semibold">Motif
                  <select className={inp} value={data.pattern} onChange={(e) => update({ pattern: e.target.value as PatternId, ...(e.target.value === "quinconce" ? { shiftPct: data.shiftPct ?? 50 } : {}) })}>
                    {(Object.keys(PATTERNS) as PatternId[]).map((k) => <option key={k} value={k}>{PATTERNS[k].label}</option>)}
                  </select>
                </label>
                <label className="text-xs font-semibold">Joint (mm)
                  <input className={inp} type="number" min={0} step={0.5} value={data.jointMm} onChange={(e) => update({ jointMm: Number(e.target.value) })} />
                </label>
                <label className="text-xs font-semibold">Angle de pose (°)
                  <input className={inp} type="number" step={1} value={data.angleDeg ?? 0} onChange={(e) => update({ angleDeg: Number(e.target.value) })} />
                </label>
                <label className="text-xs font-semibold">Coupe mini (cm)
                  <input className={inp} type="number" min={0} value={data.minCutCm} onChange={(e) => update({ minCutCm: Number(e.target.value) })} />
                </label>
                <label className="text-xs font-semibold">Décalage X (cm)
                  <input className={inp} type="number" step={0.5} value={Math.round(data.offX * 1000) / 10} onChange={(e) => update({ centered: false, offX: Number(e.target.value) / 100 })} />
                </label>
                <label className="text-xs font-semibold">Décalage Y (cm)
                  <input className={inp} type="number" step={0.5} value={Math.round(data.offY * 1000) / 10} onChange={(e) => update({ centered: false, offY: Number(e.target.value) / 100 })} />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1"><input type="checkbox" checked={data.swap} onChange={(e) => update({ swap: e.target.checked })} /> Tourner le carreau de 90°</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={!!data.centered} onChange={(e) => update({ centered: e.target.checked })} /> Centrer la pose sur la pièce</label>
              </div>
              <div>
                <div className="mb-1 text-xs font-semibold">Pose partant du coin</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {([["hg", "↖ haut-gauche"], ["hd", "↗ haut-droit"], ["bg", "↙ bas-gauche"], ["bd", "↘ bas-droit"]] as const).map(([k, l]) => (
                    <button key={k} className={(data.origin ?? "hg") === k ? btnOn : btn} onClick={() => update({ origin: k, centered: false, offX: 0, offY: 0 })}>{l}</button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 text-xs font-semibold">Déplacer le calepinage au clavier</div>
                <div className="flex flex-wrap gap-1.5">
                  {[1, 5].map((n) => (
                    <span key={n} className="flex gap-1">
                      <button className={btn} onClick={() => nudgeGrid(-n, 0)}>← {n} cm</button>
                      <button className={btn} onClick={() => nudgeGrid(n, 0)}>{n} cm →</button>
                      <button className={btn} onClick={() => nudgeGrid(0, -n)}>↑ {n} cm</button>
                      <button className={btn} onClick={() => nudgeGrid(0, n)}>↓ {n} cm</button>
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button className={btn} onClick={() => applyJointToAll(data.jointMm)}>Appliquer ce joint ({data.jointMm} mm) à toutes les pièces</button>
              </div>
              </div>
              <div className="flex gap-2">
                <select className={inp} value={optPattern} onChange={(e) => setOptPattern(e.target.value as PatternId | "auto" | "actuelle")}>
                  <option value="actuelle">Optimiser : la pose choisie ({PATTERNS[data.pattern].label.split(" (")[0]})</option>
                  <option value="auto">Comparer toutes les poses</option>
                  {(Object.keys(PATTERNS) as PatternId[]).map((k) => <option key={k} value={k}>Optimiser : {PATTERNS[k].label}</option>)}
                </select>
                <button className={btnOn} onClick={optimize} disabled={busy || !tile}>{busy ? "Calcul…" : "Optimiser"}</button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={btn} onClick={() => update({ offX: 0, offY: 0 })}>Remettre le décalage à 0</button>
                <button className={btn} onClick={() => commit(null)}>Supprimer ce calepinage</button>
              </div>
            </div>
          )}

          {stats && tile && (
            <div className={`${card} text-sm`}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-semibold">Résultat — {room?.name}{room && data && project.tileLayouts?.[room.id] ? exportButtons(room.id) : <span className="text-[11px] font-normal text-black/50">(les modifications en cours s'enregistrent au relâchement)</span>}</div>
              <table className="w-full text-xs">
                <tbody>
                  <tr><td>Surface de la pièce</td><td className="text-right">{f1(stats.roomArea)} m²</td></tr>
                  <tr><td>Carreaux entiers</td><td className="text-right">{stats.full}</td></tr>
                  <tr><td>Carreaux à couper</td><td className="text-right">{stats.cut}</td></tr>
                  <tr className="font-bold"><td>Total à acheter{sharedHere > 0 ? " pour cette pièce" : ""}</td><td className="text-right">{stats.total - sharedHere} ({f1((stats.total - sharedHere) * stats.tileArea)} m²)</td></tr>
                  {sharedHere > 0 && <tr className="text-cyan-800"><td>dont {sharedHere} carreau(x) commun(s) avec la pièce voisine (déjà comptés là-bas : la chute de l'un sert à l'autre)</td><td className="text-right">−{sharedHere}</td></tr>}
                  <tr><td>Perte</td><td className="text-right">{f1(stats.wastePct)} %</td></tr>
                  <tr><td>Avec réemploi des chutes (estim.)</td><td className="text-right">{stats.needReuse}</td></tr>
                  <tr><td>Chutes trop étroites</td><td className={`text-right ${stats.slivers ? "font-bold text-red-600" : ""}`}>{stats.slivers}</td></tr>
                  <tr><td>Coût carreaux</td><td className="text-right">{f1(stats.total * stats.tileArea * tile.priceM2)} €</td></tr>
                </tbody>
              </table>
              {cuts.length > 0 && (
                <div className="mt-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Coupes à préparer ({cuts.length})</span>
                    <button className={btn} onClick={copyCuts}>Copier la liste</button>
                  </div>
                  <div className="mt-1 text-black/60">{cutGroups.slice(0, 10).map(([k, n]) => `${n} × ${k}`).join(" · ")}{cutGroups.length > 10 ? ` · … (${cutGroups.length} formats)` : ""}</div>
                  <details className="mt-1" open>
                    <summary className="cursor-pointer font-semibold">Détail coupe par coupe (cotes en cm)</summary>
                    <div className="max-h-64 overflow-y-auto">
                      <table className="mt-1 w-full">
                        <thead><tr className="text-left text-black/50"><th>N°</th><th>Position</th><th>Cotes</th><th>Forme</th></tr></thead>
                        <tbody>
                          {cuts.map((c) => (
                            <tr key={c.n} className={`border-t border-black/5 ${c.sliver ? "text-red-600" : ""}`}>
                              <td className="font-semibold">C{c.n}</td>
                              <td>{c.row ? `R${c.row} · C${c.col}` : "—"}</td>
                              <td>{cm(c.w)} × {cm(c.h)}</td>
                              <td>{c.rect ? "rectangle" : "forme à découper"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-1 text-[11px] text-black/50">Position : rangée et colonne comptées depuis le coin de départ. « Forme » = coupe en L ou oblique : les cotes sont celles du rectangle englobant.</p>
                  </details>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {summary.length > 0 && (
        <div className={card}>
          <div className="mb-2 text-sm font-semibold">Toutes les pièces calepinées</div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="text-left text-black/50"><th>Pièce</th><th>Carreau</th><th className="text-right">Surface</th><th className="text-right">Carreaux</th><th className="text-right">Perte</th><th className="text-right">Coût</th><th>Export</th></tr></thead>
              <tbody>
                {summary.map((r, i) => (
                  <tr key={i} className="border-t border-black/5">
                    <td>{r.name}{r.linkedName ? <span className="text-cyan-700"> ↔ suit « {r.linkedName} »</span> : null}</td><td>{r.tileName}</td>
                    <td className="text-right">{f1(r.s.roomArea)} m²</td><td className="text-right">{r.s.total - r.shared}{r.shared ? <span className="text-cyan-700"> (−{r.shared} partagés)</span> : null}</td>
                    <td className="text-right">{f1(r.s.wastePct)} %</td><td className="text-right">{f1((r.s.total - r.shared) * r.s.tileArea * r.priceM2)} €</td>
                    <td>{exportButtons(r.roomId)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pools.some((g) => g.rooms > 1) && (
            <div className="mt-2 rounded-lg border border-cyan-300 bg-cyan-50 p-2 text-xs">
              <label className="flex items-center gap-2 font-semibold text-cyan-900">
                <input type="checkbox" checked={poolChutes} onChange={(e) => setPoolChutes(e.target.checked)} />
                Réemployer les chutes d'une pièce dans une autre (même carreau, à travers un mur)
              </label>
              {pools.filter((g) => g.rooms > 1).map((g) => (
                <div key={g.name} className="mt-1 text-cyan-900/90">
                  {g.name} : {g.own} carreaux pièce par pièce → <b>{g.pooled}</b> avec les chutes mises en commun ({g.own - g.pooled > 0 ? `−${g.own - g.pooled}` : "pas d'économie"}, {f1((g.own - g.pooled) * g.tileArea * g.priceM2)} € économisés)
                </div>
              ))}
              <div className="mt-1 text-[11px] text-cyan-900/70">Estimation : surface des morceaux coupés ÷ surface d'un carreau, +10 % de casse, additionnée sur toutes les pièces qui utilisent ce carreau.</div>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            <span>Total : {f1(sumCost)} € · perte réelle équivalente {f1(sumRoom > 0 ? (sumBought / sumRoom - 1) * 100 : 0)} % de la surface</span>
            <button
              className={btn}
              title="Un seul document, une page par pièce : Imprimer ou Enregistrer en PDF"
              onClick={() => {
                const all = summary.map((r) => exportOf(r.roomId)).filter((e): e is RoomExport => !!e);
                printSheets(all.map(roomSheetHtml), "Calepinages de toutes les pièces");
              }}
            >
              Exporter toutes les pièces (1 page par pièce)
            </button>
            <button
              className={btn}
              onClick={() => patchSettings("carrelage", (c) => ({ ...c, wastePct: Math.ceil((sumBought / sumRoom - 1) * 1000) / 10 }))}
            >
              Utiliser cette perte dans le chiffrage Carrelage
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
