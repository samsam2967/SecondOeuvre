import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { useStore } from "../store";
import { HelpBox } from "./HelpBox";
import { pointsForRoom } from "../utils/geometry";
import { uid } from "../utils/id";
import { bgRect } from "../utils/planBackground";
import { fmtE, fmtN } from "../utils/format";
import { autoPlumb, connectMissing, rerouteRun, snapToWall } from "../utils/plumbingAuto";
import { exportPlumbPdf } from "../utils/plumbPdf";
import {
  analyzePlumb,
  emptyPlumbPlan,
  EU_DIAMS,
  isEcsSource,
  isEfSource,
  isFixture,
  limitsOf,
  NET_INFO,
  PLUMB,
  PLUMB_GROUPS,
  plumbLines,
  runCotes,
  runRule,
  simplifyPts,
  sizeOf,
  SUPPLY_DIAMS,
  kindName,
  type PPt,
  type Status,
} from "../utils/plumbing";
import type { PlumbDevice, PlumbKind, PlumbNet, PlumbRun } from "../types";

type Tool = "select" | "add" | "tube" | "delete";
type Sel = { t: "dev" | "run"; id: string } | null;
type Draft = { fromId: string; net: PlumbNet; pts: { floorId: string; x: number; y: number }[] } | null;
type Cam = { x: number; y: number; w: number; h: number };

const btn = "rounded-lg border border-black/15 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-black/5 disabled:opacity-40";
const btnOn = "rounded-lg border border-black bg-black px-3 py-1.5 text-xs font-semibold text-white";
const card = "rounded-xl border border-black/10 bg-white p-4";
const inp = "w-full rounded-lg border border-black/15 bg-white px-2 py-1 text-sm";
const COL: Record<Status, string> = { ok: "#16a34a", warn: "#d97706", error: "#dc2626" };
const SNAP = new Set<PlumbKind>(["wc", "lavabo", "double_vasque", "lave_mains", "bidet", "douche", "double_douche", "baignoire", "evier", "lave_vaisselle", "lave_linge", "robinet_ext", "ballon", "pac", "nourrice_ef", "nourrice_ecs", "seche_serviettes", "miroir"]);
const LW_SUPPLY: Record<number, number> = { 16: 2.2, 20: 3, 25: 4 };
const LW_EU: Record<number, number> = { 32: 3, 40: 4, 50: 5, 100: 8 };

const f1 = (n: number) => fmtN(n, 1);

export function PlumbingPlan() {
  const { project, updateFloor, setPlumbPlan, patchSettings, undo, canUndo } = useStore();
  const floors = project.floors;
  const [floorId, setFloorId] = useState(floors[0]?.id ?? "");
  const [tool, setTool] = useState<Tool>("select");
  const [addKind, setAddKind] = useState<PlumbKind>("wc");
  const [net, setNet] = useState<PlumbNet>("ef");
  const [sel, setSel] = useState<Sel>(null);
  const [draft, setDraft] = useState<Draft>(null);
  const [mouse, setMouse] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; ox: number; oy: number } | null>(null);
  const [hdrag, setHdrag] = useState<{ runId: string; idx: number; x: number; y: number } | null>(null);
  const [sdrag, setSdrag] = useState<{ runId: string; k: number; axis: "x" | "y"; start: number; off: number } | null>(null);
  const [msg, setMsg] = useState("");
  const [layers, setLayers] = useState({ ef: true, ecs: true, eu: true, labels: true, dims: false });
  const [snap, setSnap] = useState(true);
  const [cam, setCam] = useState<Cam>({ x: 0, y: 0, w: 1000, h: 700 });
  const svgRef = useRef<SVGSVGElement>(null);
  const camRef = useRef(cam);
  camRef.current = cam;
  const panRef = useRef<{ sx: number; sy: number; c: Cam; moved: boolean; k: number } | null>(null);

  const floor = floors.find((f) => f.id === floorId) ?? floors[0];
  const plan = project.plumbPlan ?? emptyPlumbPlan();
  const L = limitsOf(plan);
  const S = project.settings.sanitaire;
  const an = useMemo(() => analyzePlumb(project), [project]);
  const lines = useMemo(() => plumbLines(project), [project]);

  // cadrage sur les pièces de l'étage
  const fitCam = () => {
    if (!floor) return;
    const sc = floor.planScale || 40;
    const pts = floor.rooms.flatMap((r) => pointsForRoom(r, sc));
    if (!pts.length) return setCam({ x: 0, y: 0, w: floor.planWidth || 1000, h: floor.planHeight || 700 });
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const m = 40;
    const x = Math.min(...xs) - m;
    const y = Math.min(...ys) - m;
    const w = Math.max(...xs) - Math.min(...xs) + 2 * m;
    const h = Math.max(...ys) - Math.min(...ys) + 2 * m;
    const ratio = 1000 / 700;
    setCam(w / h > ratio ? { x, y: y - (w / ratio - h) / 2, w, h: w / ratio } : { x: x - (h * ratio - w) / 2, y, w: h * ratio, h });
  };
  useEffect(fitCam, [floor?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDraft(null);
        setTool("select");
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  // molette : zoom centré sur le curseur
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const c = camRef.current;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const m = svg.getScreenCTM();
      if (!m) return;
      const p = pt.matrixTransform(m.inverse());
      const k = e.deltaY > 0 ? 1.15 : 1 / 1.15;
      const w = Math.min(6000, Math.max(80, c.w * k));
      const kk = w / c.w;
      setCam({ x: p.x - (p.x - c.x) * kk, y: p.y - (p.y - c.y) * kk, w, h: c.h * kk });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  });

  const autoDone = useRef(false);
  useEffect(() => {
    if (autoDone.current) return;
    const empty = !floors.some((f) => (f.plumbDevices ?? []).length > 0) && !(project.plumbPlan?.runs.length ?? 0);
    if (empty && floors.some((f) => f.rooms.length > 0)) {
      autoDone.current = true;
      autoPlace({ place: true, optimizeInfra: true }, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!floor) return <div className={card}>Ajoute d'abord un étage dans « Plans & pièces ».</div>;

  const devices = floor.plumbDevices ?? [];
  const allDevs = floors.flatMap((f) => (f.plumbDevices ?? []).map((d) => ({ d, f })));
  const scale = floor.planScale || 40;
  const u = cam.w / 1000;

  const svgPt = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const r = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: r.x, y: r.y };
  };

  const setDevices = (fn: (d: PlumbDevice[]) => PlumbDevice[]) => updateFloor(floor.id, (f) => ({ ...f, plumbDevices: fn(f.plumbDevices ?? []) }));
  const patchRun = (id: string, patch: Partial<PlumbRun>) => setPlumbPlan((p) => ({ ...p, runs: p.runs.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
  const delRun = (id: string) => {
    setPlumbPlan((p) => ({ ...p, runs: p.runs.filter((r) => r.id !== id) }));
    setSel(null);
  };
  const delDev = (id: string) => {
    for (const f of floors) if ((f.plumbDevices ?? []).some((d) => d.id === id)) updateFloor(f.id, (ff) => ({ ...ff, plumbDevices: (ff.plumbDevices ?? []).filter((d) => d.id !== id) }));
    setPlumbPlan((p) => ({ ...p, runs: p.runs.filter((r) => r.fromId !== id && r.toId !== id) }));
    setSel(null);
  };
  const setLimit = (patch: Record<string, unknown>) => setPlumbPlan((p) => ({ ...p, limits: { ...limitsOf(p), ...patch } as typeof p.limits }));

  function autoPlace(opt: { place: boolean; optimizeInfra: boolean }, silent = false) {
    const res = autoPlumb(project, opt);
    if (!res) {
      if (!silent) setMsg("Impossible de tracer automatiquement : il faut des pièces (et au moins un appareil, ou des pièces d'eau comme WC, cuisine, salle de bain) dans « Plans & pièces ».");
      return;
    }
    for (const f of floors) updateFloor(f.id, { plumbDevices: res.devices.get(f.id) ?? [] });
    setPlumbPlan((p) => ({ ...p, runs: res.runs }));
    setSel(null);
    setDraft(null);
    setMsg(`${opt.place ? "Placement automatique" : "Tracés optimisés"} : ${res.summary.join(" ")} ${res.analysis.ok ? "Aucune limite dépassée." : "Voir le diagnostic : certaines limites sont dépassées."} Tu peux tout déplacer à la main.`);
  }

  const connectAll = (onlyId?: string) => {
    const created = connectMissing(project, onlyId);
    if (!created.length) return setMsg("Rien à raccorder : tous les appareils sont déjà reliés.");
    setPlumbPlan((p) => ({ ...p, runs: [...p.runs, ...created] }));
    setMsg(`${created.length} tube(s) ajouté(s) au plus court. Applique « Ø conseillés » pour régler les diamètres.`);
  };
  const applyDiams = () =>
    setPlumbPlan((p) => ({
      ...p,
      runs: p.runs.map((r) => {
        const i = an.runs[r.id];
        if (!i) return r;
        return { ...r, diameter: r.net === "eu" ? Math.max(r.diameter, i.recDiam) : i.recDiam };
      }),
    }));

  const defaultDiam = (n: PlumbNet, from: PlumbKind, to: PlumbKind) => (n === "eu" ? (from === "jonction" ? 50 : PLUMB[from].eu || (to === "chute" ? 100 : 40)) : to === "baignoire" || to === "ballon" || to === "nourrice_ef" || to === "nourrice_ecs" ? 20 : 16);

  const addDevice = (kind: PlumbKind, p: { x: number; y: number }) => {
    let d: PlumbDevice = { id: uid(), kind, x: p.x, y: p.y, rot: 0 };
    if (snap && SNAP.has(kind)) {
      const sn = snapToWall(floor, kind, p, sizeOf(d));
      if (sn) d = { ...d, x: sn.x, y: sn.y, rot: sn.rot };
    }
    setDevices((ds) => [...ds, d]);
    setSel({ t: "dev", id: d.id });
    setTool("select");
  };

  const onBgDown = (e: RPointerEvent<SVGSVGElement>) => {
    const p = svgPt(e);
    setMsg("");
    if (e.button === 1 || (tool === "select" && e.button === 0)) {
      panRef.current = { sx: e.clientX, sy: e.clientY, c: cam, moved: false, k: cam.w / (svgRef.current?.clientWidth || 1000) };
      svgRef.current?.setPointerCapture(e.pointerId);
      return;
    }
    if (tool === "add") addDevice(addKind, p);
    else if (tool === "tube" && draft) setDraft({ ...draft, pts: [...draft.pts, { floorId: floor.id, x: p.x, y: p.y }] });
  };

  const onDevDown = (e: RPointerEvent, d: PlumbDevice) => {
    e.stopPropagation();
    if (tool === "delete") return delDev(d.id);
    if (tool === "tube") {
      const dev = allDevs.find((x) => x.d.id === d.id)!;
      if (!draft) {
        const ok = net === "ef" ? isEfSource(d.kind) : net === "ecs" ? isEcsSource(d.kind) : isFixture(d.kind) || ["ballon", "pac", "jonction", "chute"].includes(d.kind);
        if (!ok) return setMsg(net === "ef" ? "L'eau froide part de l'arrivée d'eau ou d'une nourrice eau froide." : net === "ecs" ? "L'eau chaude part du ballon ou d'une nourrice eau chaude." : "L'évacuation part d'un appareil, d'une jonction ou de la chute.");
        setDraft({ fromId: d.id, net, pts: [] });
        return;
      }
      if (d.id === draft.fromId) return;
      const from = allDevs.find((x) => x.d.id === draft.fromId)!;
      const err = runRule(draft.net, from.d.kind, dev.d.kind);
      if (err) return setMsg(err);
      const run: PlumbRun = {
        id: uid(),
        net: draft.net,
        fromId: draft.fromId,
        toId: d.id,
        points: draft.pts,
        diameter: defaultDiam(draft.net, from.d.kind, dev.d.kind),
        material: draft.net === "eu" ? "pvc" : S.supplyMaterial === "multicouche" ? "multicouche" : "per",
        ortho: true,
        manual: true,
      };
      setPlumbPlan((p) => ({ ...p, runs: [...p.runs, run] }));
      setDraft(null);
      setSel({ t: "run", id: run.id });
      return;
    }
    if (tool === "select") {
      setSel({ t: "dev", id: d.id });
      svgRef.current?.setPointerCapture(e.pointerId);
      setDrag({ id: d.id, x: d.x, y: d.y, ox: d.x, oy: d.y });
    }
  };

  const onMove = (e: RPointerEvent<SVGSVGElement>) => {
    const p = svgPt(e);
    setMouse(p);
    const pan = panRef.current;
    if (pan) {
      const dx = (e.clientX - pan.sx) * pan.k;
      const dy = (e.clientY - pan.sy) * pan.k;
      if (Math.abs(e.clientX - pan.sx) + Math.abs(e.clientY - pan.sy) > 3) pan.moved = true;
      if (pan.moved) setCam({ ...pan.c, x: pan.c.x - dx, y: pan.c.y - dy });
      return;
    }
    if (drag) setDrag({ ...drag, x: p.x, y: p.y });
    if (hdrag) setHdrag({ ...hdrag, x: p.x, y: p.y });
    if (sdrag) setSdrag({ ...sdrag, off: (sdrag.axis === "y" ? p.y : p.x) - sdrag.start });
  };

  const onUp = () => {
    const pan = panRef.current;
    if (pan) {
      panRef.current = null;
      if (!pan.moved && tool === "select") setSel(null);
      return;
    }
    if (drag) {
      const dev = devices.find((d) => d.id === drag.id);
      setDrag(null);
      if (!dev || Math.hypot(drag.x - drag.ox, drag.y - drag.oy) < 2) return;
      let nd: PlumbDevice = { ...dev, x: drag.x, y: drag.y };
      if (snap && SNAP.has(dev.kind)) {
        const sn = snapToWall(floor, dev.kind, { x: drag.x, y: drag.y }, sizeOf(dev));
        if (sn) nd = { ...nd, x: sn.x, y: sn.y, rot: sn.rot };
      }
      const list = devices.map((d) => (d.id === nd.id ? nd : d));
      updateFloor(floor.id, { plumbDevices: list });
      const tmp = { ...project, floors: project.floors.map((f) => (f.id === floor.id ? { ...f, plumbDevices: list } : f)) };
      setPlumbPlan((p) => ({ ...p, runs: p.runs.map((r) => ((r.fromId === nd.id || r.toId === nd.id) && !r.manual ? rerouteRun(tmp, r) : r)) }));
    }
    if (hdrag) {
      const r = plan.runs.find((x) => x.id === hdrag.runId);
      setHdrag(null);
      if (r) patchRun(r.id, { points: r.points.map((p, i) => (i === hdrag.idx ? { ...p, x: hdrag.x, y: hdrag.y } : p)), manual: true });
    }
    if (sdrag) {
      const r = plan.runs.find((x) => x.id === sdrag.runId);
      const info = r && an.runs[r.id];
      setSdrag(null);
      if (r && info && Math.abs(sdrag.off) > 1) {
        const np = simplifyPts(jog(info.path, sdrag.k, sdrag.axis, sdrag.off));
        patchRun(r.id, { points: np.slice(1, -1).map((p) => ({ floorId: p.floorId, x: p.x, y: p.y })), ortho: true, manual: true });
      }
    }
  };

  const pos = (d: PlumbDevice) => (drag && drag.id === d.id ? { x: drag.x, y: drag.y } : { x: d.x, y: d.y });
  const startOf = draft ? allDevs.find((x) => x.d.id === draft.fromId) : undefined;
  const selDev = sel?.t === "dev" ? allDevs.find((x) => x.d.id === sel.id) : undefined;
  const selRun = sel?.t === "run" ? plan.runs.find((r) => r.id === sel.id) : undefined;
  const selInfo = selRun ? an.runs[selRun.id] : undefined;
  const devName = (id: string) => {
    const x = allDevs.find((q) => q.d.id === id);
    return x ? kindName(x.d) : "?";
  };
  const m = an.meters;
  const sum = (o: Record<number, number>) => Object.values(o).reduce((s, n) => s + n, 0);
  const totalCost = lines.reduce((s, l) => s + l.qty * (S.prices[l.key] ?? 0), 0);

  const shape = (d: PlumbDevice) => {
    const sp = PLUMB[d.kind];
    const { x, y } = pos(d);
    const st = an.devStatus[d.id];
    const picked = sel?.t === "dev" && sel.id === d.id;
    const stroke = picked ? "#2563eb" : st ? COL[st] : "#334155";
    const common = { onPointerDown: (e: RPointerEvent) => onDevDown(e, d), style: { cursor: tool === "select" ? "move" : "pointer" } };
    const sz = sizeOf(d);
    if (d.kind === "jonction")
      return <circle key={d.id} {...common} cx={x} cy={y} r={5 * u + 1} fill="#fff" stroke={stroke} strokeWidth={picked ? 3 * u : 1.6 * u} />;
    const min = sp.group === "infra" ? 14 * u : 0;
    const w = Math.max(sz.w * scale, min);
    const h = Math.max(sz.d * scale, min);
    const sw = (picked ? 3 : 1.6) * u;
    let inner: ReactNode = null;
    switch (d.kind) {
      case "wc":
        inner = (
          <>
            <rect x={-w / 2 + 2} y={-h / 2 + 2} width={w - 4} height={h * 0.28} fill="#cbd5e1" stroke="#64748b" strokeWidth={0.8 * u} />
            <ellipse cx={0} cy={h * 0.12} rx={w * 0.38} ry={h * 0.32} fill="#fff" stroke="#64748b" strokeWidth={1 * u} />
          </>
        );
        break;
      case "lavabo":
      case "bidet":
      case "lave_mains":
        inner = <ellipse cx={0} cy={0} rx={w * 0.32} ry={h * 0.3} fill="#fff" stroke="#0369a1" strokeWidth={1 * u} />;
        break;
      case "double_vasque":
        inner = (
          <>
            <ellipse cx={-w * 0.24} cy={0} rx={w * 0.2} ry={h * 0.3} fill="#fff" stroke="#0369a1" strokeWidth={1 * u} />
            <ellipse cx={w * 0.24} cy={0} rx={w * 0.2} ry={h * 0.3} fill="#fff" stroke="#0369a1" strokeWidth={1 * u} />
          </>
        );
        break;
      case "douche":
      case "double_douche":
        inner = (
          <>
            <line x1={-w / 2} y1={-h / 2} x2={w / 2} y2={h / 2} stroke="#0891b2" strokeWidth={0.8 * u} opacity={0.6} />
            <line x1={w / 2} y1={-h / 2} x2={-w / 2} y2={h / 2} stroke="#0891b2" strokeWidth={0.8 * u} opacity={0.6} />
            <circle cx={d.kind === "double_douche" ? -w * 0.25 : 0} cy={0} r={3 * u + 1} fill="#fff" stroke="#0891b2" strokeWidth={1 * u} />
            {d.kind === "double_douche" && <circle cx={w * 0.25} cy={0} r={3 * u + 1} fill="#fff" stroke="#0891b2" strokeWidth={1 * u} />}
          </>
        );
        break;
      case "baignoire":
        inner = <rect x={-w / 2 + 4} y={-h / 2 + 4} width={w - 8} height={h - 8} rx={Math.min(w, h) * 0.3} fill="#fff" stroke="#0e7490" strokeWidth={1 * u} />;
        break;
      case "evier":
        inner = (
          <>
            <rect x={-w * 0.45} y={-h * 0.32} width={w * 0.5} height={h * 0.64} rx={3} fill="#fff" stroke="#475569" strokeWidth={1 * u} />
            <rect x={w * 0.12} y={-h * 0.32} width={w * 0.3} height={h * 0.64} rx={3} fill="#fff" stroke="#475569" strokeWidth={1 * u} />
          </>
        );
        break;
      case "lave_linge":
      case "lave_vaisselle":
        inner = <circle cx={0} cy={0} r={Math.min(w, h) * 0.3} fill="#fff" stroke="#64748b" strokeWidth={1 * u} />;
        break;
      case "chute":
      case "egout":
        inner = null;
        break;
      default:
        inner = null;
    }
    const round = d.kind === "arrivee" || d.kind === "chute";
    return (
      <g key={d.id} {...common}>
        <g transform={`translate(${x} ${y}) rotate(${d.rot ?? 0})`}>
          {round ? (
            <circle r={Math.max(w, h) / 2} fill={sp.color} fillOpacity={0.85} stroke={stroke} strokeWidth={sw} />
          ) : (
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={3} fill={sp.color} fillOpacity={sp.group === "infra" ? 0.9 : 0.22} stroke={stroke} strokeWidth={sw} />
          )}
          {inner}
          {sp.group !== "infra" && <line x1={-w / 2} y1={-h / 2} x2={w / 2} y2={-h / 2} stroke="#111" strokeWidth={2.4 * u} />}
        </g>
        {(sp.group === "infra" || cam.w < 900) && (
          <text x={x} y={y + (sp.group === "infra" ? 3.5 * u : Math.max(w, h) / 2 + 11 * u)} textAnchor="middle" fontSize={(sp.group === "infra" ? 9 : 10) * u} fontWeight={700} fill={sp.group === "infra" ? "#fff" : "#0f172a"} stroke={sp.group === "infra" ? "none" : "#fff"} strokeWidth={3 * u} paintOrder="stroke" style={{ pointerEvents: "none" }}>
            {sp.group === "infra" ? sp.short : d.label || sp.short}
          </text>
        )}
      </g>
    );
  };

  const toolBtn = (t: Tool, label: string) => (
    <button key={t} className={tool === t ? btnOn : btn} onClick={() => { setTool(t); setDraft(null); setMsg(""); }}>{label}</button>
  );

  const cotes = selRun && selInfo ? runCotes(project, selRun, selInfo.path) : [];

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl uppercase">Plan de plomberie</h1>
        <p className="text-sm text-black/60">
          Place les appareils, l'arrivée d'eau, le ballon, les nourrices et la chute : le site trace les tubes d'eau et d'évacuation au plus court, mesure tout, vérifie les diamètres et les pentes, et alimente la liste de matériel.
        </p>
      </div>

      <HelpBox id="planplomb">
        <ol>
          <li><b>Placement automatique</b> : « Placer automatiquement » pose les appareils dans chaque pièce d'eau (WC, salle de bain, cuisine, buanderie), choisit le local technique, place l'arrivée d'eau, le ballon, les nourrices, la chute (à l'aplomb d'un étage à l'autre) et la sortie d'égout, puis trace tous les tubes. Une salle de bain de 8 m² ou plus reçoit une double douche et une double vasque.</li>
          <li><b>Ajouter / déplacer</b> : choisis un appareil dans la palette puis clique sur le plan ; il se colle au mur si « Aimanter aux murs » est coché. Glisse un élément pour le déplacer : ses tubes sont retracés tout seuls (sauf ceux que tu as modifiés à la main).</li>
          <li><b>Déplacer un tube</b> : clique-le (outil « Sélection »). Tire un <b>rond bleu</b> pour déplacer un point de passage, ou le <b>losange</b> au milieu d'un tronçon pour le décaler d'un bloc (le tube garde ses angles droits). Double-clic sur un rond pour le retirer. « Retracer au plus court » relance l'optimisation sur ce tube.</li>
          <li><b>Tracer à la main</b> : outil « Tracer un tube », choisis le réseau (eau froide, eau chaude, évacuation), clique sur la source, ajoute des points de passage, termine sur l'appareil. Entre deux étages, change d'étage en cours de tracé : la hauteur est comptée.</li>
          <li><b>Optimiser</b> : « Réoptimiser les tracés » garde tes éléments et retrace tout au plus court (chemin à angle droit, peu de virages, peu de parois traversées). « Réoptimiser aussi nourrices, ballon et chute » cherche en plus la meilleure place pour ces éléments.</li>
          <li><b>Reproduire sur le chantier</b> : clique un tube pour lire ses cotes (distance au bord de la pièce de chaque point, longueur et sens de chaque tronçon). « Fiche de traçage (PDF) » imprime les plans de chaque étage avec les tubes cotés, le tableau des tubes et la liste de matériel.</li>
          <li><b>Diagnostic</b> : vert = conforme, orange = proche de la limite, rouge = hors limite (vitesse d'eau, diamètre d'évacuation, longueur jusqu'à l'égout, pente impossible, eau chaude trop lente, appareil non raccordé). Clique une ligne pour sélectionner l'élément.</li>
          <li><b>Chiffrage</b> : tant que « Utiliser ce plan dans le chiffrage Sanitaire » est coché, appareils, tubes, raccords et accessoires viennent du plan, avec les prix de Matériaux → Sanitaire. Le prix de la PAC et du ballon reste dans le poste Chauffage : ici on ne compte que leurs raccordements.</li>
        </ol>
        <p>Pentes, longueurs maxi et vitesses sont des repères prudents, modifiables en bas de page. Vérifie toujours les portes, les poutres et les réservations avant de percer : le plan ne les connaît pas. DTU 60.1 / 60.11 et notices des fabricants font foi.</p>
      </HelpBox>

      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold">
            Étage
            <select className={inp} value={floor.id} onChange={(e) => { setFloorId(e.target.value); setSel(null); setDraft(null); }}>
              {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <button className={btn} disabled={!canUndo} onClick={undo} title="Annule la dernière modification (Ctrl+Z)">↶ Retour</button>
          <button className={btnOn} onClick={() => { if (!allDevs.length || confirm("Remplacer les appareils et le réseau actuels par un placement automatique optimisé ?")) autoPlace({ place: true, optimizeInfra: true }); }}>Placer automatiquement</button>
          <button className={btn} onClick={() => autoPlace({ place: false, optimizeInfra: false })} title="Garde tous tes éléments, retrace tous les tubes (sauf ceux faits main)">Réoptimiser les tracés</button>
          <button className={btn} onClick={() => { if (confirm("Déplacer aussi l'arrivée, le ballon, les nourrices et la chute à leur meilleure place ? Les tubes faits à la main seront remplacés.")) autoPlace({ place: false, optimizeInfra: true }); }}>Réoptimiser aussi nourrices, ballon et chute</button>
          <button className={btn} onClick={() => connectAll()} title="Ajoute les tubes manquants pour les appareils non reliés">Raccorder les appareils non reliés</button>
          <button className={btn} onClick={applyDiams}>Ø conseillés</button>
          <button className={btn} onClick={() => exportPlumbPdf(project)}>Fiche de traçage (PDF)</button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {toolBtn("select", "Sélection / déplacer")}
          {toolBtn("tube", "Tracer un tube")}
          {toolBtn("delete", "Supprimer")}
          {tool === "tube" && (
            <span className="ml-2 flex gap-1">
              {(["ef", "ecs", "eu"] as PlumbNet[]).map((n) => (
                <button key={n} className={net === n ? btnOn : btn} style={net === n ? undefined : { borderColor: NET_INFO[n].color, color: NET_INFO[n].color }} onClick={() => { setNet(n); setDraft(null); }}>{NET_INFO[n].label}</button>
              ))}
            </span>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Aimanter aux murs</label>
            {(["ef", "ecs", "eu"] as PlumbNet[]).map((n) => (
              <label key={n} className="flex items-center gap-1" style={{ color: NET_INFO[n].color }}><input type="checkbox" checked={layers[n]} onChange={(e) => setLayers({ ...layers, [n]: e.target.checked })} /> {NET_INFO[n].short}</label>
            ))}
            <label className="flex items-center gap-1"><input type="checkbox" checked={layers.labels} onChange={(e) => setLayers({ ...layers, labels: e.target.checked })} /> Ø et longueurs</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={layers.dims} onChange={(e) => setLayers({ ...layers, dims: e.target.checked })} /> Cotes de tous les tronçons</label>
            <button className={btn} onClick={() => setCam((c) => ({ ...c, w: c.w / 1.3, h: c.h / 1.3, x: c.x + c.w * 0.115, y: c.y + c.h * 0.115 }))}>＋</button>
            <button className={btn} onClick={() => setCam((c) => ({ ...c, w: c.w * 1.3, h: c.h * 1.3, x: c.x - c.w * 0.15, y: c.y - c.h * 0.15 }))}>－</button>
            <button className={btn} onClick={fitCam}>Ajuster</button>
          </span>
        </div>
        <div className="space-y-1.5">
          {PLUMB_GROUPS.map((g) => (
            <div key={g.id} className="flex flex-wrap items-center gap-1.5">
              <span className="w-44 shrink-0 text-[11px] font-semibold text-black/50">{g.label}</span>
              {g.kinds.map((k) => (
                <button key={k} className={tool === "add" && addKind === k ? btnOn : btn} onClick={() => { setTool("add"); setAddKind(k); setDraft(null); setMsg(""); }}>+ {PLUMB[k].label}</button>
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className={`min-h-[34px] rounded-lg px-3 py-2 text-xs ${msg || draft || tool === "add" ? "bg-amber-50 text-amber-900" : "text-black/40"}`}>
        {msg ||
          (draft
            ? "Clique pour poser des points de passage, puis sur l'appareil d'arrivée. Échap pour annuler."
            : tool === "tube"
              ? "Clique d'abord sur la source du tube (arrivée / nourrice / ballon pour l'eau, appareil pour l'évacuation)."
              : tool === "add"
                ? `Clique sur le plan pour poser : ${PLUMB[addKind].label}. Échap pour annuler.`
                : "Glisse un élément pour le déplacer, clique un tube pour le modifier, glisse le fond pour te déplacer, molette pour zoomer.")}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className={`${card} p-2`}>
          <svg
            ref={svgRef}
            viewBox={`${cam.x} ${cam.y} ${cam.w} ${cam.h}`}
            className="w-full touch-none select-none rounded-lg bg-[#f4f3ee]"
            style={{ cursor: tool === "select" ? "grab" : "crosshair", height: "72vh", minHeight: 420 }}
            onPointerDown={onBgDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
          >
            {floor.planImage && <image href={floor.planImage} x={bgRect(floor).x} y={bgRect(floor).y} width={bgRect(floor).w} height={bgRect(floor).h} opacity={0.45} preserveAspectRatio="none" />}
            {floor.rooms.map((r) => {
              const pts = pointsForRoom(r, scale);
              const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
              const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
              return (
                <g key={r.id} style={{ pointerEvents: "none" }}>
                  <polygon points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill={r.color} fillOpacity={0.15} stroke="#475569" strokeWidth={1.5 * u} />
                  <text x={cx} y={cy} textAnchor="middle" fontSize={12 * u} fill="#334155" opacity={0.7}>{r.name}</text>
                </g>
              );
            })}

            {plan.runs.map((r) => {
              const i = an.runs[r.id];
              if (!i || !layers[r.net]) return null;
              const preview = sdrag && sdrag.runId === r.id ? jog(i.path, sdrag.k, sdrag.axis, sdrag.off) : i.path;
              const path = hdrag && hdrag.runId === r.id ? previewWp(i.path, r, hdrag) : preview;
              const segs: { a: PPt; b: PPt }[] = [];
              for (let k = 1; k < path.length; k++) if (path[k - 1].floorId === floor.id && path[k].floorId === floor.id) segs.push({ a: path[k - 1], b: path[k] });
              if (!segs.length) return null;
              const picked = sel?.t === "run" && sel.id === r.id;
              const longest = [...segs].sort((p, q) => Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) - Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y))[0];
              const lw = ((r.net === "eu" ? LW_EU[r.diameter] : LW_SUPPLY[r.diameter]) ?? 3) * u * 1.3;
              const color = NET_INFO[r.net].color;
              const dash = r.net === "ecs" ? undefined : undefined;
              return (
                <g key={r.id} opacity={picked || !sel || sel.t !== "run" ? 1 : 0.55}>
                  {i.status !== "ok" && segs.map((s, k) => <line key={`h${k}`} x1={s.a.x} y1={s.a.y} x2={s.b.x} y2={s.b.y} stroke={COL[i.status]} strokeWidth={lw + 5 * u} strokeLinecap="round" opacity={0.35} />)}
                  {segs.map((s, k) => (
                    <g key={k}>
                      <line x1={s.a.x} y1={s.a.y} x2={s.b.x} y2={s.b.y} stroke={color} strokeWidth={picked ? lw + 1.5 * u : lw} strokeLinecap="round" strokeDasharray={dash} />
                      <line
                        x1={s.a.x} y1={s.a.y} x2={s.b.x} y2={s.b.y} stroke="transparent" strokeWidth={16 * u} style={{ cursor: "pointer" }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          if (tool === "delete") delRun(r.id);
                          else if (tool === "select") setSel({ t: "run", id: r.id });
                        }}
                      />
                      {(layers.dims || picked) && Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > 18 * u && (
                        <text x={(s.a.x + s.b.x) / 2} y={(s.a.y + s.b.y) / 2 + (Math.abs(s.b.x - s.a.x) >= Math.abs(s.b.y - s.a.y) ? 11 * u : 0)} dx={Math.abs(s.b.x - s.a.x) >= Math.abs(s.b.y - s.a.y) ? 0 : 12 * u} fontSize={9 * u} textAnchor="middle" fill="#0f172a" stroke="#fff" strokeWidth={3 * u} paintOrder="stroke" style={{ pointerEvents: "none" }}>
                          {Math.round((Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) / scale) * 100)} cm
                        </text>
                      )}
                    </g>
                  ))}
                  {layers.labels && (
                    <text x={(longest.a.x + longest.b.x) / 2} y={(longest.a.y + longest.b.y) / 2 - 6 * u} fontSize={10 * u} fontWeight={700} fill={color} textAnchor="middle" stroke="#fff" strokeWidth={3 * u} paintOrder="stroke" style={{ pointerEvents: "none" }}>
                      Ø{r.diameter} · {f1(i.length)} m
                    </text>
                  )}
                </g>
              );
            })}

            {draft && startOf && (
              <polyline
                points={[`${startOf.d.x},${startOf.d.y}`, ...draft.pts.filter((p) => p.floorId === floor.id).map((p) => `${p.x},${p.y}`), `${mouse.x},${mouse.y}`].join(" ")}
                fill="none" stroke={NET_INFO[draft.net].color} strokeWidth={3 * u} strokeDasharray={`${6 * u} ${4 * u}`} style={{ pointerEvents: "none" }}
              />
            )}
            {devices.map(shape)}

            {selRun && selInfo && tool === "select" && (
              <g>
                {selInfo.path.slice(0, -1).map((p, k) => {
                  const q = selInfo.path[k + 1];
                  if (p.floorId !== floor.id || q.floorId !== floor.id) return null;
                  const len = Math.hypot(q.x - p.x, q.y - p.y);
                  const horizontal = Math.abs(q.x - p.x) >= Math.abs(q.y - p.y);
                  const axisAligned = horizontal ? Math.abs(q.y - p.y) < 3 : Math.abs(q.x - p.x) < 3;
                  if (len < 14 * u || !axisAligned) return null;
                  const mx = (p.x + q.x) / 2;
                  const my = (p.y + q.y) / 2;
                  return (
                    <rect
                      key={`m${k}`} x={mx - 5 * u} y={my - 5 * u} width={10 * u} height={10 * u} transform={`rotate(45 ${mx} ${my})`}
                      fill="#fff" stroke="#2563eb" strokeWidth={1.8 * u} style={{ cursor: horizontal ? "ns-resize" : "ew-resize" }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        svgRef.current?.setPointerCapture(e.pointerId);
                        const axis = horizontal ? "y" : "x";
                        const pt = svgPt(e);
                        setSdrag({ runId: selRun.id, k, axis, start: axis === "y" ? pt.y : pt.x, off: 0 });
                      }}
                    />
                  );
                })}
                {selRun.points.map((p, idx) => {
                  if (p.floorId !== floor.id) return null;
                  const hx = hdrag && hdrag.runId === selRun.id && hdrag.idx === idx ? hdrag.x : p.x;
                  const hy = hdrag && hdrag.runId === selRun.id && hdrag.idx === idx ? hdrag.y : p.y;
                  return (
                    <circle
                      key={`w${idx}`} cx={hx} cy={hy} r={6 * u} fill="#2563eb" stroke="#fff" strokeWidth={1.5 * u} style={{ cursor: "move" }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        svgRef.current?.setPointerCapture(e.pointerId);
                        setHdrag({ runId: selRun.id, idx, x: p.x, y: p.y });
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        patchRun(selRun.id, { points: selRun.points.filter((_, i) => i !== idx), manual: true });
                      }}
                    />
                  );
                })}
              </g>
            )}
          </svg>
          <p className="px-2 pt-1 text-[11px] text-black/50">
            <span style={{ color: NET_INFO.ef.color }}>■ eau froide</span> · <span style={{ color: NET_INFO.ecs.color }}>■ eau chaude</span> · <span style={{ color: NET_INFO.eu.color }}>■ évacuation</span> · halo rouge / orange = tube hors limite ou proche de la limite. L'épaisseur du trait suit le diamètre. Le trait noir sur un appareil marque son dos (côté mur).
          </p>
        </div>

        <div className="space-y-3 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:self-start xl:overflow-y-auto xl:pr-1">
          <div className={card}>
            <div className="mb-2 text-sm font-semibold">Diagnostic</div>
            <ul className="space-y-1.5 text-xs">
              {an.issues.length === 0 && <li className="text-black/50">Place des appareils (ou lance le placement automatique) puis trace les tubes.</li>}
              {an.issues.map((i, k) => (
                <li
                  key={k}
                  className="cursor-pointer rounded-md px-2 py-1"
                  style={{ background: `${COL[i.level]}18`, color: i.level === "ok" ? "#166534" : "#1f2937" }}
                  onClick={() => {
                    if (!i.ref) return;
                    const dv = allDevs.find((x) => x.d.id === i.ref);
                    if (dv) {
                      setFloorId(dv.f.id);
                      setSel({ t: "dev", id: i.ref });
                    } else if (plan.runs.some((r) => r.id === i.ref)) setSel({ t: "run", id: i.ref });
                  }}
                >
                  <b style={{ color: COL[i.level] }}>{i.level === "ok" ? "✓" : i.level === "warn" ? "!" : "✗"}</b> {i.text}
                </li>
              ))}
            </ul>
            <div className="mt-3 space-y-0.5 border-t border-black/10 pt-2 text-xs">
              <div><b style={{ color: NET_INFO.ef.color }}>Eau froide</b> : {SUPPLY_DIAMS.map((d) => `Ø${d} ${f1(m.ef[d] ?? 0)} m`).join(" · ")} (total {f1(sum(m.ef))} m)</div>
              <div><b style={{ color: NET_INFO.ecs.color }}>Eau chaude</b> : {SUPPLY_DIAMS.map((d) => `Ø${d} ${f1(m.ecs[d] ?? 0)} m`).join(" · ")} (total {f1(sum(m.ecs))} m)</div>
              <div><b style={{ color: NET_INFO.eu.color }}>Évacuation</b> : {EU_DIAMS.map((d) => `Ø${d} ${f1(m.eu[d] ?? 0)} m`).join(" · ")} (total {f1(sum(m.eu))} m)</div>
              {an.stacks.length > 0 && <div className="text-black/60">dont {an.stacks.length} chute(s) + ventilation primaire : {f1(an.stacks.reduce((s, x) => s + x.lengthM, 0))} m en Ø100 · {an.bends} coude(s) sur les tracés</div>}
            </div>
            <label className="mt-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={S.useMeasured !== false} onChange={() => patchSettings("sanitaire", (v) => ({ ...v, useMeasured: v.useMeasured === false }))} />
              Utiliser ce plan dans le chiffrage Sanitaire
            </label>
          </div>

          {selRun && selInfo && (
            <div className={`${card} space-y-2 text-xs`}>
              <div className="text-sm font-semibold" style={{ color: NET_INFO[selRun.net].color }}>{NET_INFO[selRun.net].label}</div>
              <div className="text-black/70">{devName(selRun.fromId)} → {devName(selRun.toId)}</div>
              <div>
                Longueur {f1(selInfo.length)} m (à plat {f1(selInfo.horiz)} m
                {selInfo.vert > 0 ? ` + ${f1(selInfo.vert)} m entre étages` : ""} + {f1(selInfo.rises)} m de montées / descentes) · {selInfo.bends} coude(s)
              </div>
              {selRun.net !== "eu" ? (
                <div>Débit retenu {fmtN(selInfo.flow, 2)} l/s ({selInfo.taps} point(s) d'eau) · vitesse {f1(selInfo.velocity)} m/s{selRun.net === "ecs" && selInfo.volumeL > 0 ? ` · ${f1(selInfo.volumeL)} L à tirer` : ""}</div>
              ) : (
                <div>Débit de calcul {fmtN(selInfo.flow, 2)} l/s{an.euPaths[selRun.fromId] ? ` · pente : ${f1(an.euPaths[selRun.fromId].length)} m × ${L.slopeCmPerM} cm/m = ${f1(an.euPaths[selRun.fromId].dropCm)} cm` : ""}</div>
              )}
              {selInfo.msgs.map((t, k) => <div key={k} className="rounded bg-amber-50 px-2 py-1 text-amber-900">{t}</div>)}
              <div className="flex gap-2">
                <select className={inp} value={selRun.diameter} onChange={(e) => patchRun(selRun.id, { diameter: Number(e.target.value) })}>
                  {(selRun.net === "eu" ? EU_DIAMS : SUPPLY_DIAMS).map((d) => <option key={d} value={d}>Ø{d} mm</option>)}
                </select>
                <button className={btn} onClick={() => patchRun(selRun.id, { diameter: selInfo.recDiam })}>Ø conseillé : {selInfo.recDiam}</button>
              </div>
              {selRun.net !== "eu" && (
                <label className="block font-semibold">Matériau
                  <select className={inp} value={selRun.material} onChange={(e) => patchRun(selRun.id, { material: e.target.value as PlumbRun["material"] })}>
                    <option value="per">PER</option>
                    <option value="multicouche">Multicouche</option>
                  </select>
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <button className={btn} onClick={() => setPlumbPlan((p) => ({ ...p, runs: p.runs.map((r) => (r.id === selRun.id ? rerouteRun(project, r) : r)) }))}>Retracer au plus court</button>
                <button className={btn} onClick={() => patchRun(selRun.id, { points: [], manual: true })}>Tube droit (sans points)</button>
                <button className={btn} onClick={() => delRun(selRun.id)}>Supprimer</button>
              </div>
              <div className="border-t border-black/10 pt-2">
                <div className="mb-1 font-semibold">Cotes pour reproduire le tracé</div>
                <p className="mb-1 text-black/50">Distances prises depuis le bord gauche et le bord haut de la pièce, dans le sens du plan.</p>
                <ol className="space-y-1">
                  {cotes.map((c, k) => (
                    <li key={k} className="rounded bg-black/[0.03] px-2 py-1">
                      <b>{c.label}</b> — {c.floorName}, {c.roomName} : à {fmtN(c.fromLeft, 2)} m du bord gauche et {fmtN(c.fromTop, 2)} m du bord haut
                      {c.next ? <span className="text-black/60"> · puis {fmtN(c.next.len, 2)} m {c.next.dir}</span> : null}
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          )}

          {selDev && (
            <div className={`${card} space-y-2 text-xs`}>
              <div className="text-sm font-semibold">{PLUMB[selDev.d.kind].label}</div>
              <div className="text-black/60">{selDev.f.name}</div>
              <label className="block font-semibold">Nom
                <input className={inp} value={selDev.d.label ?? ""} placeholder={PLUMB[selDev.d.kind].label} onChange={(e) => patchDevOn(selDev.f.id, selDev.d.id, { label: e.target.value })} />
              </label>
              {selDev.d.kind !== "jonction" && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="font-semibold">Largeur (m)
                      <input className={inp} type="number" min={0.05} step={0.05} value={sizeOf(selDev.d).w} onChange={(e) => patchDevOn(selDev.f.id, selDev.d.id, { w: Number(e.target.value) })} />
                    </label>
                    <label className="font-semibold">Profondeur (m)
                      <input className={inp} type="number" min={0.05} step={0.05} value={sizeOf(selDev.d).d} onChange={(e) => patchDevOn(selDev.f.id, selDev.d.id, { d: Number(e.target.value) })} />
                    </label>
                  </div>
                  <div className="flex gap-2">
                    <button className={btn} onClick={() => patchDevOn(selDev.f.id, selDev.d.id, { rot: ((selDev.d.rot ?? 0) + 270) % 360 })}>↺ 90°</button>
                    <button className={btn} onClick={() => patchDevOn(selDev.f.id, selDev.d.id, { rot: ((selDev.d.rot ?? 0) + 90) % 360 })}>↻ 90°</button>
                  </div>
                </>
              )}
              <div className="text-black/60">
                {PLUMB[selDev.d.kind].ef && "EF "}
                {PLUMB[selDev.d.kind].ecs && "ECS "}
                {PLUMB[selDev.d.kind].eu > 0 && `· évacuation Ø${PLUMB[selDev.d.kind].eu} mini`}
                {PLUMB[selDev.d.kind].lines.length > 0 && ` · matériel : ${PLUMB[selDev.d.kind].lines.map((l) => (l.qty > 1 ? `${l.qty} × ` : "") + l.name).join(", ")}`}
              </div>
              <div className="flex flex-wrap gap-2">
                <button className={btn} onClick={() => connectAll(selDev.d.id)}>Raccorder cet élément</button>
                {(selDev.d.kind === "chute" || selDev.d.kind === "nourrice_ef" || selDev.d.kind === "nourrice_ecs") && floors.length > 1 && (
                  <button
                    className={btn}
                    title="Place le même élément des autres étages exactement au-dessus / au-dessous"
                    onClick={() => {
                      for (const f of floors) if (f.id !== selDev.f.id) updateFloor(f.id, (ff) => ({ ...ff, plumbDevices: (ff.plumbDevices ?? []).map((d) => (d.kind === selDev.d.kind ? { ...d, x: selDev.d.x, y: selDev.d.y } : d)) }));
                      setMsg("Position copiée sur les autres étages : retrace les tubes concernés avec « Retracer au plus court ».");
                    }}
                  >
                    Aligner sur les autres étages
                  </button>
                )}
                <button className={btn} onClick={() => delDev(selDev.d.id)}>Supprimer</button>
              </div>
            </div>
          )}

          <div className={card}>
            <div className="mb-2 flex items-center justify-between text-sm font-semibold">
              <span>Matériel d'après le plan</span>
              <span className="text-xs font-normal text-black/60">{fmtE(totalCost)} HT</span>
            </div>
            {lines.length === 0 ? (
              <p className="text-xs text-black/50">Pose des appareils pour voir la liste.</p>
            ) : (
              <table className="w-full text-xs">
                <tbody>
                  {(["Appareils", "Alimentation", "Évacuation"] as const).map((cat) => (
                    <FragmentRows key={cat} title={cat} rows={lines.filter((l) => l.category === cat)} prices={S.prices} />
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-[11px] text-black/50">Les prix se règlent dans Matériaux → Sanitaire. Quantités avec {S.wastePct}% de chute pour les tubes. PAC et ballon : leur achat est dans le poste Chauffage.</p>
          </div>

          <div className={`${card} space-y-2 text-xs`}>
            <div className="text-sm font-semibold">Réglages et limites de contrôle</div>
            <p className="text-black/50">Valeurs indicatives : DTU 60.1 / 60.11 et notices des fabricants font foi.</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="font-semibold">Alimentation
                <select className={inp} value={S.supplyMaterial ?? "per"} onChange={(e) => patchSettings("sanitaire", (v) => ({ ...v, supplyMaterial: e.target.value as "per" | "multicouche" }))}>
                  <option value="per">PER</option>
                  <option value="multicouche">Multicouche</option>
                </select>
              </label>
              <label className="font-semibold">Vitesse d'eau max (m/s)
                <input className={inp} type="number" min={0.5} step={0.1} value={L.vMax} onChange={(e) => setLimit({ vMax: Number(e.target.value) })} />
              </label>
              <label className="font-semibold">Eau chaude : volume max (L)
                <input className={inp} type="number" min={0.5} step={0.5} value={L.ecsVolumeL} onChange={(e) => setLimit({ ecsVolumeL: Number(e.target.value) })} />
              </label>
              <label className="font-semibold">Pente évacuation (cm/m)
                <input className={inp} type="number" min={0.5} step={0.5} value={L.slopeCmPerM} onChange={(e) => setLimit({ slopeCmPerM: Number(e.target.value) })} />
              </label>
              <label className="font-semibold">Hauteur dispo pour la pente (cm)
                <input className={inp} type="number" min={1} value={L.dropAvailCm} onChange={(e) => setLimit({ dropAvailCm: Number(e.target.value) })} />
              </label>
              <label className="font-semibold">Paroi traversée = n m en plus
                <input className={inp} type="number" min={0} step={0.1} value={L.wallPenaltyM} onChange={(e) => setLimit({ wallPenaltyM: Number(e.target.value) })} />
              </label>
              <label className="font-semibold">Remontée toiture (m)
                <input className={inp} type="number" min={0} step={0.1} value={S.roofRiseM ?? 1.5} onChange={(e) => patchSettings("sanitaire", (v) => ({ ...v, roofRiseM: Number(e.target.value) }))} />
              </label>
              <label className="font-semibold">Chute sous le plancher (m)
                <input className={inp} type="number" min={0} step={0.1} value={S.chuteBelowM ?? 0.5} onChange={(e) => patchSettings("sanitaire", (v) => ({ ...v, chuteBelowM: Number(e.target.value) }))} />
              </label>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {EU_DIAMS.map((d) => (
                <label key={d} className="font-semibold">Ø{d} max (m)
                  <input className={inp} type="number" min={1} value={L.maxEu[d]} onChange={(e) => setLimit({ maxEu: { ...L.maxEu, [d]: Number(e.target.value) } })} />
                </label>
              ))}
            </div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={S.fourreau !== false} onChange={(e) => patchSettings("sanitaire", (v) => ({ ...v, fourreau: e.target.checked }))} /> Tubes d'alimentation sous fourreau</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={S.insulateEf !== false} onChange={(e) => patchSettings("sanitaire", (v) => ({ ...v, insulateEf: e.target.checked }))} /> Calorifuger aussi l'eau froide</label>
          </div>
        </div>
      </div>
    </div>
  );

  function patchDevOn(fid: string, id: string, patch: Partial<PlumbDevice>) {
    updateFloor(fid, (f) => ({ ...f, plumbDevices: (f.plumbDevices ?? []).map((d) => (d.id === id ? { ...d, ...patch } : d)) }));
  }
}

function FragmentRows({ title, rows, prices }: { title: string; rows: ReturnType<typeof plumbLines>; prices: Record<string, number> }) {
  if (!rows.length) return null;
  return (
    <>
      <tr><td colSpan={3} className="pt-2 text-[11px] font-semibold uppercase text-black/50">{title}</td></tr>
      {rows.map((l) => (
        <tr key={l.key + l.name} className="border-t border-black/5">
          <td className="py-0.5 pr-2">{l.name}{l.note ? <span className="text-black/40"> · {l.note}</span> : null}</td>
          <td className="whitespace-nowrap py-0.5 pr-2 text-right">{fmtN(l.qty, 0)} {l.unit}</td>
          <td className="whitespace-nowrap py-0.5 text-right">{fmtE(l.qty * (prices[l.key] ?? 0))}</td>
        </tr>
      ))}
    </>
  );
}

/** Décale le tronçon k d'un bloc, perpendiculairement : le tube garde ses angles droits. */
function jog(path: PPt[], k: number, axis: "x" | "y", off: number): PPt[] {
  const P = path[k];
  const Q = path[k + 1];
  const mv = (p: PPt): PPt => (axis === "y" ? { ...p, y: p.y + off } : { ...p, x: p.x + off });
  return [...path.slice(0, k + 1), mv(P), mv(Q), ...path.slice(k + 1)];
}

/** Aperçu pendant le déplacement d'un point de passage. */
function previewWp(path: PPt[], r: PlumbRun, h: { idx: number; x: number; y: number }): PPt[] {
  const target = r.points[h.idx];
  if (!target) return path;
  return path.map((p) => (p.floorId === target.floorId && Math.abs(p.x - target.x) < 0.01 && Math.abs(p.y - target.y) < 0.01 ? { ...p, x: h.x, y: h.y } : p));
}
