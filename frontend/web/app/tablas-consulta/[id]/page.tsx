"use client";

import { use, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ChevronDown,
  Download,
  FileDown,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { TallerSubnav } from "@/components/layout/taller-subnav";
import { ExportStatus, useExportRows } from "@/components/lookup/export-button";
import {
  downloadTemplate,
  ImportDialog,
} from "@/components/lookup/import-dialog";
import { RowsGrid, rowsKey } from "@/components/lookup/rows-grid";
import { TableSchemaDialog } from "@/components/lookup/table-schema-dialog";
import { QuickTestBar } from "@/components/lookup/quick-test-bar";
import { TestPanel } from "@/components/lookup/test-panel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { COLUMN_TYPE_LABEL } from "@/libs/lookup";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { useSession } from "@/store/session-store";
import {
  deleteLookupTable,
  fetchLookupTable,
  updateLookupTable,
} from "@/services/lookup-tables-service";

const TABS = [
  { value: "filas", label: "Filas" },
  { value: "columnas", label: "Columnas" },
] as const;

export default function TablaConsultaPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const { roles } = useSession();
  const isAdmin = roles.includes("admin");
  const router = useRouter();
  const qc = useQueryClient();
  const table = useQuery({
    queryKey: ["lookup-table", id],
    queryFn: () => fetchLookupTable(id),
    enabled: isAdmin,
    retry: false,
  });

  const [editing, setEditing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [tab, setTab] = useState<string>("filas");
  const [winner, setWinner] = useState<string | null>(null);
  const reduce = useReducedMotion();

  const refreshTable = () => {
    void qc.invalidateQueries({ queryKey: ["lookup-table", id] });
    void qc.invalidateQueries({ queryKey: ["lookup-tables"] });
  };

  const toggle = useMutation({
    mutationFn: (active: boolean) => updateLookupTable(id, { active }),
    onSuccess: (t) => {
      toast.success(
        t.active
          ? "Tabla activada."
          : "Tabla desactivada: los formatos nuevos que la usen no se podrán crear.",
      );
      refreshTable();
    },
    onError: (e: Error) =>
      toast.error(e.message || "No se pudo cambiar el estado."),
  });
  const remove = useMutation({
    mutationFn: () => deleteLookupTable(id),
    onSuccess: () => {
      toast.success("Tabla eliminada.");
      void qc.invalidateQueries({ queryKey: ["lookup-tables"] });
      router.push("/tablas-consulta" as never);
    },
    onError: (e: Error) => {
      setConfirmDelete(false);
      setDeleteError(e.message || "No se pudo eliminar la tabla.");
    },
  });

  const t = table.data;
  const exporter = useExportRows(t);

  return (
    <AppShell title={t?.name ?? "Tabla de consulta"}>
      <div className="mx-auto w-full min-w-0 max-w-[1280px] pb-28">
        <TallerSubnav />
        <motion.header
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="mb-7 mt-6 flex flex-wrap items-end justify-between gap-5"
        >
          <div className="min-w-0 max-w-3xl">
            <Link href={"/tablas-consulta" as never} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              <ArrowLeft className="size-3.5" aria-hidden /> Todas las tablas
            </Link>
            <h1 className="break-words text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">{t?.name ?? "Tabla de consulta"}</h1>
            {isAdmin && t ? (
              <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">
                {t.description ? `${t.description} · ` : "Tabla de consulta · "}
                <span className="tabular-nums">{t.rowCount}</span> {t.rowCount === 1 ? "fila" : "filas"} · clave <span className="font-mono text-[15px] text-foreground">{t.key}</span>
                {!t.active ? " · desactivada" : ""}
              </p>
            ) : null}
          </div>
          {isAdmin && t ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" className="h-11 rounded-full px-5" onClick={() => setImporting(true)}>
                <Upload /> Importar Excel
              </Button>
              <Button variant="outline" className="h-11 rounded-full px-5" disabled={exporter.running || t.rowCount === 0} onClick={() => void exporter.run()}>
                <FileDown /> Descargar
              </Button>
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="group/cta inline-flex h-11 items-center gap-2.5 rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]"
              >
                Editar columnas
                <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 group-hover/cta:rotate-90 group-hover/cta:scale-105">
                  <Plus className="size-3.5" strokeWidth={2.25} aria-hidden />
                </span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-11 rounded-full" aria-label="Más acciones">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => toggle.mutate(!t.active)} disabled={toggle.isPending}>
                    <Power /> {t.active ? "Desactivar tabla" : "Activar tabla"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => downloadTemplate(t)}>
                    <Download /> Descargar plantilla CSV
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem destructive onSelect={() => setConfirmDelete(true)}>
                    <Trash2 /> Eliminar tabla
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <ExportStatus exporter={exporter} />
            </div>
          ) : null}
        </motion.header>

        {!isAdmin ? (
          <p className="max-w-md text-sm text-muted-foreground">
            Solo el administrador puede ver y editar las tablas de consulta.
          </p>
        ) : table.isLoading ? (
          <div
            className="space-y-3"
            aria-busy="true"
            aria-label="Cargando la tabla"
          >
            <Skeleton className="h-16 max-w-2xl rounded-lg" />
            <Skeleton className="h-64 rounded-lg" />
          </div>
        ) : table.isError || !t ? (
          <div
            role="alert"
            className="rounded-lg border border-border p-5 text-sm"
          >
            No se pudo cargar la tabla.{" "}
            {table.error instanceof Error ? table.error.message : ""}{" "}
            <Button
              variant="link"
              className="text-foreground underline"
              onClick={() => void table.refetch()}
            >
              Reintentar
            </Button>
          </div>
        ) : (
          <div className="space-y-5">
            {deleteError ? (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-md border border-destructive/40 bg-[#fbe9e7] p-3 text-sm text-[#8c2018]"
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{" "}
                {deleteError}
              </p>
            ) : null}

            <QuickTestBar table={t} onWinner={setWinner} />

            <TabsPrimitive.Root value={tab} onValueChange={setTab}>
              <TabsPrimitive.List
                aria-label="Secciones de la tabla"
                className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-foreground/[0.05] p-1"
              >
                {TABS.map((x) => (
                  <TabsPrimitive.Trigger
                    key={x.value}
                    value={x.value}
                    className={cn(
                      "shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm text-muted-foreground outline-none transition-[background-color,box-shadow,color] duration-300 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                      "data-[state=active]:bg-background data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-[0_1px_2px_rgb(25_25_25/0.08),0_6px_16px_-10px_rgb(25_25_25/0.4)]",
                    )}
                  >
                    {x.label}
                    {x.value === "filas" ? (
                      <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">
                        {t.rowCount}
                      </span>
                    ) : null}
                  </TabsPrimitive.Trigger>
                ))}
              </TabsPrimitive.List>

              {/* forceMount: al cambiar de pestaña se conservan la búsqueda, el filtro y la consulta de prueba. */}
              <TabsPrimitive.Content
                value="filas"
                forceMount
                className="pt-5 outline-none data-[state=inactive]:hidden"
              >
                <RowsGrid table={t} onCountChange={refreshTable} highlightRowId={winner} />
                <p className="mt-3 px-1 text-xs text-muted-foreground">Los cambios se guardan solos. Quien llena un formato nunca ve esta tabla.</p>
                {/* La prueba completa (operadores y el porqué de cada fila) queda a la mano, plegada bajo la hoja. */}
                <details className="group/details mt-8 rounded-[1.5rem] bg-background p-5 shadow-card [&_summary::-webkit-details-marker]:hidden">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Prueba detallada, con operadores y el porqué de cada fila
                    <ChevronDown className="size-4 text-muted-foreground transition-transform duration-300 group-open/details:rotate-180" aria-hidden />
                  </summary>
                  <div className="mt-5">
                    <TestPanel table={t} />
                  </div>
                </details>
              </TabsPrimitive.Content>
              <TabsPrimitive.Content
                value="columnas"
                className="pt-5 outline-none"
              >
                <section
                  aria-label="Columnas de la tabla"
                  className="max-w-3xl space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <p className="max-w-xl text-sm text-muted-foreground">
                      Estas son las columnas por las que se consulta la tabla.
                      Cambiar el esquema no borra las filas, pero puede pedirte
                      revisarlas.
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setEditing(true)}
                    >
                      <Pencil /> Editar esquema
                    </Button>
                  </div>
                  <ul className="divide-y divide-border rounded-lg border border-border">
                    {t.columns.map((c) => (
                      <li
                        key={c.key}
                        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
                      >
                        <span className="font-medium">{c.label}</span>
                        <span className="text-muted-foreground">
                          {COLUMN_TYPE_LABEL[c.type]}
                          {c.type === "select" && c.options?.length
                            ? ` · ${c.options.length} opciones`
                            : ""}
                          {" · "}
                          <span className="font-mono">{c.key}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              </TabsPrimitive.Content>
            </TabsPrimitive.Root>

            {editing ? (
              <TableSchemaDialog
                key={t.revision}
                table={t}
                onClose={() => setEditing(false)}
                onSaved={() => {
                  setEditing(false);
                  refreshTable();
                  void qc.invalidateQueries({ queryKey: rowsKey(id) });
                }}
              />
            ) : null}
            {importing ? (
              <ImportDialog
                table={t}
                onClose={() => setImporting(false)}
                onDone={() => {
                  setImporting(false);
                  refreshTable();
                  void qc.invalidateQueries({ queryKey: rowsKey(id) });
                }}
              />
            ) : null}
            <ConfirmDialog
              open={confirmDelete}
              onOpenChange={setConfirmDelete}
              title={`¿Eliminar la tabla «${t.name}»?`}
              description={`Se borran sus ${t.rowCount} filas. Si algún formato o flujo la usa, el sistema no la elimina y te dice cuáles.`}
              confirmLabel="Eliminar tabla"
              destructive
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            />
          </div>
        )}
      </div>
    </AppShell>
  );
}
