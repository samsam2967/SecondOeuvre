import type { Project } from "../types";
import { sharedOverlaps, sharedWalls, wallInsulated } from "./adjacency";
import { ISOLANTS } from "../data/catalogs";
import { roomEdges, roomSurfaces } from "./surfaces";
import { roomLayerAreas } from "./wallLayers";

export interface PlacoAuditRoom {
  id: string;
  name: string;
  floor: string;
  walls: number;
  ceiling: number;
  outer: number;
  /** Isolant des murs extérieurs (m²), angles inclus. */
  iso: number;
  wallsOff: boolean;
  ceilingOff: boolean;
  passageM: number;
}
export interface PlacoAuditWall {
  key: string;
  a: string;
  b: string;
  lengthM: number;
  heightM: number;
  facesA: boolean;
  facesB: boolean;
  passage: boolean;
  insulated: boolean;
}
export interface PlacoAuditPartition {
  id: string;
  name: string;
  m2: number;
  coveredByRooms: boolean;
}

/** Ce qui est compté en plaques de plâtre : pièces (murs, plafond, face extérieure), cloisons entre pièces, cloisons saisies à la main. */
export function placoAudit(project: Project) {
  const rooms: PlacoAuditRoom[] = [];
  const walls: PlacoAuditWall[] = [];
  const parts: PlacoAuditPartition[] = [];
  let freeCloisonM2 = 0;
  let legacyParts = 0;
  for (const f of project.floors) {
    const sc = f.planScale || 40;
    for (const r of f.rooms) {
      const rs = roomSurfaces(r);
      const edges = roomEdges(r, sc);
      const isoList = project.settings.isolants?.length ? project.settings.isolants : ISOLANTS;
      const iso = isoList.find((i) => i.id === project.settings.isolation.isolantMurId) ?? isoList[0];
      const layers = roomLayerAreas(r, sc, (iso?.thickness ?? 100) / 1000, f.rooms);
      const outer = layers.outerM2;
      rooms.push({
        id: r.id,
        name: r.name,
        floor: f.name,
        // même formule que le chiffrage : parois avec placo, ouvertures déduites (cloison = 2 faces)
        walls: (() => {
          const gross = edges.filter((e) => !e.passage).reduce((a, e) => a + e.lengthM * e.heightM, 0);
          const open = r.openings.reduce((a, o) => a + o.width * o.height * (o.wall === "cloison" ? 2 : 1), 0);
          return Math.max(0, gross - open);
        })(),
        ceiling: r.placoCeiling ? rs.ceiling : 0,
        outer: r.placoWalls ? outer : 0,
        iso: layers.isoM2,
        wallsOff: !r.placoWalls,
        ceilingOff: !r.placoCeiling,
        passageM: edges.filter((e) => e.passage).reduce((a, e) => a + e.lengthM, 0),
      });
    }
    for (const w of sharedWalls(f)) {
      const A = f.rooms.find((r) => r.id === w.roomAId);
      const B = f.rooms.find((r) => r.id === w.roomBId);
      if (!A || !B) continue;
      const eA = roomEdges(A, sc)[w.edgeA];
      const eB = roomEdges(B, sc)[w.edgeB];
      walls.push({
        key: `${A.id}${w.edgeA}${B.id}${w.edgeB}`,
        a: A.name,
        b: B.name,
        lengthM: w.lengthM,
        heightM: eA && eB ? (eA.heightM + eB.heightM) / 2 : Math.min(A.height || 2.5, B.height || 2.5),
        facesA: A.placoWalls && !eA?.passage,
        facesB: B.placoWalls && !eB?.passage,
        passage: w.passage,
        insulated: wallInsulated(f, w),
      });
    }
    // murs « intérieurs » qui ne touchent aucune pièce dessinée : cloison complète, la 2e face de plaques est comptée ici
    for (const r of f.rooms) {
      if (!r.placoWalls || !r.points || r.points.length < 3) continue;
      const ov = sharedOverlaps(f, r);
      for (const e of roomEdges(r, sc)) {
        if (e.exterior || e.passage) continue;
        const free = Math.max(0, e.lengthM - (ov.get(e.index) ?? 0));
        if (free >= 0.1) freeCloisonM2 += free * (e.heightM || r.height || 2.5);
      }
    }
    legacyParts += (f.partitions ?? []).length;
  }
  const total = rooms.reduce((a, r) => a + r.walls + r.ceiling + r.outer, 0) + freeCloisonM2;
  return { rooms, walls, parts, total, freeCloisonM2, legacyParts };
}
