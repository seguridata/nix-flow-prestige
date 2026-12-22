"use client";

import { useRef, useState } from "react";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { PdfSheet, type Pdf } from "@/components/documents/pdf-sheet";
import { SPRING } from "@/components/new/ficha";
import { cn } from "@/libs/utils";
import type { SignatureFieldType } from "@/libs/types";
import type { DraftField, SignerColor } from "./field-editor-types";

const MIN_DRAG_PCT = 0.012;
const MIN_FIELD_PCT = 0.03;

export interface FieldRect {
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
}

interface Drag {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** La hoja del documento con los campos encima. Un toque coloca el tamaño normal; con el ratón también se puede dibujar. */
export function SignatureFieldCanvas({
  url,
  title,
  page,
  onPdf,
  fields,
  colorFor,
  size,
  activeSignerId,
  onPlace,
  onRemove,
  labelFor,
  nameFor,
}: {
  url: string;
  title: string;
  page: number;
  onPdf: (pdf: Pdf) => void;
  /** Solo los campos de esta página. */
  fields: DraftField[];
  colorFor: (signerId: string) => SignerColor;
  /** Tamaño con el que se coloca de un toque. */
  size: { w: number; h: number };
  /** Sin persona elegida la hoja solo se mira. */
  activeSignerId: string | null;
  onPlace: (rect: FieldRect) => void;
  onRemove: (key: string) => void;
  labelFor: (type: SignatureFieldType) => string;
  nameFor: (signerId: string) => string;
}) {
  const layer = useRef<HTMLDivElement>(null);
  // El `click` no dice en todos los navegadores si fue con el dedo; se recuerda del `pointerdown`.
  const touch = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [ready, setReady] = useState(false);

  const point = (e: React.MouseEvent) => {
    const r = layer.current?.getBoundingClientRect();
    if (!r?.width || !r.height) return { x: 0, y: 0 };
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };

  const placeAt = (x: number, y: number) =>
    onPlace({ xPct: Math.min(Math.max(x - size.w / 2, 0), 1 - size.w), yPct: Math.min(Math.max(y - size.h / 2, 0), 1 - size.h), widthPct: size.w, heightPct: size.h });

  function onPointerDown(e: React.PointerEvent) {
    touch.current = e.pointerType === "touch";
    // Con el dedo la hoja se desplaza; el toque llega por `click`.
    if (!activeSignerId || e.button !== 0 || touch.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drag) return;
    const p = point(e);
    setDrag({ ...drag, x1: p.x, y1: p.y });
  }

  function onPointerUp() {
    if (!drag) return;
    setDrag(null);
    const w = Math.abs(drag.x1 - drag.x0);
    const h = Math.abs(drag.y1 - drag.y0);
    if (w < MIN_DRAG_PCT && h < MIN_DRAG_PCT) return placeAt(drag.x0, drag.y0);
    const widthPct = Math.max(w, MIN_FIELD_PCT);
    const heightPct = Math.max(h, MIN_FIELD_PCT);
    onPlace({ xPct: Math.min(drag.x0, drag.x1, 1 - widthPct), yPct: Math.min(drag.y0, drag.y1, 1 - heightPct), widthPct, heightPct });
  }

  const active = activeSignerId ? colorFor(activeSignerId) : null;

  return (
    <div className="relative">
      <PdfSheet
        url={url}
        title={title}
        page={page}
        max={1100}
        onPdf={(pdf) => {
          setReady(true);
          onPdf(pdf);
        }}
      />
      {ready ? (
        <div
          ref={layer}
          className={cn("absolute inset-0 select-none", activeSignerId && "cursor-copy")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
          onClick={(e) => {
            if (!activeSignerId || !touch.current) return;
            const p = point(e);
            placeAt(p.x, p.y);
          }}
        >
          <AnimatePresence>
            {fields.map((f) => {
              const color = colorFor(f.signerId);
              return (
                <motion.div
                  key={f.key}
                  initial={{ opacity: 0, scale: 1.35 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={SPRING}
                  className="group/field absolute cursor-default rounded-[10px] border-2"
                  style={{ left: `${f.xPct * 100}%`, top: `${f.yPct * 100}%`, width: `${f.widthPct * 100}%`, height: `${f.heightPct * 100}%`, borderColor: color.border, backgroundColor: color.bg }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="flex size-full items-center gap-2 overflow-hidden whitespace-nowrap px-1.5 text-[11px] sm:px-2.5 sm:text-sm">
                    <b className="font-semibold">{labelFor(f.type)}</b>
                    <span className="truncate text-[13px] max-sm:hidden">{nameFor(f.signerId).split(" ")[0]}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Quitar ${labelFor(f.type).toLowerCase()} de ${nameFor(f.signerId)}`}
                    onClick={() => onRemove(f.key)}
                    className="absolute -right-3 -top-3 grid size-[26px] place-items-center rounded-full bg-foreground text-background opacity-0 outline-none transition-opacity duration-200 after:absolute after:-inset-2 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 group-hover/field:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    <X className="size-3" strokeWidth={2.4} aria-hidden />
                  </button>
                </motion.div>
              );
            })}
          </AnimatePresence>
          {drag && active ? (
            <div
              className="pointer-events-none absolute rounded-[10px] border-2 border-dashed"
              style={{
                left: `${Math.min(drag.x0, drag.x1) * 100}%`,
                top: `${Math.min(drag.y0, drag.y1) * 100}%`,
                width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
                height: `${Math.abs(drag.y1 - drag.y0) * 100}%`,
                borderColor: active.border,
                backgroundColor: active.bg,
              }}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
