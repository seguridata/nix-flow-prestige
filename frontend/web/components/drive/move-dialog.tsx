"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Home } from "lucide-react";

import { FolderIcon } from "@/components/drive/drive-icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/libs/utils";
import { fetchDriveContents } from "@/services/drive-service";

/**
 * «Mover a…»: recorre las carpetas propias y mueve lo elegido a la que esté abierta.
 * Las carpetas que se están moviendo no se pueden abrir (no se mete una carpeta dentro de sí misma);
 * el servidor también lo valida.
 */
export function MoveDialog({
  open,
  count,
  startFolderId,
  movingFolderIds,
  pending,
  onCancel,
  onMove,
}: {
  open: boolean;
  /** Cuántos elementos se mueven (para el título). */
  count: number;
  startFolderId: string | null;
  movingFolderIds: ReadonlySet<string>;
  pending: boolean;
  onCancel: () => void;
  onMove: (target: string | null) => void;
}) {
  const [at, setAt] = useState<string | null>(startFolderId);
  const contents = useQuery({ queryKey: ["drive", at], queryFn: () => fetchDriveContents(at), enabled: open });
  const path = contents.data?.path ?? [];
  const folders = contents.data?.folders ?? [];
  const here = at === startFolderId;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onCancel()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{count === 1 ? "Mover 1 elemento" : `Mover ${count} elementos`}</DialogTitle>
          <DialogDescription>Abre la carpeta destino y elige «Mover aquí».</DialogDescription>
        </DialogHeader>

        <nav aria-label="Carpeta destino" className="flex flex-wrap items-center gap-0.5 text-sm">
          <button
            type="button"
            onClick={() => setAt(null)}
            aria-current={at === null ? "location" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-[14px] px-2.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
              at === null ? "font-semibold" : "text-muted-foreground",
            )}
          >
            <Home className="size-4" aria-hidden /> Mis documentos
          </button>
          {path.map((p, i) => (
            <span key={p.id} className="flex items-center gap-0.5">
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
              <button
                type="button"
                onClick={() => setAt(p.id)}
                aria-current={i === path.length - 1 ? "location" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-[14px] px-2.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                  i === path.length - 1 ? "font-semibold" : "text-muted-foreground",
                )}
              >
                {p.name}
              </button>
            </span>
          ))}
        </nav>

        <div className="max-h-72 min-h-40 overflow-y-auto rounded-xl border border-border">
          {contents.isLoading ? (
            <div className="space-y-2 p-3" aria-busy aria-label="Cargando carpetas">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-11 w-full" />
              ))}
            </div>
          ) : contents.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-sm">
              No se pudieron cargar las carpetas.
              <Button size="sm" variant="outline" onClick={() => contents.refetch()}>
                Reintentar
              </Button>
            </div>
          ) : folders.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">Esta carpeta no tiene subcarpetas. Puedes mover aquí.</p>
          ) : (
            <ul aria-label="Subcarpetas">
              {folders.map((f) => {
                const moving = movingFolderIds.has(f.id);
                return (
                  <li key={f.id} className="border-b border-border last:border-b-0">
                    <button
                      type="button"
                      disabled={moving}
                      onClick={() => setAt(f.id)}
                      className="flex min-h-12 w-full items-center gap-3 px-3 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                    >
                      <FolderIcon className="size-8 shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
                      {moving ? (
                        <span className="text-xs text-muted-foreground">Se está moviendo</span>
                      ) : (
                        <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{here ? "Ya están en esta carpeta." : null}</p>
          <DialogFooter className="max-sm:w-full">
            <Button variant="outline" disabled={pending} onClick={onCancel}>
              Cancelar
            </Button>
            <Button disabled={pending || here || contents.isLoading || contents.isError} onClick={() => onMove(at)}>
              {pending ? "Moviendo…" : "Mover aquí"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
