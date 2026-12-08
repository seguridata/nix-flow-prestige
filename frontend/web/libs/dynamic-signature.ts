import type { PointGroup } from "signature_pad";

/**
 * Firma manuscrita dinámica (`prestige-dynsig/v1`, ver MasterPlan/FIRMA-DINAMICA.md): por cada trazo, los puntos
 * `[x, y, t, p]` — x/y en px CSS del lienzo, t en ms desde el primer punto de la firma y p (presión) en 0..1.
 * El BFF lo cifra para la llave de custodia de SeguriData y lo incrusta en el PDF; aquí solo se arma.
 */
export const DYNSIG_FORMAT = "prestige-dynsig/v1";

export type PointerKind = "mouse" | "pen" | "touch" | "unknown";

export interface DynamicSignature {
  format: typeof DYNSIG_FORMAT;
  canvas: { width: number; height: number; devicePixelRatio: number };
  pointerType: PointerKind;
  strokes: { points: [number, number, number, number][] }[];
  capturedAt: string;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function buildDynamicSignature(
  groups: PointGroup[],
  canvas: { width: number; height: number; devicePixelRatio: number },
  pointerType: PointerKind,
  now: Date = new Date(),
): DynamicSignature | null {
  const strokes = groups.filter((g) => g.points.length > 0);
  if (!strokes.length) return null;
  const t0 = Math.min(...strokes.map((g) => g.points[0]!.time));
  return {
    format: DYNSIG_FORMAT,
    canvas: { width: round(canvas.width), height: round(canvas.height), devicePixelRatio: round(canvas.devicePixelRatio) },
    pointerType,
    strokes: strokes.slice(0, 60).map((g) => ({
      points: g.points.map((p) => [
        round(p.x),
        round(p.y),
        Math.max(0, Math.round(p.time - t0)),
        round(Math.min(Math.max(Number.isFinite(p.pressure) ? p.pressure : 0, 0), 1), 3),
      ]),
    })),
    capturedAt: now.toISOString(),
  };
}
