"use client";

import { useRef, useState } from "react";
import { Document, Page } from "react-pdf";
import { useInView } from "motion/react";

import { useContainerWidth } from "@/components/formats/pdf-surface";

const LETTER = 612 / 792;
// Referencia estable (si no, react-pdf recarga en cada render); sin rangos porque el BFF descifra al vuelo.
const OPTIONS = { disableRange: true } as const;

/**
 * La primera página de un documento, como hoja sobre la mesa. Se descarga hasta que está por verse: un lote puede
 * traer cincuenta. Si no abre, queda la hoja con el aviso; leerla completa se intenta aparte.
 */
export function BatchSheet({ url }: { url: string }) {
  const { ref, width } = useContainerWidth(420);
  const near = useRef<HTMLSpanElement>(null);
  const visible = useInView(near, { once: true, margin: "400px" });
  const [failed, setFailed] = useState(false);
  const size = { width, height: Math.round(width / LETTER) };
  const blank = <span className="block animate-pulse bg-foreground/[0.03]" style={size} />;

  return (
    <span ref={near} className="block">
      <span ref={ref} className="block">
        <span className="block overflow-hidden bg-white shadow-[0_0_0_1px_rgb(25_25_25/0.05),0_40px_60px_-44px_rgb(25_25_25/0.6)]">
          {failed ? (
            <span className="grid place-items-center p-6 text-center text-sm text-muted-foreground" style={size}>
              No pudimos mostrar esta hoja
            </span>
          ) : visible ? (
            <Document file={url} options={OPTIONS} onLoadError={() => setFailed(true)} loading={blank} error={blank} noData={blank}>
              <Page pageNumber={1} width={width} renderAnnotationLayer={false} renderTextLayer={false} loading={blank} />
            </Document>
          ) : (
            blank
          )}
        </span>
      </span>
    </span>
  );
}
