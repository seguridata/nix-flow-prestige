"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Document, Page } from "react-pdf";

import { Button } from "@/components/ui/button";
import "@/libs/pdf-worker";
import { cn } from "@/libs/utils";

/** Si en este tiempo no abrió, se dice y se ofrece reintentar en vez de dejar «Cargando…» para siempre. */
const SLOW_MS = 20_000;
// Ref. estable (si no, react-pdf recarga en cada render); sin rangos porque el BFF descifra al vuelo.
const PDF_OPTIONS = { disableRange: true } as const;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Ancho disponible del contenedor, para que la página del PDF ocupe todo el ancho sin desbordar. */
export function useContainerWidth(max = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(max);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.min(max, Math.floor(entry.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [max]);
  return { ref, width };
}

/** Alto de la ventana, para que la hoja quepa entera sin desplazarse. */
export function useViewportHeight() {
  const [height, setHeight] = useState(900);
  useEffect(() => {
    const read = () => setHeight(window.innerHeight);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return height;
}

/**
 * Una página de PDF con una capa encima en coordenadas fraccionales (0–1, origen arriba a la
 * izquierda). `children` se dibuja dentro de esa capa; con `onDraw` se puede trazar un rectángulo.
 */
export function PdfSurface({
  file,
  page,
  width,
  onPages,
  onDraw,
  onPainted,
  readOnly = false,
  children,
  className,
}: {
  /** URL same-origin del PDF o un File recién elegido. */
  file: string | File;
  page: number;
  width: number;
  onPages?: (n: number) => void;
  onDraw?: (r: Rect) => void;
  /** La página ya se dibujó; recibe su lienzo. */
  onPainted?: (canvas: HTMLCanvasElement) => void;
  /** Solo se mira: en pantallas táctiles la página se puede desplazar con el dedo encima de la hoja. */
  readOnly?: boolean;
  children?: React.ReactNode;
  className?: string;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "slow" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  // Al pasar de página la hoja conserva su alto mientras se dibuja la nueva.
  const [ratio, setRatio] = useState(1.3);

  // Otro archivo empieza de cero (se ajusta durante el render, sin efecto).
  const [shownFile, setShownFile] = useState(file);
  if (shownFile !== file) {
    setShownFile(file);
    setState("loading");
  }

  useEffect(() => {
    if (state !== "loading") return;
    const t = setTimeout(() => setState("slow"), SLOW_MS);
    return () => clearTimeout(t);
  }, [state, attempt, file]);

  const retry = () => {
    setState("loading");
    setAttempt((n) => n + 1);
  };
  const problem = (text: string) => (
    <div role="alert" className="grid place-content-center justify-items-center gap-3 p-6 text-center text-sm" style={{ width, height: width * 1.3 }}>
      <p>{text}</p>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        Reintentar
      </Button>
    </div>
  );

  const frac = useCallback((cx: number, cy: number) => {
    const r = layer.current?.getBoundingClientRect();
    if (!r || !r.width || !r.height) return { x: 0, y: 0 };
    return { x: Math.min(1, Math.max(0, (cx - r.left) / r.width)), y: Math.min(1, Math.max(0, (cy - r.top) / r.height)) };
  }, []);

  function onPointerDown(e: React.PointerEvent) {
    if (!onDraw || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = frac(e.clientX, e.clientY);
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!drag) return;
    const p = frac(e.clientX, e.clientY);
    setDrag({ ...drag, x1: p.x, y1: p.y });
  }
  function onPointerUp() {
    if (!drag) return;
    const r = { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) };
    setDrag(null);
    if (r.w > 0.02 && r.h > 0.008) onDraw?.(r);
  }

  const ghost = drag
    ? { left: `${Math.min(drag.x0, drag.x1) * 100}%`, top: `${Math.min(drag.y0, drag.y1) * 100}%`, width: `${Math.abs(drag.x1 - drag.x0) * 100}%`, height: `${Math.abs(drag.y1 - drag.y0) * 100}%` }
    : null;

  return (
    <div className={cn("relative inline-block overflow-hidden rounded-md border border-border bg-white shadow-subtle", className)}>
      <Document
        key={attempt}
        file={file}
        options={PDF_OPTIONS}
        onLoadSuccess={(d) => {
          setState("ready");
          onPages?.(d.numPages);
        }}
        onLoadError={() => setState("error")}
        loading={state === "slow" ? problem("El documento está tardando más de lo normal.") : <div className="grid place-items-center text-sm text-muted-foreground" style={{ width, height: width * 1.3 }}>Cargando el documento…</div>}
        error={problem("No se pudo mostrar el PDF.")}
      >
        <Page
          pageNumber={page}
          canvasRef={canvas}
          onRenderSuccess={() => canvas.current && onPainted?.(canvas.current)}
          width={width}
          renderAnnotationLayer={false}
          renderTextLayer={false}
          onLoadSuccess={(p) => setRatio(p.originalHeight / p.originalWidth)}
          loading={<div style={{ width, height: width * ratio }} />}
        />
      </Document>
      {state === "slow" || state === "error" ? null : (
        <div
          ref={layer}
          className={cn("absolute inset-0", !readOnly && "touch-none", onDraw && "cursor-crosshair")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {children}
          {ghost ? <div className="pointer-events-none absolute border-2 border-dashed border-foreground bg-primary/20" style={ghost} /> : null}
        </div>
      )}
    </div>
  );
}
