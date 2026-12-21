import type { FlowDefinition, FormatSummary } from "@/services/formats-service";
import type { Who } from "@/libs/flow";

export interface FlowCardRow {
  key: string;
  latest: FlowDefinition;
  published?: FlowDefinition;
  /** Hay una versión más nueva que la publicada. */
  pending: boolean;
  formats: number;
}

export interface FlowFace {
  initials: string;
  label: string;
  tone: "person" | "initiator" | "ask" | "table";
}

function initialsOf(text: string): string {
  const parts = text.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  const out = (parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : (parts[0]?.[1] ?? ""));
  return out.toLocaleUpperCase("es-MX") || "?";
}

/** Cara que representa a quien atiende un paso: la persona fija, quien solicita, quien se elige o la tabla que decide. */
export function faceFor(who: Who): FlowFace {
  if (who.type === "fixed") {
    const label = who.name || who.email || "Persona fija";
    return { initials: initialsOf(label), label, tone: "person" };
  }
  if (who.type === "initiator") return { initials: "QS", label: "Quien solicita", tone: "initiator" };
  if (who.type === "lookup") return { initials: "TC", label: "Lo decide una tabla de consulta", tone: "table" };
  return { initials: "?", label: who.prompt || "Se elige al usar el formato", tone: "ask" };
}

/** Agrupa las versiones por flujo (prefiere las de la empresa) y cuenta los formatos que usan cada uno. */
export function buildFlowCards(defs: FlowDefinition[], formats: FormatSummary[], tenantId?: string | null): FlowCardRow[] {
  const groups = new Map<string, FlowDefinition[]>();
  for (const d of defs) if (d.flow) groups.set(d.key, [...(groups.get(d.key) ?? []), d]);
  const uses = new Map<string, number>();
  for (const f of Array.isArray(formats) ? formats : []) if (f.flowKey) uses.set(f.flowKey, (uses.get(f.flowKey) ?? 0) + 1);
  return [...groups.entries()]
    .map(([key, all]) => {
      const own = all.filter((d) => d.tenantId === tenantId);
      const versions = [...(own.length ? own : all)].sort((a, b) => b.version - a.version);
      const latest = versions[0]!;
      const published = versions.find((d) => d.published);
      return { key, latest, published, pending: !!published && latest.version > published.version, formats: uses.get(key) ?? 0 };
    })
    .sort((a, b) => a.latest.name.localeCompare(b.latest.name, "es-MX"));
}

/** El flujo publicado que más formatos usan; es el que se destaca. */
export function mostUsedKey(rows: FlowCardRow[]): string | null {
  let best: FlowCardRow | null = null;
  for (const r of rows) if (r.published && r.formats > 0 && (!best || r.formats > best.formats)) best = r;
  return best?.key ?? null;
}

export function formatsLabel(n: number): string {
  if (n === 0) return "Aún no lo usa ningún formato";
  return n === 1 ? "Lo usa 1 formato" : `Lo usan ${n} formatos`;
}
