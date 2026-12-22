"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { ArrowUpRight, FileText, MessageSquareText, Search, SlidersHorizontal, UserPlus, UserRound, type LucideIcon } from "lucide-react";

import { control } from "@/components/new/ficha";
import type { NavItem } from "@/components/layout/nav-config";
import { cn } from "@/libs/utils";
import { searchAll } from "@/services/search-service";
import { useCompanion } from "@/store/companion-store";

const STATUS: Record<string, string> = {
  BORRADOR: "Borrador",
  EN_FIRMA: "En firma",
  COMPLETADA: "Completado",
  RECHAZADA: "Rechazado",
  CANCELADA: "Cancelado",
  EXPIRADA: "Vencido",
  PENDIENTE: "Pendiente",
};

const plain = (s: string) => s.toLocaleLowerCase("es-MX").normalize("NFD").replace(/\p{Diacritic}/gu, "");

function Row({ value, icon: Icon, title, sub, onSelect }: { value: string; icon: LucideIcon; title: string; sub?: string | null; onSelect: () => void }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="group/row flex min-h-[60px] cursor-pointer items-center gap-3.5 rounded-[18px] px-2.5 py-2 outline-none transition-colors duration-200 aria-selected:bg-foreground/[0.05]"
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-foreground/[0.05] transition-colors duration-200 group-aria-selected/row:bg-primary">
        <Icon className="size-[18px]" strokeWidth={1.6} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-semibold">{title}</span>
        {sub ? <span className="block truncate text-sm text-muted-foreground">{sub}</span> : null}
      </span>
    </Command.Item>
  );
}

const heading = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:pt-5 [&_[cmdk-group-heading]]:text-sm [&_[cmdk-group-heading]]:font-semibold";

/** Documentos, personas y pantallas en un solo campo. Misma búsqueda y mismo alcance que `/buscar`. */
export function SearchTab({ places, onLeave, onAsk }: { places: NavItem[]; onLeave: () => void; /** Sin asistente no se ofrece preguntar. */ onAsk?: (question: string) => void }) {
  const router = useRouter();
  const { wantsFocus, focused } = useCompanion();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [settled, setSettled] = useState("");
  const text = query.trim();

  useEffect(() => {
    if (!wantsFocus) return;
    input.current?.focus({ preventScroll: true });
    focused();
  }, [wantsFocus, focused]);
  useEffect(() => {
    const t = setTimeout(() => setSettled(text), 180);
    return () => clearTimeout(t);
  }, [text]);

  const long = text.length >= 2;
  const found = useQuery({
    queryKey: ["companion-search", settled],
    queryFn: () => searchAll(settled, { limit: 8 }),
    enabled: settled.length >= 2,
    placeholderData: keepPreviousData,
  });
  const hits = long && settled.length >= 2 ? found.data : undefined;
  // Enter abre el primer resultado: al llegar una respuesta nueva, la selección vuelve arriba.
  const [selected, setSelected] = useState("");
  const [shown, setShown] = useState(hits);
  if (shown !== hits) {
    setShown(hits);
    const doc = hits?.documentos[0];
    const person = hits?.personas[0];
    setSelected(doc ? `doc-${doc.id}` : person ? `per-${person.tipo}-${person.id}` : "");
  }
  const near = text ? places.filter((p) => plain(`${p.label} ${p.hint}`).includes(plain(text))) : places;

  const go = (path: string) => {
    onLeave();
    router.push(path as Route);
  };

  return (
    <Command shouldFilter={false} value={selected} onValueChange={setSelected} label="Buscar" className="flex min-h-0 flex-1 flex-col">
      <div className="relative shrink-0">
        <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-muted-foreground" strokeWidth={1.6} />
        <Command.Input ref={input} value={query} onValueChange={setQuery} placeholder="Documento, persona o pantalla" className={cn(control, "pl-11 pr-4 placeholder:text-muted-foreground")} />
      </div>
      <Command.List className="-mx-2.5 min-h-0 flex-1 overflow-y-auto overscroll-contain px-0 pb-4">
        {long && found.isError ? (
          <p role="alert" className="px-2.5 pt-5 text-[15px] text-muted-foreground">
            No pudimos buscar en tus documentos. Revisa tu conexión e intenta de nuevo.
          </p>
        ) : null}
        {hits?.documentos.length ? (
          <Command.Group heading="Documentos" className={heading}>
            {hits.documentos.map((d) => (
              <Row
                key={d.id}
                value={`doc-${d.id}`}
                icon={FileText}
                title={d.nombre.replace(/\.pdf$/i, "")}
                sub={d.solicitud ? (STATUS[d.solicitud.estado] ?? d.solicitud.estado) : "Sin enviar"}
                onSelect={() => go(`/documents/${d.id}`)}
              />
            ))}
          </Command.Group>
        ) : null}
        {hits?.personas.length ? (
          <Command.Group heading="Personas" className={heading}>
            {hits.personas.map((p) => (
              <Row
                key={`${p.tipo}-${p.id}`}
                value={`per-${p.tipo}-${p.id}`}
                icon={p.tipo === "alta" ? UserPlus : UserRound}
                title={p.nombre}
                sub={p.detalle ?? p.correo}
                onSelect={() => go(p.tipo === "alta" ? `/onboarding/${p.id}` : `/buscar?q=${encodeURIComponent(`firmante:${p.id}`)}`)}
              />
            ))}
          </Command.Group>
        ) : null}
        {hits && !found.isFetching && !hits.documentos.length && !hits.personas.length ? <p className="px-2.5 pt-5 text-[15px] text-muted-foreground">Ningún documento ni persona coincide con «{text}».</p> : null}
        {long ? (
          <Command.Group heading="Seguir con esto" className={heading}>
            {onAsk ? <Row value="preguntar" icon={MessageSquareText} title="Preguntar al asistente" sub={`«${text}»`} onSelect={() => onAsk(text)} /> : null}
            <Row value="filtros" icon={SlidersHorizontal} title="Buscar con filtros" sub="Por fecha, estado o tipo de firma" onSelect={() => go(`/buscar?q=${encodeURIComponent(text)}`)} />
          </Command.Group>
        ) : null}
        {near.length ? (
          <Command.Group heading="Ir a" className={heading}>
            {near.map((p) => (
              <Row key={p.href} value={`ir-${p.href}`} icon={p.icon ?? ArrowUpRight} title={p.label} sub={p.hint} onSelect={() => go(p.href)} />
            ))}
          </Command.Group>
        ) : null}
      </Command.List>
    </Command>
  );
}
