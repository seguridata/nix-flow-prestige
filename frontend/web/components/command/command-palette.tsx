"use client";

import { useEffect, useState } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import { FilePlus2, Files, FileText, GitBranch, Inbox, LayoutDashboard, Search, Send, ShieldCheck, UserPlus, Users } from "lucide-react";
import { searchAll, type SearchResult } from "@/services/search-service";

type SearchHit = Pick<SearchResult, "documentos" | "personas">;

export function useCommandPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { open, setOpen };
}

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  // Resultado asociado a la consulta que lo originó: si la consulta actual es
  // corta o distinta, no se muestra (derivado en render, sin setState en el efecto).
  const [result, setResult] = useState<{ q: string; data: SearchHit } | null>(null);
  const trimmed = query.trim();
  const hits = trimmed.length >= 2 && result?.q === trimmed ? result.data : null;

  useEffect(() => {
    if (!open) return;
    if (trimmed.length < 2) return;
    const handle = window.setTimeout(() => {
      // Misma búsqueda y mismo alcance que /buscar (tenant, rol y participación).
      searchAll(trimmed, { limit: 8 })
        .then((data) => setResult({ q: trimmed, data }))
        .catch(() => setResult(null));
    }, 180);
    return () => window.clearTimeout(handle);
  }, [trimmed, open]);

  if (!open) return null;

  function go(path: string) {
    onOpenChange(false);
    setQuery("");
    router.push(path as Route);
  }

  return (
    <div className="fixed inset-0 z-50 bg-brand-carbon/40 backdrop-blur-[2px]" onClick={() => onOpenChange(false)}>
      <Command
        className="glass mx-auto mt-[18vh] w-[min(560px,92vw)] overflow-hidden rounded-lg border border-border shadow-elevated"
        onClick={(e) => e.stopPropagation()}
        shouldFilter={false}
      >
        <Command.Input
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder="Buscar documento, persona o criterio (firmado:2026)…"
          className="h-12 w-full border-b border-border bg-transparent px-4 text-sm outline-none"
        />
        <Command.List className="max-h-80 overflow-y-auto p-2">
          {trimmed.length >= 2 ? (
            <Command.Item
              value="busqueda-avanzada"
              className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted"
              onSelect={() => go(`/buscar?q=${encodeURIComponent(trimmed)}`)}
            >
              <Search className="size-4" /> Buscar «{trimmed}» con filtros
            </Command.Item>
          ) : null}
          {hits?.documentos.map((doc) => (
            <Command.Item
              key={doc.id}
              className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted"
              onSelect={() => go(`/documents/${doc.id}`)}
            >
              <FileText className="size-4" /> {doc.nombre}
              {doc.solicitud ? <span className="ml-auto text-xs text-muted-foreground">{doc.solicitud.estado.toLowerCase().replace("_", " ")}</span> : null}
            </Command.Item>
          ))}
          {hits?.personas.map((row) => (
            <Command.Item
              key={`${row.tipo}-${row.id}`}
              className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted"
              onSelect={() => go(row.tipo === "alta" ? `/onboarding/${row.id}` : `/buscar?q=${encodeURIComponent(`firmante:${row.id}`)}`)}
            >
              {row.tipo === "alta" ? <UserPlus className="size-4" /> : <Users className="size-4" />} {row.nombre}
            </Command.Item>
          ))}
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/overview")}>
            <LayoutDashboard className="size-4" /> Overview
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/inbox")}>
            <Inbox className="size-4" /> Bandeja
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/new")}>
            <FilePlus2 className="size-4" /> Nuevo envío
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/plantillas")}>
            <Files className="size-4" /> Plantillas
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/onboarding")}>
            <UserPlus className="size-4" /> Onboarding
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/inbox?ver=enviados")}>
            <Send className="size-4" /> Enviados por mí
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => go("/process")}>
            <GitBranch className="size-4" /> Proceso BPMN
          </Command.Item>
          <Command.Item className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm aria-selected:bg-muted" onSelect={() => window.open("http://localhost:8088", "_blank")}>
            <ShieldCheck className="size-4" /> Temporal UI
          </Command.Item>
        </Command.List>
      </Command>
    </div>
  );
}
