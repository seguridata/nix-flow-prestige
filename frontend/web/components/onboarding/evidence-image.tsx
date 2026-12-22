"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ImageOff, Maximize2, ZoomIn, ZoomOut } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

export type EvidencePart = "selfie" | "ine-front" | "ine-back";

/**
 * Imagen de identidad para quien revisa. Cada petición queda en la auditoría del alta, así que solo se pide una vez
 * mientras el alta está abierta (no al volver a la ventana) y no se guarda en caché al salir.
 */
export function useEvidence(id: string, part: EvidencePart, version: string | null | undefined) {
  const query = useQuery({
    queryKey: ["onboarding-evidence", id, part, version ?? ""],
    queryFn: async () => toDataUrl(await apiClient.blob(`/onboarding/${id}/evidence/${part}`)),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return { url: query.data ?? null, failed: query.isError, retry: () => void query.refetch() };
}

export type EvidenceSource = ReturnType<typeof useEvidence>;

export function Missing({ source, className }: { source: EvidenceSource; className?: string }) {
  if (!source.failed) return <Skeleton className={cn("rounded-[22px]", className)} />;
  return (
    <div role="alert" className={cn("grid place-content-center justify-items-center gap-2 rounded-[22px] bg-foreground/[0.05] p-4 text-center text-sm", className)}>
      <ImageOff className="size-5" strokeWidth={1.6} aria-hidden />
      No se pudo abrir la imagen.
      <button type="button" onClick={source.retry} className="min-h-11 rounded-full px-4 font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-green-ink">
        Reintentar
      </button>
    </div>
  );
}

/** Proporción de la credencial. Si la foto viene recortada a la INE, el retrato está siempre en el mismo lugar. */
const CARD_RATIO = 85.6 / 53.98;
const PORTRAIT = { x: 0.17, y: 0.55 };
const ZOOM = 2.3;

/** El frente de la INE en grande: abre en el retrato si la imagen es la credencial recortada; tocar acerca ese punto. */
export function InePortrait({ source, name }: { source: EvidenceSource; name: string }) {
  const [focus, setFocus] = useState<{ x: number; y: number } | null>(null);
  if (!source.url) return <Missing source={source} className="size-full" />;
  return (
    <div className="relative grid size-full place-items-center overflow-hidden rounded-[22px] bg-[#e8ebe6]">
      {/* eslint-disable-next-line @next/next/no-img-element -- imagen privada en memoria, no pasa por el optimizador */}
      <img
        src={source.url}
        alt={`Frente de la INE de ${name}`}
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          if (Math.abs(w / h / CARD_RATIO - 1) < 0.1) setFocus(PORTRAIT);
        }}
        onClick={(e) => {
          if (focus) return setFocus(null);
          const box = e.currentTarget.getBoundingClientRect();
          setFocus({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
        }}
        style={focus ? { transform: `translate(${(0.5 - focus.x) * 100 * ZOOM}%, ${(0.5 - focus.y) * 100 * ZOOM}%) scale(${ZOOM})` } : undefined}
        className={cn("max-h-full max-w-full transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", focus ? "cursor-zoom-out" : "cursor-zoom-in")}
      />
      <button
        type="button"
        onClick={() => setFocus(focus ? null : PORTRAIT)}
        className="absolute bottom-2 right-2 inline-flex min-h-11 items-center gap-2 rounded-full bg-background px-4 text-sm font-semibold shadow-card outline-none transition-transform active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-brand-green-ink sm:bottom-3 sm:right-3"
      >
        {focus ? <ZoomOut className="size-4" aria-hidden /> : <ZoomIn className="size-4" aria-hidden />}
        <span className="max-sm:sr-only">{focus ? "Ver completa" : "Acercar el retrato"}</span>
      </button>
    </div>
  );
}

/** Miniatura de una cara de la INE que se abre a pantalla completa para leer los datos. */
export function EvidenceThumb({ source, label, alt }: { source: EvidenceSource; label: string; alt: string }) {
  const [open, setOpen] = useState(false);
  if (!source.url) return <Missing source={source} className="aspect-[1.586] w-full rounded-[16px]" />;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="group/th block w-full rounded-[16px] text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-4">
        <span className="block aspect-[1.586] overflow-hidden rounded-[16px] bg-[#e8ebe6] shadow-[inset_0_0_0_1px_rgb(25_25_25/0.08)]">
          {/* eslint-disable-next-line @next/next/no-img-element -- blob: privado */}
          <img src={source.url} alt="" className="size-full object-contain transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/th:scale-[1.03]" />
        </span>
        <span className="flex items-center justify-between gap-2 pt-2.5 text-sm font-medium">
          {label}
          <Maximize2 className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          <span className="sr-only">, ampliar</span>
        </span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[94dvh] max-w-[1100px] gap-4 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription className="sr-only">Imagen ampliada para leer los datos.</DialogDescription>
          </DialogHeader>
          {/* eslint-disable-next-line @next/next/no-img-element -- blob: privado */}
          <img src={source.url} alt={alt} className="max-h-[74dvh] w-full rounded-[16px] object-contain" />
        </DialogContent>
      </Dialog>
    </>
  );
}
