"use client";

import { useDraggable, useDroppable } from "@dnd-kit/core";
import { ArrowUpFromLine, Check, CircleCheck, CircleDot, Clock, Copy, Download, ExternalLink, FolderInput, MoreHorizontal, Pencil, Send, Trash2 } from "lucide-react";

import { CaseIcon, DocumentIcon, FolderIcon } from "@/components/drive/drive-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DriveEntry } from "@/libs/drive";
import { cn } from "@/libs/utils";

export const dragId = (e: Pick<DriveEntry, "kind" | "id">) => `${e.kind}:${e.id}`;
export const dropId = (folderId: string | null) => `folder:${folderId ?? "root"}`;

const KIND_LABEL = { folder: "Carpeta", case: "Expediente", document: "Documento" } as const;

/** Columnas de la lista: nombre, tipo, estado, fecha y acciones. En móvil solo nombre y acciones. */
export const DRIVE_COLUMNS = "grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_7.5rem_8.5rem_7rem_auto]";

const STATUS: Record<string, { label: string; icon: typeof CircleDot }> = {
  ABIERTO: { label: "Abierto", icon: CircleDot },
  EN_PROCESO: { label: "En proceso", icon: Clock },
  CERRADO: { label: "Cerrado", icon: CircleCheck },
};

const date = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric" });

export interface TileActions {
  onOpen: (e: DriveEntry) => void;
  onRename: (e: DriveEntry) => void;
  onDelete: (e: DriveEntry) => void;
  onMoveUp: (e: DriveEntry) => void;
  onSend: (e: DriveEntry) => void;
  onCopy: (e: DriveEntry) => void;
  onDownload: (e: DriveEntry) => void;
  onMoveTo: (e: DriveEntry) => void;
}

/** Encabezado de la lista (solo escritorio). Sin mayúsculas decorativas. */
export function DriveListHeader() {
  return (
    <div aria-hidden className={cn("hidden gap-x-4 border-b border-border px-3 pb-2 text-sm text-muted-foreground md:grid", DRIVE_COLUMNS)}>
      <span className="pl-14">Nombre</span>
      <span>Tipo</span>
      <span>Estado</span>
      <span>Creado</span>
      <span className="w-24" />
    </div>
  );
}

function StatusCell({ entry }: { entry: DriveEntry }) {
  if (entry.kind === "folder") return <span className="text-muted-foreground">—</span>;
  const st = STATUS[entry.item.status];
  if (!st) return <span className="text-muted-foreground">{entry.item.status}</span>;
  const Icon = st.icon;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {st.label}
    </span>
  );
}

export type SelectMods = { toggle?: boolean; range?: boolean };

/**
 * Elemento del explorador, como fila (lista) o tarjeta (cuadrícula). Se arrastra (carpetas, expedientes y
 * documentos) y las carpetas reciben lo que se suelta encima; si el elemento está seleccionado, se arrastra
 * toda la selección. Clic elige, Ctrl/Cmd + clic o la casilla suman, Mayús + clic elige un rango, Espacio
 * marca o desmarca y Enter abre. Todo lo que hace el arrastre también está en el menú «Más».
 */
export function DriveTile({
  entry,
  view,
  selected,
  selecting,
  canMoveUp,
  onSelect,
  actions,
}: {
  entry: DriveEntry;
  view: "grid" | "list";
  selected: boolean;
  /** Hay algo seleccionado: las casillas quedan visibles en todos los elementos. */
  selecting: boolean;
  canMoveUp: boolean;
  onSelect: (mods: SelectMods) => void;
  actions: TileActions;
}) {
  const { setNodeRef: setDragRef, attributes, listeners, isDragging } = useDraggable({ id: dragId(entry) });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: dropId(entry.id), disabled: entry.kind !== "folder" });
  const created = entry.kind === "folder" ? null : new Date(entry.item.createdAt);
  const createdLabel = created && !Number.isNaN(created.getTime()) ? date.format(created) : "—";

  const shared = {
    ref: (node: HTMLDivElement | null) => {
      setDragRef(node);
      if (entry.kind === "folder") setDropRef(node);
    },
    ...attributes,
    ...listeners,
    role: "option",
    "aria-selected": selected,
    "aria-label": `${KIND_LABEL[entry.kind]}: ${entry.name}. ${entry.detail}`,
    tabIndex: 0,
    onClick: (e: React.MouseEvent) => onSelect({ toggle: e.ctrlKey || e.metaKey, range: e.shiftKey }),
    onDoubleClick: () => actions.onOpen(entry),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter") actions.onOpen(entry);
      if (e.key === " ") {
        e.preventDefault();
        onSelect({ toggle: true });
      }
      if (e.key === "F2" && entry.kind !== "document") actions.onRename(entry);
      if (e.key === "Delete") actions.onDelete(entry);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && entry.kind !== "folder") actions.onCopy(entry);
    },
  };

  const box = <SelectBox checked={selected} visible={selecting || selected} name={entry.name} onToggle={() => onSelect({ toggle: true })} />;
  const icon =
    entry.kind === "folder" ? (
      <FolderIcon className={view === "grid" ? "size-14" : "size-10"} />
    ) : entry.kind === "case" ? (
      <CaseIcon className={view === "grid" ? "size-14" : "size-10"} />
    ) : (
      <DocumentIcon className={view === "grid" ? "size-14" : "size-10"} />
    );

  if (view === "grid") {
    const st = entry.kind === "folder" ? null : STATUS[entry.item.status];
    return (
      <div
        {...shared}
        className={cn(
          "group/tile relative flex cursor-default select-none flex-col text-sm outline-none",
          "focus-visible:[&>[data-sheet]]:shadow-[0_0_0_2px_var(--background),0_0_0_4px_rgb(132_189_0/0.7)]",
          isDragging && "opacity-40",
        )}
      >
        {entry.kind === "folder" ? (
          <div data-sheet className={cn("relative aspect-[4/5] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none group-hover/tile:-translate-y-1", isOver && "-translate-y-1")}>
            <span aria-hidden className="absolute left-0 top-0 h-[14%] w-[46%] rounded-t-[14px] bg-[#2a2a2a]" />
            <span aria-hidden className="absolute left-[40%] top-0 h-[14%] w-[16%] bg-[#2a2a2a] [clip-path:polygon(0_0,30%_0,100%_100%,0_100%)]" />
            <span aria-hidden className="absolute inset-x-[16%] top-[9%] h-[32%] -rotate-3 rounded-md bg-white transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/tile:-translate-y-2 group-hover/tile:-rotate-6" />
            <span aria-hidden className="absolute inset-x-[10%] left-[22%] top-[11%] h-[32%] rotate-[4deg] rounded-md bg-[#eef0ea] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/tile:-translate-y-1 group-hover/tile:rotate-[7deg]" />
            <span
              className={cn(
                "absolute inset-x-0 bottom-0 top-[22%] flex flex-col justify-end rounded-[6px_18px_18px_18px] bg-[#191919] p-4 text-white transition-shadow duration-500",
                "group-hover/tile:shadow-[0_22px_40px_-24px_rgb(25_25_25/0.7)]",
                selected && "shadow-[0_0_0_2px_rgb(132_189_0)]",
                isOver && "shadow-[0_0_0_2px_var(--primary)]",
              )}
            >
              <span className="text-[2rem] font-medium leading-none tabular-nums">{entry.folder.itemCount}</span>
              <span className="mt-1 text-xs text-white/60">{entry.folder.itemCount === 1 ? "elemento" : "elementos"}</span>
            </span>
            <span className="absolute left-2.5 top-[calc(22%+0.625rem)] [&_*]:border-white/50">{box}</span>
            <span className="absolute right-1.5 top-[calc(22%+0.375rem)] text-white [&_button]:text-white/80 [&_button:hover]:bg-white/10 [&_button:hover]:text-white">
              <TileMenu entry={entry} canMoveUp={canMoveUp} actions={actions} compact />
            </span>
          </div>
        ) : (
        <div
          data-sheet
          className={cn(
            "relative aspect-[4/5] overflow-hidden rounded-[1.1rem] transition-[box-shadow,transform] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
            "bg-[#f3f4f1] shadow-[inset_0_0_0_1px_rgb(25_25_25/0.05)]",
            "group-hover/tile:-translate-y-1 group-hover/tile:shadow-[0_22px_40px_-26px_rgb(25_25_25/0.55)]",
            selected && "shadow-[0_0_0_2px_rgb(132_189_0)] group-hover/tile:shadow-[0_0_0_2px_rgb(132_189_0),0_22px_40px_-26px_rgb(25_25_25/0.55)]",
            isOver && "shadow-[0_0_0_2px_var(--primary)] -translate-y-1",
          )}
        >
          {(
            <span aria-hidden className="absolute inset-x-[14%] bottom-0 top-[12%] rounded-t-[6px] bg-white px-[9%] pt-[10%] shadow-[0_10px_24px_-14px_rgb(25_25_25/0.35)] transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/tile:-translate-y-1.5">
              <span className="block h-[5px] w-1/2 rounded-full bg-[#191919]/80" />
              {[88, 72, 80, 64, 76, 52].map((w, r) => (
                <span key={r} className="mt-[9%] block h-[4px] rounded-full bg-[#e4e7e1]" style={{ width: `${w}%` }} />
              ))}
              {entry.kind === "case" && entry.item.documentCount > 1 ? (
                <span className="absolute -right-2 top-2 -z-10 h-full w-full rotate-3 rounded-t-[6px] bg-white/70" />
              ) : null}
            </span>
          )}
          <span className="absolute left-2.5 top-2.5">{box}</span>
          <span className="absolute right-1.5 top-1.5">
            <TileMenu entry={entry} canMoveUp={canMoveUp} actions={actions} compact />
          </span>
          {entry.item.status === "CERRADO" ? (
            <span className="absolute bottom-2.5 right-2.5 inline-flex h-6 items-center gap-1 rounded-full bg-[#eaf5d0] px-2 text-[11px] font-medium text-brand-green-ink">
              <Check className="size-3" aria-hidden /> Cerrado
            </span>
          ) : null}
        </div>
        )}
        <span className="mt-3 line-clamp-2 px-0.5 text-[15px] font-medium leading-snug tracking-[-0.005em] break-words">{entry.name}</span>
        <span className="mt-0.5 flex items-center gap-2 truncate px-0.5 text-[13px] text-muted-foreground">
          <span className="truncate">{entry.kind === "folder" ? "Carpeta" : (st?.label ?? KIND_LABEL[entry.kind])}</span>
          {entry.kind === "folder" ? null : <span className="ml-auto shrink-0 tabular-nums">{createdLabel}</span>}
        </span>
      </div>
    );
  }

  return (
    <div
      {...shared}
      className={cn(
        "group/tile grid min-h-16 cursor-default select-none items-center gap-x-4 border-b border-border px-3 py-2 text-sm outline-none transition-colors last:border-b-0 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        DRIVE_COLUMNS,
        selected && "bg-primary/[0.07] hover:bg-primary/[0.09]",
        isOver && "bg-accent ring-2 ring-inset ring-foreground",
        isDragging && "opacity-40",
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        {box}
        <span className="shrink-0">{icon}</span>
        <span className="min-w-0">
          <span className="block truncate text-base font-medium">{entry.name}</span>
          <span className="block truncate text-muted-foreground">
            <span className="md:hidden">{KIND_LABEL[entry.kind]}{entry.detail ? " · " : ""}</span>
            {entry.detail}
          </span>
        </span>
      </span>
      <span className="hidden md:block">{KIND_LABEL[entry.kind]}</span>
      <span className="hidden md:block">
        <StatusCell entry={entry} />
      </span>
      <span className="hidden tabular-nums text-muted-foreground md:block">{createdLabel}</span>
      <TileMenu entry={entry} canMoveUp={canMoveUp} actions={actions} />
    </div>
  );
}

/**
 * Casilla de selección. Discreta: aparece al pasar el cursor o con el foco, y se queda visible mientras haya
 * algo seleccionado. En pantallas táctiles (sin cursor) siempre está a la vista.
 */
export function SelectBox({
  checked,
  visible,
  name,
  onToggle,
}: {
  checked: boolean;
  visible: boolean;
  name: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={`Seleccionar ${name}`}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={cn(
        "relative flex size-11 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
        "opacity-0 transition-opacity duration-200 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
        visible && "opacity-100",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-[18px] items-center justify-center rounded-[5px] border transition-[background-color,border-color] duration-200",
          checked ? "border-foreground bg-foreground text-background" : "border-foreground/35 bg-background",
        )}
      >
        {checked ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
    </button>
  );
}

function TileMenu({
  entry,
  canMoveUp,
  actions,
  compact = false,
}: {
  entry: DriveEntry;
  canMoveUp: boolean;
  actions: TileActions;
  /** En la tarjeta: solo el icono, sin borde. */
  compact?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        aria-label={`Más acciones de ${entry.name}`}
        className={cn(
          "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted",
          compact ? "-mr-2 -mt-2 text-muted-foreground hover:bg-muted hover:text-foreground" : "border border-border bg-background px-3 hover:bg-muted",
        )}
      >
        <MoreHorizontal className="size-4" aria-hidden />
        {compact ? null : <span className="hidden sm:inline">Más</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuItem className="min-h-11" onSelect={() => actions.onOpen(entry)}>
          <ExternalLink /> Abrir
        </DropdownMenuItem>
        {entry.kind === "document" ? (
          <DropdownMenuItem className="min-h-11" onSelect={() => actions.onSend(entry)}>
            <Send /> Enviar a firma
          </DropdownMenuItem>
        ) : null}
        {entry.kind !== "document" ? (
          <DropdownMenuItem className="min-h-11" onSelect={() => actions.onRename(entry)}>
            <Pencil /> Cambiar nombre
          </DropdownMenuItem>
        ) : null}
        {entry.kind !== "folder" ? (
          <DropdownMenuItem className="min-h-11" onSelect={() => actions.onCopy(entry)}>
            <Copy /> Copiar
          </DropdownMenuItem>
        ) : null}
        {entry.kind !== "folder" && entry.item.firstDocument ? (
          <DropdownMenuItem className="min-h-11" onSelect={() => actions.onDownload(entry)}>
            <Download /> Descargar
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className="min-h-11" onSelect={() => actions.onMoveTo(entry)}>
          <FolderInput /> Mover a…
        </DropdownMenuItem>
        {canMoveUp ? (
          <DropdownMenuItem className="min-h-11" onSelect={() => actions.onMoveUp(entry)}>
            <ArrowUpFromLine /> Subir un nivel
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive className="min-h-11" onSelect={() => actions.onDelete(entry)}>
          <Trash2 /> {entry.kind === "folder" ? "Eliminar carpeta" : entry.kind === "case" ? "Eliminar expediente" : "Eliminar documento"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Miga de pan que también recibe elementos arrastrados: soltar sobre ella los mueve a ese nivel. */
export function DropCrumb({
  folderId,
  current,
  onGo,
  children,
}: {
  folderId: string | null;
  current: boolean;
  onGo: () => void;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId(folderId) });
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onGo}
      aria-current={current ? "page" : undefined}
      className={cn(
        "inline-flex min-h-11 items-center rounded-md px-2.5 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
        current ? "font-semibold text-foreground" : "text-muted-foreground",
        isOver && "bg-accent ring-2 ring-foreground",
      )}
    >
      {children}
    </button>
  );
}
