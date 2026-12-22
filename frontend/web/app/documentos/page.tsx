"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpFromLine,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  FolderInput,
  FolderPlus,
  LayoutGrid,
  List,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { CaseIcon, DocumentIcon, FolderIcon } from "@/components/drive/drive-icons";
import { DriveListHeader, DriveTile, DropCrumb, SelectBox, dragId, type SelectMods, type TileActions } from "@/components/drive/drive-tile";
import { MoveDialog } from "@/components/drive/move-dialog";
import { SelectionBar, type SelectionAction } from "@/components/drive/selection-bar";
import { UploadDialog } from "@/components/drive/upload-dialog";
import { AppShell } from "@/components/layout/app-shell";
import { ExpedientesSubnav } from "@/components/layout/expedientes-subnav";
import { Collections, type CollectionId, inCollection } from "@/components/drive/collections";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ViewToggle } from "@/components/ui/view-toggle";
import { buildEntries, plural, type DriveEntry } from "@/libs/drive";
import { applySelection, EMPTY_SELECTION, pruneSelection, type SelectionState } from "@/libs/selection";
import { useViewPreference, type DriveView } from "@/libs/use-view-preference";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { fetchCase } from "@/services/cases-service";
import { documentContentUrl, fetchCaseDocuments } from "@/services/documents-service";
import {
  copyCase,
  createFolder,
  deleteCase,
  deleteFolder,
  fetchDriveContents,
  updateCase,
  updateFolder,
} from "@/services/drive-service";

const VIEW_OPTIONS = [
  { id: "grid", label: "Cuadrícula", icon: LayoutGrid },
  { id: "list", label: "Lista", icon: List },
] as const;

// Tarjetas compactas: el ancho mínimo (10.5 rem) deja 8 por fila en un escritorio
// de ~1900 px, 6 en 1440 y baja solo hasta 2 columnas en el teléfono.
const GRID = "grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]";

export default function DocumentosPage() {
  return (
    <AppShell title="Mis documentos" wide>
      <div className="mx-auto max-w-[1280px] min-[106.25rem]:max-w-[1432px]">
      <Suspense>
        <Drive />
      </Suspense>
      </div>
    </AppShell>
  );
}

/** Corre una operación por elemento, una tras otra, y resume cuántas salieron y el primer error. */
async function runEach<T>(items: T[], op: (item: T) => Promise<unknown>) {
  let ok = 0;
  const errors: string[] = [];
  for (const item of items) {
    try {
      await op(item);
      ok += 1;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : "Error desconocido");
    }
  }
  return { ok, failed: errors.length, firstError: errors[0] };
}

function reportBulk(r: { ok: number; failed: number; firstError?: string }, done: (n: number) => string) {
  if (r.failed === 0) toast.success(done(r.ok));
  else if (r.ok === 0) toast.error(r.firstError ?? "No se pudo completar.");
  else toast.warning(`${done(r.ok)} ${r.failed === 1 ? "1 no se pudo" : `${r.failed} no se pudieron`}: ${r.firstError}`);
}

const entriesNoun = (n: number) => plural(n, "elemento", "elementos");

function downloadFile(id: string, filename: string) {
  const a = document.createElement("a");
  a.href = documentContentUrl(id);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Descarga varios archivos uno tras otro; el navegador puede pedir permiso una vez para descargas múltiples. */
async function downloadMany(files: { id: string; filename: string }[]) {
  for (const [i, f] of files.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 350));
    downloadFile(f.id, f.filename);
  }
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

function Drive() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const folderId = params.get("carpeta");
  const caseId = params.get("expediente");

  const [view, setView] = useViewPreference("drive");
  const [query, setQuery] = useState("");
  const [collection, setCollection] = useState<CollectionId>("todo");
  const reduce = useReducedMotion();
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const [dragging, setDragging] = useState<DriveEntry[] | null>(null);
  const [hoverFiles, setHoverFiles] = useState(false);
  const [upload, setUpload] = useState<{ key: number; files: File[] } | null>(null);
  const [nameDialog, setNameDialog] = useState<{ mode: "create" | "rename"; entry?: DriveEntry } | null>(null);
  const [toDelete, setToDelete] = useState<DriveEntry[] | null>(null);
  const [toMove, setToMove] = useState<{ key: number; entries: DriveEntry[] } | null>(null);
  /** «Copiar»: expedientes y documentos quedan en el portapapeles hasta «Pegar aquí» (o Ctrl+V). */
  const [clipboard, setClipboard] = useState<DriveEntry[]>([]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const contents = useQuery({
    queryKey: ["drive", folderId],
    queryFn: () => fetchDriveContents(folderId),
    enabled: !caseId,
  });
  const openCase = useQuery({ queryKey: ["drive-case", caseId], queryFn: () => fetchCase(caseId!), enabled: !!caseId });
  const caseDocs = useQuery({
    queryKey: ["drive-case-docs", caseId],
    queryFn: () => fetchCaseDocuments(caseId!),
    enabled: !!caseId,
  });

  const allEntries = useMemo(
    () => (contents.data ? buildEntries(contents.data.folders, contents.data.cases, query) : []),
    [contents.data, query],
  );
  // Las colecciones se arman solas con el estado de cada expediente; «Todo» conserva las carpetas.
  const entries = useMemo(() => allEntries.filter((e) => inCollection(e, collection)), [allEntries, collection]);
  const ids = useMemo(() => entries.map(dragId), [entries]);
  const selectedEntries = useMemo(() => entries.filter((e) => selection.selected.has(dragId(e))), [entries, selection]);
  const path = contents.data?.path ?? [];
  const parentOfCurrent = path.length >= 2 ? path[path.length - 2]!.id : null;

  const go = (next: { carpeta?: string | null; expediente?: string | null }) => {
    const sp = new URLSearchParams();
    if (next.carpeta) sp.set("carpeta", next.carpeta);
    if (next.expediente) sp.set("expediente", next.expediente);
    setQuery("");
    setCollection("todo");
    setSelection(EMPTY_SELECTION);
    router.push(`/documentos${sp.size ? `?${sp}` : ""}` as Route);
  };

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["drive"] });

  const moveOne = (entry: DriveEntry, target: string | null) =>
    entry.kind === "folder" ? updateFolder(entry.id, { parentId: target }) : updateCase(entry.id, { folderId: target });

  const move = useMutation({
    mutationFn: async ({ entries: list, target }: { entries: DriveEntry[]; target: string | null }) =>
      runEach(list, (e) => moveOne(e, target)),
    onSuccess: async (r) => {
      setToMove(null);
      reportBulk(r, (n) => (n === 1 ? "Elemento movido." : `${n} elementos movidos.`));
      await refresh();
    },
  });

  const save = useMutation({
    mutationFn: async (name: string) => {
      if (nameDialog?.mode === "create") return createFolder({ name, parentId: folderId });
      const entry = nameDialog!.entry!;
      return entry.kind === "folder" ? updateFolder(entry.id, { name }) : updateCase(entry.id, { title: name });
    },
    onSuccess: async () => {
      setNameDialog(null);
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: (list: DriveEntry[]) => runEach(list, (e) => (e.kind === "folder" ? deleteFolder(e.id) : deleteCase(e.id))),
    onSuccess: async (r, list) => {
      setToDelete(null);
      const one = list.length === 1 ? list[0]! : null;
      reportBulk(r, (n) =>
        one
          ? one.kind === "folder"
            ? "Carpeta eliminada."
            : one.kind === "case"
              ? "Expediente eliminado."
              : "Documento eliminado."
          : `${n} ${n === 1 ? "elemento eliminado" : "elementos eliminados"}.`,
      );
      await refresh();
    },
  });

  const paste = useMutation({
    mutationFn: (list: DriveEntry[]) => runEach(list, (e) => copyCase(e.id, folderId)),
    onSuccess: async (r) => {
      reportBulk(r, (n) => (n === 1 ? "Copia pegada." : `${n} copias pegadas.`));
      await refresh();
    },
  });

  /** Si el elemento forma parte de la selección, la acción aplica a toda la selección. */
  const targetsOf = (e: DriveEntry) => (selection.selected.has(dragId(e)) && selectedEntries.length > 1 ? selectedEntries : [e]);

  const copyEntries = (list: DriveEntry[]) => {
    const copyable = list.filter((e) => e.kind !== "folder");
    if (copyable.length === 0) return;
    setClipboard(copyable);
    toast.success(
      copyable.length === 1
        ? `«${copyable[0]!.name}» copiado. Abre la carpeta destino y elige «Pegar aquí».`
        : `${copyable.length} elementos copiados. Abre la carpeta destino y elige «Pegar aquí».`,
    );
  };

  // Ctrl+V pega lo copiado; Ctrl+A selecciona todo; Escape limpia la selección. Nunca mientras se escribe en un campo.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (isTyping(ev.target) || caseId) return;
      if (document.querySelector("[role=dialog]")) return;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.key.toLowerCase() === "v" && clipboard.length > 0 && !paste.isPending) {
        ev.preventDefault();
        paste.mutate(clipboard);
      } else if (mod && ev.key.toLowerCase() === "a" && ids.length > 0) {
        ev.preventDefault();
        setSelection({ selected: new Set(ids), anchor: ids[0] ?? null });
      } else if (ev.key === "Escape" && selectedEntries.length > 0) {
        setSelection(EMPTY_SELECTION);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clipboard, caseId, paste, ids, selectedEntries.length]);

  const actions: TileActions = {
    onCopy: (e) => copyEntries(targetsOf(e)),
    onDownload: (e) => {
      if (e.kind !== "folder" && e.item.firstDocument) downloadFile(e.item.firstDocument.id, e.item.firstDocument.filename);
    },
    onOpen: (e) => {
      if (e.kind === "folder") go({ carpeta: e.id });
      else if (e.kind === "case") go({ expediente: e.id });
      else if (e.item.firstDocument) router.push(`/documents/${e.item.firstDocument.id}`);
    },
    onRename: (e) => setNameDialog({ mode: "rename", entry: e }),
    onDelete: (e) => setToDelete(targetsOf(e)),
    onMoveUp: (e) => move.mutate({ entries: targetsOf(e), target: parentOfCurrent }),
    onMoveTo: (e) => setToMove({ key: Date.now(), entries: targetsOf(e) }),
    onSend: (e) => router.push(e.kind === "document" && e.item.firstDocument ? `/documents/${e.item.firstDocument.id}` : "/new"),
  };

  // Lo que se borró, se movió o ya no coincide con la búsqueda sale de la selección al volver a elegir;
  // mientras tanto, lo que se muestra y sobre lo que se actúa siempre se deriva de lo visible (`selectedEntries`).
  const select = (id: string, mods: SelectMods) => setSelection((s) => applySelection(pruneSelection(s, ids), ids, id, mods));

  function onDragStart(id: string | number) {
    const entry = entries.find((x) => dragId(x) === id);
    if (!entry) return;
    setDragging(targetsOf(entry));
  }

  function onDragEnd(ev: DragEndEvent) {
    const list = dragging ?? [];
    setDragging(null);
    const over = ev.over ? String(ev.over.id) : null;
    if (list.length === 0 || !over?.startsWith("folder:")) return;
    const raw = over.slice("folder:".length);
    const target = raw === "root" ? null : raw;
    if (target === folderId) return;
    const movable = list.filter((e) => !(e.kind === "folder" && e.id === target));
    if (movable.length > 0) move.mutate({ entries: movable, target });
  }

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  const loading = caseId ? openCase.isLoading || caseDocs.isLoading : contents.isLoading;
  const failed = caseId ? openCase.isError : contents.isError;

  const downloadable = selectedEntries.filter((e) => e.kind === "document" && e.item.firstDocument);
  const bulkActions: SelectionAction[] = [
    ...(selectedEntries.length === 1
      ? [{ label: "Abrir", icon: ExternalLink, onClick: () => actions.onOpen(selectedEntries[0]!) }]
      : []),
    { label: "Mover a…", icon: FolderInput, onClick: () => setToMove({ key: Date.now(), entries: selectedEntries }) },
    ...(folderId
      ? [{ label: "Subir un nivel", icon: ArrowUpFromLine, onClick: () => move.mutate({ entries: selectedEntries, target: parentOfCurrent }), disabled: move.isPending }]
      : []),
    {
      label: "Copiar",
      icon: Copy,
      onClick: () => copyEntries(selectedEntries),
      disabled: selectedEntries.every((e) => e.kind === "folder"),
      hint: "Las carpetas no se copian; elige expedientes o documentos.",
    },
    {
      label: "Descargar",
      icon: Download,
      onClick: () =>
        void downloadMany(downloadable.map((e) => (e.kind !== "folder" ? e.item.firstDocument! : null)).filter((f) => f !== null)),
      disabled: downloadable.length === 0,
      hint: "Se descargan los documentos sueltos; abre un expediente para descargar los suyos.",
    },
    { label: "Eliminar", icon: Trash2, onClick: () => setToDelete(selectedEntries), destructive: true },
  ];

  const deleteTitle = (() => {
    if (!toDelete || toDelete.length === 0) return "";
    if (toDelete.length > 1) return `¿Eliminar ${toDelete.length} elementos?`;
    const e = toDelete[0]!;
    return `¿Eliminar ${e.kind === "folder" ? "la carpeta" : e.kind === "case" ? "el expediente" : "el documento"} «${e.name}»?`;
  })();
  const deleteDescription = (() => {
    if (!toDelete || toDelete.length === 0) return "";
    const hasFolder = toDelete.some((e) => e.kind === "folder");
    const hasCase = toDelete.some((e) => e.kind !== "folder");
    const parts = [
      hasFolder ? "Las carpetas solo se eliminan si están vacías." : null,
      hasCase
        ? "Expedientes y documentos solo se eliminan mientras sean borradores; si ya se enviaron a firma o tienen evidencia, se conservan."
        : null,
      toDelete.length > 1 ? "Lo que no se pueda eliminar se queda y te diremos por qué." : null,
    ];
    return parts.filter(Boolean).join(" ");
  })();

  return (
    <DndContext
      sensors={sensors}
      onDragStart={(e) => onDragStart(e.active.id)}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
    >
      <div
        className="relative min-h-[60dvh] pb-28"
        onDragOver={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setHoverFiles(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setHoverFiles(false);
        }}
        onDrop={(e) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setHoverFiles(false);
          setUpload({ key: Date.now(), files: Array.from(e.dataTransfer.files) });
        }}
      >
        <ExpedientesSubnav />
        <motion.header
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="mb-8 mt-6 flex flex-wrap items-end justify-between gap-4"
        >
          <div className="max-w-2xl min-w-0">
            <h1 className="break-words text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">
              {caseId ? (openCase.data?.title ?? "Expediente") : (path[path.length - 1]?.name ?? "Mis documentos")}
            </h1>
            <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">
              {caseId
                ? "Documentos de este expediente. Ábrelos para ver su estado o enviarlos a firma."
                : "Tus carpetas, expedientes y documentos, ordenados solos por cómo van. Sube un PDF o arrástralo aquí."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {clipboard.length > 0 && !caseId ? (
              <Button variant="outline" className="h-11 rounded-full" disabled={paste.isPending} onClick={() => paste.mutate(clipboard)}>
                <ClipboardPaste /> Pegar aquí{clipboard.length > 1 ? ` (${clipboard.length})` : ""}
              </Button>
            ) : null}
            {caseId ? null : (
              <Button variant="outline" className="h-11 rounded-full" onClick={() => setNameDialog({ mode: "create" })}>
                <FolderPlus /> Nueva carpeta
              </Button>
            )}
            <button
              type="button"
              onClick={() => setUpload({ key: Date.now(), files: [] })}
              className="group/cta inline-flex h-11 items-center gap-2.5 rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]"
            >
              Subir PDF
              <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 group-hover/cta:-translate-y-0.5 group-hover/cta:scale-105">
                <Upload className="size-3.5" strokeWidth={2.25} aria-hidden />
              </span>
            </button>
          </div>
        </motion.header>

        <div className={caseId ? undefined : "grid gap-8 lg:grid-cols-[13.5rem_minmax(0,1fr)]"}>
        {caseId ? null : (
          <Collections
            entries={allEntries}
            folders={contents.data?.folders ?? []}
            value={collection}
            onChange={(c) => {
              setCollection(c);
              setSelection(EMPTY_SELECTION);
            }}
            onFolder={(id) => go({ carpeta: id })}
            onNewFolder={() => setNameDialog({ mode: "create" })}
          />
        )}
        <div className="min-w-0">
        <div className="mb-5 flex flex-wrap items-end gap-x-4 gap-y-3">
          <nav aria-label="Ruta" className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 self-center">
            <DropCrumb folderId={null} current={!folderId && !caseId} onGo={() => go({})}>
              Mis documentos
            </DropCrumb>
            {path.map((p, i) => (
              <span key={p.id} className="flex items-center gap-0.5">
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                <DropCrumb folderId={p.id} current={i === path.length - 1 && !caseId} onGo={() => go({ carpeta: p.id })}>
                  {p.name}
                </DropCrumb>
              </span>
            ))}
            {caseId ? (
              <>
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                <span aria-current="page" className="px-2.5 text-sm font-semibold">
                  {openCase.data?.title ?? "Expediente"}
                </span>
              </>
            ) : null}
          </nav>

          {caseId ? null : (
            <Field label="Buscar en esta carpeta" htmlFor="drive-search" className="w-full sm:w-64">
              <div className="relative">
                <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="drive-search"
                  type="search"
                  className="h-11 rounded-full pl-9"
                  placeholder="Nombre del elemento"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
            </Field>
          )}
          <ViewToggle label="Forma de ver el contenido" value={view} onChange={setView} options={VIEW_OPTIONS} />
        </div>

        {loading ? (
          <LoadingView view={view} />
        ) : failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-5 text-sm">
            <span>No se pudo cargar esta vista.</span>
            <Button size="sm" variant="outline" onClick={() => (caseId ? openCase.refetch() : contents.refetch())}>
              Reintentar
            </Button>
          </div>
        ) : caseId ? (
          <CaseView
            key={caseId}
            view={view}
            docs={caseDocs.data ?? []}
            onOpen={(id) => router.push(`/documents/${id}`)}
            onAdd={() => setUpload({ key: Date.now(), files: [] })}
          />
        ) : entries.length === 0 ? (
          collection !== "todo" && allEntries.length > 0 ? (
            <div className="rounded-[1.5rem] bg-foreground/[0.03] px-6 py-14 text-center">
              <p className="text-lg font-medium">Nada en esta colección por ahora</p>
              <p className="mt-1 text-sm text-muted-foreground">Cuando algún expediente de esta carpeta llegue a este estado, aparecerá aquí.</p>
              <Button variant="outline" className="mt-5 rounded-full" onClick={() => setCollection("todo")}>
                Ver todo
              </Button>
            </div>
          ) : (
          <Empty searching={!!query} onUpload={() => setUpload({ key: Date.now(), files: [] })} onFolder={() => setNameDialog({ mode: "create" })} />
          )
        ) : (
          <div
            onClick={(e) => {
              // Un clic en el hueco entre elementos limpia la selección, como en el explorador.
              if (e.target === e.currentTarget) setSelection(EMPTY_SELECTION);
            }}
            className={view === "grid" ? undefined : "overflow-hidden rounded-lg border border-border bg-background"}
          >
            {view === "list" ? <DriveListHeader /> : null}
            <div
              role="listbox"
              aria-label="Contenido"
              aria-multiselectable
              className={view === "grid" ? GRID : undefined}
              onClick={(e) => {
                if (e.target === e.currentTarget) setSelection(EMPTY_SELECTION);
              }}
            >
              <AnimatePresence initial={false} mode="popLayout">
                {entries.map((entry, i) => (
                  <motion.div
                    key={dragId(entry)}
                    layout={reduce ? false : "position"}
                    initial={reduce ? false : { opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduce ? undefined : { opacity: 0, scale: 0.97 }}
                    transition={{ duration: 0.45, ease: EASE_OUT, delay: reduce ? 0 : Math.min(i, 10) * 0.03 }}
                    className="min-w-0"
                  >
                    <DriveTile
                      view={view}
                      entry={entry}
                      selected={selection.selected.has(dragId(entry))}
                      selecting={selectedEntries.length > 0}
                      canMoveUp={!!folderId}
                      onSelect={(mods) => select(dragId(entry), mods)}
                      actions={actions}
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          </div>
        )}

        </div>
        </div>

        {hoverFiles ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-foreground bg-background/85">
            <p className="text-lg font-medium">Suelta tus PDF para subirlos</p>
          </div>
        ) : null}
      </div>

      {caseId ? null : (
        <SelectionBar
          count={selectedEntries.length}
          total={entries.length}
          actions={bulkActions}
          onSelectAll={() => setSelection({ selected: new Set(ids), anchor: ids[0] ?? null })}
          onClear={() => setSelection(EMPTY_SELECTION)}
        />
      )}

      <DragOverlay dropAnimation={null}>
        {dragging && dragging.length > 0 ? (
          <div className="relative flex w-36 flex-col items-center rounded-2xl border border-border bg-background/95 px-2 pb-3 pt-4 text-center shadow-[0_24px_48px_-20px_rgb(0_0_0/0.4)]">
            {dragging.length > 1 ? (
              <>
                <span aria-hidden className="absolute inset-0 -z-10 translate-x-1.5 translate-y-1.5 rounded-2xl border border-border bg-background" />
                <span className="absolute -right-2 -top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 font-mono text-xs font-semibold text-primary-foreground">
                  {dragging.length}
                </span>
              </>
            ) : null}
            {dragging[0]!.kind === "folder" ? <FolderIcon /> : dragging[0]!.kind === "case" ? <CaseIcon /> : <DocumentIcon />}
            <span className="mt-2 line-clamp-2 text-sm font-medium leading-snug">
              {dragging.length > 1 ? entriesNoun(dragging.length) : dragging[0]!.name}
            </span>
          </div>
        ) : null}
      </DragOverlay>

      {upload ? (
        <UploadDialog
          key={upload.key}
          open
          onOpenChange={(o) => !o && setUpload(null)}
          folderId={folderId}
          initialFiles={upload.files}
          fixedCase={caseId && openCase.data ? { id: caseId, title: openCase.data.title } : null}
        />
      ) : null}

      {nameDialog ? (
        <NameDialog
          key={nameDialog.entry?.id ?? "nueva"}
          title={
            nameDialog.mode === "create"
              ? "Nueva carpeta"
              : nameDialog.entry?.kind === "folder"
                ? "Cambiar nombre de la carpeta"
                : "Cambiar nombre del expediente"
          }
          initial={nameDialog.entry?.name ?? ""}
          minLength={nameDialog.entry?.kind === "case" ? 3 : 1}
          pending={save.isPending}
          onCancel={() => setNameDialog(null)}
          onSave={(n) => save.mutate(n)}
        />
      ) : null}

      {toMove ? (
        <MoveDialog
          key={toMove.key}
          open
          count={toMove.entries.length}
          startFolderId={folderId}
          movingFolderIds={new Set(toMove.entries.filter((e) => e.kind === "folder").map((e) => e.id))}
          pending={move.isPending}
          onCancel={() => setToMove(null)}
          onMove={(target) => move.mutate({ entries: toMove.entries, target })}
        />
      ) : null}

      <ConfirmDialog
        open={!!toDelete && toDelete.length > 0}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={deleteTitle}
        description={deleteDescription}
        confirmLabel={toDelete && toDelete.length > 1 ? `Eliminar ${toDelete.length}` : toDelete?.[0]?.kind === "folder" ? "Eliminar carpeta" : "Eliminar"}
        destructive
        pending={remove.isPending}
        onConfirm={() => toDelete && remove.mutate(toDelete)}
      />
    </DndContext>
  );
}

function LoadingView({ view }: { view: DriveView }) {
  if (view === "grid") {
    return (
      <div className={GRID} aria-busy aria-label="Cargando contenido">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex aspect-[4/5] flex-col rounded-[1rem] border border-border p-3">
            <Skeleton className="mt-6 size-10 rounded-lg" />
            <Skeleton className="mt-3 h-4 w-3/4" />
            <Skeleton className="mt-2 h-3 w-1/2" />
            <Skeleton className="mt-auto h-3 w-full" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="divide-y divide-border rounded-lg border border-border" aria-busy aria-label="Cargando contenido">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-3">
          <Skeleton className="size-10 shrink-0 rounded-md" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="hidden h-4 w-24 md:block" />
          <Skeleton className="h-11 w-16" />
        </div>
      ))}
    </div>
  );
}

interface CaseDoc {
  id: string;
  filename: string;
  version: number;
  locked: boolean;
}

/** Documentos de un expediente: misma cuadrícula o lista, con selección para abrir o descargar varios. */
function CaseView({ view, docs, onOpen, onAdd }: { view: DriveView; docs: CaseDoc[]; onOpen: (id: string) => void; onAdd: () => void }) {
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const ids = useMemo(() => docs.map((d) => d.id), [docs]);
  const selected = docs.filter((d) => selection.selected.has(d.id));
  const select = (id: string, mods: SelectMods) => setSelection((s) => applySelection(pruneSelection(s, ids), ids, id, mods));

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (isTyping(ev.target) || document.querySelector("[role=dialog]")) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a" && ids.length > 0) {
        ev.preventDefault();
        setSelection({ selected: new Set(ids), anchor: ids[0] ?? null });
      } else if (ev.key === "Escape") {
        setSelection(EMPTY_SELECTION);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ids]);

  if (docs.length === 0) {
    return (
      <EmptyState
        icon={<Upload />}
        title="Este expediente aún no tiene documentos"
        description="Agrega el primer PDF. Después podrás enviarlo a firma desde aquí."
        action={
          <Button onClick={onAdd}>
            <Upload /> Agregar documento
          </Button>
        }
      />
    );
  }

  const tiles = docs.map((d) => {
    const isSel = selection.selected.has(d.id);
    const detail = d.locked ? "Congelado: ya no admite cambios" : `Versión ${d.version}`;
    const common = {
      role: "option" as const,
      "aria-selected": isSel,
      "aria-label": `Documento: ${d.filename}. ${detail}`,
      tabIndex: 0,
      onClick: (e: React.MouseEvent) => select(d.id, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey }),
      onDoubleClick: () => onOpen(d.id),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") onOpen(d.id);
        if (e.key === " ") {
          e.preventDefault();
          select(d.id, { toggle: true });
        }
      },
    };
    const box = <SelectBox checked={isSel} visible={selected.length > 0} name={d.filename} onToggle={() => select(d.id, { toggle: true })} />;
    const openButton = (
      <Button
        variant="outline"
        onClick={(e) => {
          e.stopPropagation();
          onOpen(d.id);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        aria-label={`Abrir ${d.filename}`}
      >
        Abrir
      </Button>
    );
    if (view === "grid") {
      return (
        <div
          key={d.id}
          {...common}
          className={cn(
            "group/tile relative flex min-h-40 cursor-default select-none flex-col rounded-[1rem] border border-border bg-background p-3 text-sm outline-none",
            "transition-[border-color,box-shadow,background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
            "hover:-translate-y-px hover:border-foreground/20 hover:shadow-[0_18px_36px_-22px_rgb(0_0_0/0.35)]",
            "focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_rgb(132_189_0/0.7)]",
            isSel && "border-primary/70 bg-primary/[0.05] shadow-[0_0_0_1px_rgb(132_189_0/0.55)] hover:border-primary/70",
          )}
        >
          <span className="-ml-1 -mt-1">{box}</span>
          <DocumentIcon className="mt-1 size-10" />
          <span className="mt-2.5 line-clamp-2 text-sm font-medium leading-snug break-words">{d.filename}</span>
          <span className="mt-0.5 text-xs text-muted-foreground">{detail}</span>
          <span className="mt-auto flex justify-end pt-2">{openButton}</span>
        </div>
      );
    }
    return (
      <div
        key={d.id}
        {...common}
        className={cn(
          "group/tile flex min-h-16 cursor-default select-none items-center gap-3 border-b border-border px-3 py-2 outline-none transition-colors last:border-b-0 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isSel && "bg-primary/[0.07] hover:bg-primary/[0.09]",
        )}
      >
        {box}
        <DocumentIcon className="size-10 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-medium">{d.filename}</span>
          <span className="block text-sm text-muted-foreground">{detail}</span>
        </span>
        {openButton}
      </div>
    );
  });

  return (
    <>
      <p className="mb-2 text-sm text-muted-foreground">{plural(docs.length, "documento", "documentos")}</p>
      <div
        role="listbox"
        aria-label="Documentos del expediente"
        aria-multiselectable
        className={view === "grid" ? GRID : "overflow-hidden rounded-lg border border-border bg-background"}
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelection(EMPTY_SELECTION);
        }}
      >
        {tiles}
      </div>
      <SelectionBar
        count={selected.length}
        total={docs.length}
        onSelectAll={() => setSelection({ selected: new Set(ids), anchor: ids[0] ?? null })}
        onClear={() => setSelection(EMPTY_SELECTION)}
        actions={[
          ...(selected.length === 1 ? [{ label: "Abrir", icon: ExternalLink, onClick: () => onOpen(selected[0]!.id) }] : []),
          { label: "Descargar", icon: Download, onClick: () => void downloadMany(selected) },
        ]}
      />
    </>
  );
}

function Empty({ searching, onUpload, onFolder }: { searching: boolean; onUpload: () => void; onFolder: () => void }) {
  if (searching) {
    return <EmptyState icon={<Search />} title="Nada coincide con tu búsqueda" description="Prueba con otra parte del nombre." />;
  }
  return (
    <EmptyState
      icon={<FolderPlus />}
      title="Esta carpeta está vacía"
      description="Sube un PDF, o arrástralo aquí, y elige si va en un expediente nuevo o en uno que ya tengas."
      action={
        <div className="flex flex-wrap gap-2">
          <Button onClick={onUpload}>
            <Upload /> Subir documento
          </Button>
          <Button variant="outline" onClick={onFolder}>
            <FolderPlus /> Nueva carpeta
          </Button>
        </div>
      }
    />
  );
}

function NameDialog({
  title,
  initial,
  minLength,
  pending,
  onCancel,
  onSave,
}: {
  title: string;
  initial: string;
  minLength: number;
  pending: boolean;
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const valid = name.trim().length >= minLength && name.trim() !== initial.trim();
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {minLength > 1 ? `Mínimo ${minLength} caracteres.` : "Elige un nombre corto y claro."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !pending) onSave(name);
          }}
        >
          <Field label="Nombre" htmlFor="drive-name">
            <Input id="drive-name" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!valid || pending}>
              {pending ? "Guardando…" : "Guardar"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
