"use client";

import { useEffect, useRef } from "react";
import SignaturePad from "signature_pad";
import { Button } from "@/components/ui/button";
import { buildDynamicSignature, type PointerKind } from "@/libs/dynamic-signature";

/**
 * Lienzo de la firma autógrafa. Entrega el PNG (lo que se estampa) y, si se pide, el trazo dinámico
 * (`prestige-dynsig/v1`: posición, tiempo y presión de cada punto) como JSON.
 */
export function AutographPad({
  onChange,
  onDynamic,
}: {
  onChange: (png: Blob | null) => void;
  onDynamic?: (json: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef<SignaturePad | null>(null);
  const onChangeRef = useRef(onChange);
  const onDynamicRef = useRef(onDynamic);
  const pointerRef = useRef<PointerKind>("unknown");
  useEffect(() => {
    onChangeRef.current = onChange;
    onDynamicRef.current = onDynamic;
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (!canvas.getContext("2d")) return;

    function fit() {
      if (!canvas) return;
      const ratio = Math.max(window.devicePixelRatio || 1, 1);
      const width = canvas.offsetWidth || 480;
      const height = canvas.offsetHeight || 160;
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
      const ctx = canvas.getContext("2d");
      ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
      padRef.current?.clear();
      onChangeRef.current(null);
      onDynamicRef.current?.(null);
    }

    const pad = new SignaturePad(canvas, {
      penColor: "#191919",
      minWidth: 1.1,
      maxWidth: 2.8,
      throttle: 8,
    });
    const onPointer = (event: PointerEvent) => {
      const kind = event.pointerType;
      pointerRef.current = kind === "mouse" || kind === "pen" || kind === "touch" ? kind : "unknown";
    };
    canvas.addEventListener("pointerdown", onPointer);
    pad.addEventListener("endStroke", () => {
      if (pad.isEmpty()) {
        onChangeRef.current(null);
        onDynamicRef.current?.(null);
        return;
      }
      canvas.toBlob((blob) => onChangeRef.current(blob), "image/png");
      if (onDynamicRef.current) {
        const data = buildDynamicSignature(
          pad.toData(),
          { width: canvas.offsetWidth, height: canvas.offsetHeight, devicePixelRatio: window.devicePixelRatio || 1 },
          pointerRef.current,
        );
        onDynamicRef.current(data ? JSON.stringify(data) : null);
      }
    });
    padRef.current = pad;
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    return () => {
      canvas.removeEventListener("pointerdown", onPointer);
      observer.disconnect();
      pad.clear();
      padRef.current = null;
    };
  }, []);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-primary/40 bg-white p-3">
      <p className="text-sm font-medium text-foreground">Traza tu firma en el recuadro</p>
      <p className="text-xs text-muted-foreground">Usa el mouse o el dedo. El trazo se incrusta en el PDF.</p>
      <canvas
        ref={canvasRef}
        className="h-40 w-full cursor-crosshair touch-none rounded-md border border-border bg-[#fafafa]"
        aria-label="Lienzo para trazar la firma autógrafa"
      />
      <Button
        type="button"
        variant="outline"
        className="h-12"
        onClick={() => {
          padRef.current?.clear();
          onChangeRef.current(null);
          onDynamicRef.current?.(null);
        }}
      >
        Borrar trazo
      </Button>
    </div>
  );
}
