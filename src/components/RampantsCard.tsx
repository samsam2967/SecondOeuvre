import { useMemo } from "react";
import { useStore } from "../store";
import { ISOLANTS } from "../data/catalogs";
import { roomEdges } from "../utils/surfaces";
import { CARREZ_MIN_H, hasRampants, rampantRunTo, rampantThermal, roofModel, roomScaleOf, specOf, type RampantSpec } from "../utils/roof";
import type { Room } from "../types";
import { Num, Select, Toggle } from "./ui";
import { fmtD } from "../utils/format";

const field = "text-[10px] font-semibold uppercase tracking-wider text-stone-500";

/**
 * Rampants (combles aménagés) : pour chaque mur, une pente de toit qui descend dessus (pied-droit + inclinaison),
 * la composition (chevrons, isolant entre et sous les chevrons, frein-vapeur, ossature) et les résultats utiles
 * (surface des pentes, surface habitable ≥ 1,80 m, résistance thermique).
 */
export function RampantsCard({
  room,
  scale,
  onChange,
  onApplyToOthers,
}: {
  room: Room;
  scale: number;
  onChange: (p: Partial<Room>) => void;
  onApplyToOthers: (spec: Partial<RampantSpec>) => void;
}) {
  const { project } = useStore();
  const isolants = project.settings.isolants?.length ? project.settings.isolants : ISOLANTS;
  const roofIsolants = isolants.filter((i) => i.usages.includes("plafond"));
  const edges = roomEdges(room, scale);
  const on = hasRampants(room);
  const spec = specOf(room);
  const model = useMemo(() => roofModel(room, scale), [room, scale]);
  const th = useMemo(() => rampantThermal(spec, isolants), [spec, isolants]);
  const rampants = room.rampants ?? {};

  const setRampant = (edge: number, v: { kneeCm: number; angleDeg: number } | null) => {
    const next = { ...rampants };
    if (v) next[String(edge)] = v;
    else delete next[String(edge)];
    onChange({ rampants: next });
  };
  const setSpec = (p: Partial<RampantSpec>) => onChange({ rampantSpec: { ...(room.rampantSpec ?? {}), ...p } });
  void roomScaleOf;

  const iso = (id: string) => isolants.find((i) => i.id === id);
  const between = iso(spec.isoBetweenId);
  const needR = 6;

  return (
    <div id={`tool-rampants-${room.id}`} className="mt-3 rounded-xl border border-rule bg-paper p-3">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-stone-500">Rampants · combles aménagés</div>
      <p className="mb-2 text-[11px] leading-snug text-stone-500">
        Coche les murs sur lesquels la pente du toit descend. La <b>hauteur de la pièce</b> (plus haut) devient la hauteur sous plafond plat / sous faîtage ; chaque mur à rampant a son <b>pied-droit</b>.
        Les murs, plafonds, volumes, placo et isolants se recalculent en tenant compte de la pente (pignons en trapèze, surface réelle des pentes).
      </p>

      <div className="space-y-1.5">
        {edges.map((e) => {
          const r = rampants[String(e.index)];
          return (
            <div key={e.index} className={`rounded-lg border p-2 ${r ? "border-amber-400 bg-amber-50" : "border-rule bg-white/70"}`}>
              <label className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={!!r} onChange={(ev) => setRampant(e.index, ev.target.checked ? { kneeCm: 100, angleDeg: 35 } : null)} />
                  Mur {e.index + 1} · {fmtD(e.lengthM, 2)} m — pente qui descend ici
                </span>
                {!r && <span className="text-stone-400">hauteur {fmtD(room.height, 2)} m</span>}
              </label>
              {r && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <div>
                    <div className={field}>Pied-droit (cm)</div>
                    <Num value={r.kneeCm} step={5} min={0} max={Math.round(room.height * 100)} onChange={(v) => setRampant(e.index, { ...r, kneeCm: Math.max(0, v) })} />
                  </div>
                  <div>
                    <div className={field}>Inclinaison (°)</div>
                    <Num value={r.angleDeg} step={1} min={5} max={80} suffix={`${Math.round(Math.tan((r.angleDeg * Math.PI) / 180) * 100)} %`} onChange={(v) => setRampant(e.index, { ...r, angleDeg: Math.min(80, Math.max(5, v)) })} />
                  </div>
                  <div className="col-span-2 flex flex-wrap items-center gap-1 text-[11px]">
                    {[25, 30, 35, 40, 45].map((a) => (
                      <button key={a} type="button" onClick={() => setRampant(e.index, { ...r, angleDeg: a })} className={`rounded border px-1.5 py-0.5 ${Math.round(r.angleDeg) === a ? "border-amber-500 bg-amber-200" : "border-rule bg-white hover:bg-paper-2"}`}>
                        {a}°
                      </button>
                    ))}
                    <span className="text-stone-500">
                      1,80 m atteint à {fmtD(rampantRunTo(r.kneeCm, r.angleDeg, CARREZ_MIN_H), 2)} m du mur · plafond ({fmtD(room.height, 2)} m) à {fmtD(rampantRunTo(r.kneeCm, r.angleDeg, room.height), 2)} m
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {on && model && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg bg-white/80 p-2 text-xs">
            <div>Surface au sol</div><div className="text-right font-semibold">{fmtD(model.floorM2, 2)} m²</div>
            <div>Surface habitable (≥ 1,80 m)</div><div className="text-right font-semibold text-emerald-700">{fmtD(model.habitableM2, 2)} m²</div>
            <div>Sous 1,80 m (non comptée Carrez)</div><div className="text-right font-semibold text-amber-700">{fmtD(model.lowM2, 2)} m²</div>
            <div>Surface des pentes (réelle)</div><div className="text-right font-semibold">{fmtD(model.rampantM2, 2)} m²</div>
            <div>Plafond plat restant</div><div className="text-right font-semibold">{fmtD(model.flatM2, 2)} m²</div>
            <div>Volume</div><div className="text-right font-semibold">{fmtD(model.volume, 2)} m³</div>
            <div>Chevrons (total)</div><div className="text-right font-semibold">{model.regions.reduce((a, g) => a + g.rafterCount, 0)} × {fmtD(Math.max(...model.regions.map((g) => g.slopeLenM)), 2)} m</div>
          </div>
          <p className="mt-1 text-[10px] text-stone-400">« Habitable » = surface où la hauteur sous plafond atteint 1,80 m (règle de la loi Carrez). Les surfaces sous 1,80 m restent à isoler et à plaquer.</p>

          <div className="mt-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-stone-500">Composition des rampants (du toit vers la pièce)</div>
          <div className="mt-1 grid grid-cols-3 gap-2">
            <div><div className={field}>Chevron : hauteur (mm)</div><Num value={spec.rafterHeightMm} step={10} min={60} onChange={(v) => setSpec({ rafterHeightMm: v })} /></div>
            <div><div className={field}>Largeur (mm)</div><Num value={spec.rafterWidthMm} step={5} min={30} onChange={(v) => setSpec({ rafterWidthMm: v })} /></div>
            <div><div className={field}>Entraxe (cm)</div><Num value={spec.rafterSpacingCm} step={5} min={30} onChange={(v) => setSpec({ rafterSpacingCm: v })} /></div>
          </div>
          <div className="mt-2">
            <div className={field}>Isolant entre chevrons (une partie est dans les chevrons)</div>
            <Select value={spec.isoBetweenId} onChange={(e) => setSpec({ isoBetweenId: e.target.value })}>
              {roofIsolants.map((i) => <option key={i.id} value={i.id}>{i.name} — {i.thickness} mm</option>)}
              {!roofIsolants.some((i) => i.id === spec.isoBetweenId) && iso(spec.isoBetweenId) && <option value={spec.isoBetweenId}>{iso(spec.isoBetweenId)!.name} — {iso(spec.isoBetweenId)!.thickness} mm</option>}
            </Select>
            {between && between.thickness > spec.rafterHeightMm && (
              <p className="mt-1 text-[10px] text-amber-700">Cet isolant ({between.thickness} mm) est plus épais que les chevrons ({spec.rafterHeightMm} mm) : il dépasse de {between.thickness - spec.rafterHeightMm} mm, la part en trop doit passer dans la couche sous chevrons. Le calcul de R ne compte que {th.betweenMm} mm entre chevrons.</p>
            )}
            {between && between.thickness < spec.rafterHeightMm && (
              <p className="mt-1 text-[10px] text-stone-500">Il reste {spec.rafterHeightMm - between.thickness} mm de lame d'air sous le toit (ventilation).</p>
            )}
          </div>
          <div className="mt-2">
            <div className={field}>Isolant sous chevrons (croisé)</div>
            <Select value={spec.isoUnderId} onChange={(e) => setSpec({ isoUnderId: e.target.value })}>
              <option value="">Aucun</option>
              {roofIsolants.map((i) => <option key={i.id} value={i.id}>{i.name} — {i.thickness} mm</option>)}
            </Select>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Toggle value={spec.vaporBarrier} onChange={(v) => setSpec({ vaporBarrier: v })} label="Frein-vapeur" />
            <Toggle value={spec.doublePlaco} onChange={(v) => setSpec({ doublePlaco: v })} label="Placo en 2 couches" />
            <div className="col-span-2"><Toggle value={spec.flatInsulated} onChange={(v) => setSpec({ flatInsulated: v })} label="Isoler aussi le plafond plat" /></div>
          </div>
          {spec.flatInsulated && (
            <div className="mt-2">
              <div className={field}>Isolant du plafond plat</div>
              <Select value={spec.isoFlatId} onChange={(e) => setSpec({ isoFlatId: e.target.value })}>
                {roofIsolants.map((i) => <option key={i.id} value={i.id}>{i.name} — {i.thickness} mm</option>)}
              </Select>
            </div>
          )}
          <div className="mt-2 grid grid-cols-2 gap-2">
            <div><div className={field}>Entraxe fourrures F530 (cm)</div><Num value={spec.furringSpacingCm} step={5} min={30} onChange={(v) => setSpec({ furringSpacingCm: v })} /></div>
          </div>

          <div className={`mt-3 rounded-lg p-2 text-xs ${th.rTotal >= needR ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
            <b>Résistance thermique du rampant : R ≈ {th.rTotal.toFixed(2)} m².K/W</b>
            <div className="text-[11px]">
              entre chevrons {th.rBetween.toFixed(2)} (bois = {Math.round(th.woodFraction * 100)} % de la surface, λ 0,13) + sous chevrons {th.rUnder.toFixed(2)} + résistances superficielles et placo 0,25
            </div>
            {th.rTotal < needR && <div className="text-[11px]">En dessous de R = {needR} (valeur courante visée en combles / RE2020) : ajoute une couche sous chevrons ou un isolant plus épais.</div>}
          </div>
          <button type="button" className="mt-2 w-full rounded-lg border border-rule bg-white px-2 py-1 text-xs hover:bg-paper-2" onClick={() => onApplyToOthers({ ...spec })}>
            Appliquer cette composition aux autres pièces à rampants
          </button>
        </>
      )}
    </div>
  );
}
