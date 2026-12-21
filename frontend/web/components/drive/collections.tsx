"use client";

import { motion } from "motion/react";
import { Folder, FolderPlus } from "lucide-react";

import type { DriveEntry } from "@/libs/drive";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import type { DriveFolder } from "@/services/drive-service";

export type CollectionId = "todo" | "por-enviar" | "en-firma" | "cerrados";

/** Colecciones automáticas: salen del estado de cada expediente o documento, sin que nadie las arme. */
export const COLLECTIONS: { id: CollectionId; label: string; status?: string }[] = [
  { id: "todo", label: "Todo" },
  { id: "en-firma", label: "En firma", status: "EN_PROCESO" },
  { id: "por-enviar", label: "Por enviar", status: "ABIERTO" },
  { id: "cerrados", label: "Cerrados", status: "CERRADO" },
];

export function inCollection(entry: DriveEntry, id: CollectionId): boolean {
  if (id === "todo") return true;
  if (entry.kind === "folder") return false;
  return COLLECTIONS.find((c) => c.id === id)?.status === entry.item.status;
}

/**
 * Riel de Mis documentos: las colecciones automáticas con su conteo y, debajo, las carpetas de este nivel. En celular
 * se vuelve una fila de píldoras que se desliza de lado; las carpetas siguen en la cuadrícula.
 */
export function Collections({
  entries,
  folders,
  value,
  onChange,
  onFolder,
  onNewFolder,
}: {
  entries: DriveEntry[];
  folders: DriveFolder[];
  value: CollectionId;
  onChange: (id: CollectionId) => void;
  onFolder: (id: string) => void;
  onNewFolder: () => void;
}) {
  const count = (id: CollectionId) => entries.filter((e) => e.kind !== "folder" && inCollection(e, id)).length;
  const total = entries.filter((e) => e.kind !== "folder").length;

  return (
    <aside aria-label="Colecciones" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
      <h2 className="sr-only">Colecciones</h2>
      <div role="group" aria-label="Colecciones" className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
        {COLLECTIONS.map((c) => {
          const active = value === c.id;
          const n = c.id === "todo" ? total : count(c.id);
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(c.id)}
              className="relative flex h-10 shrink-0 items-center justify-between gap-4 rounded-full px-4 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring lg:rounded-xl"
            >
              {active ? (
                <motion.span
                  layoutId="drive-collection"
                  transition={{ duration: 0.4, ease: EASE_OUT }}
                  className="absolute inset-0 rounded-full bg-foreground lg:rounded-xl"
                />
              ) : null}
              <span className={cn("relative whitespace-nowrap", active ? "font-medium text-background" : "text-foreground/80 hover:text-foreground")}>{c.label}</span>
              <span className={cn("relative tabular-nums text-[13px]", active ? "text-background/70" : "text-muted-foreground")}>{n}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-8 hidden lg:block">
        <h3 className="px-4 text-[13px] text-muted-foreground">Carpetas aquí</h3>
        <ul className="mt-2 space-y-0.5">
          {folders.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                onClick={() => onFolder(f.id)}
                className="group flex h-10 w-full items-center gap-3 rounded-xl px-4 text-left text-sm text-foreground/80 outline-none transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Folder className="size-4 shrink-0 text-muted-foreground transition-transform duration-300 group-hover:-rotate-6" aria-hidden />
                <span className="truncate">{f.name}</span>
                <span className="ml-auto text-[13px] tabular-nums text-muted-foreground">{f.itemCount}</span>
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              onClick={onNewFolder}
              className="flex h-10 w-full items-center gap-3 rounded-xl px-4 text-left text-sm text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FolderPlus className="size-4 shrink-0" aria-hidden /> Nueva carpeta
            </button>
          </li>
        </ul>
      </div>
    </aside>
  );
}
