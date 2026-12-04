import type { Floor } from "../types";

/** Position et taille du fond de plan (en pixels du plan) : image d'origine × échelle du fond, décalée de X/Y. */
export function bgRect(f: Floor) {
  const s = f.planImageScale && f.planImageScale > 0 ? f.planImageScale : 1;
  return { x: f.planImageX ?? 0, y: f.planImageY ?? 0, w: (f.planWidth || 1000) * s, h: (f.planHeight || 700) * s };
}

/** Lit les dimensions d'une image (data URL) pour la poser comme fond sans toucher aux pièces. */
export function imageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 1000, height: img.naturalHeight || 700 });
    img.onerror = () => reject(new Error("image illisible"));
    img.src = src;
  });
}
