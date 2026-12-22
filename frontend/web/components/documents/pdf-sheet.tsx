"use client";

import { useEffect, useState } from "react";
import { Document, Page } from "react-pdf";
import { motion } from "motion/react";

import { useContainerWidth } from "@/components/formats/pdf-surface";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

export type Pdf = Parameters<NonNullable<React.ComponentProps<typeof Document>["onLoadSuccess"]>>[0];

const LETTER = 612 / 792;
/** Si en este tiempo no abrió, se dice y se ofrece reintentar. */
const SLOW_MS = 20_000;
// Referencia estable (si no, react-pdf recarga en cada render); sin rangos porque el BFF descifra al vuelo.
const OPTIONS = { disableRange: true } as const;

/** La hoja completa de un PDF del servidor, al ancho disponible, una página a la vez. */
export function PdfSheet({
  url,
  title,
  page,
  max,
  onPdf,
}: {
  url: string;
  title: string;
  page: number;
  /** Ancho máximo de la hoja en píxeles. */
  max: number;
  onPdf: (pdf: Pdf) => void;
}) {
  const { ref, width } = useContainerWidth(max);
  const [total, setTotal] = useState(0);
  const [aspect, setAspect] = useState(LETTER);
  const [state, setState] = useState<"loading" | "ready" | "slow" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  // Hacia dónde se hojea: la hoja nueva entra por ese lado.
  const [shown, setShown] = useState({ page, turn: 1 });
  if (shown.page !== page) setShown({ page, turn: page > shown.page ? 1 : -1 });

  useEffect(() => {
    if (state !== "loading") return;
    const t = setTimeout(() => setState("slow"), SLOW_MS);
    return () => clearTimeout(t);
  }, [state, attempt]);

  const size = { width, height: Math.round(width / aspect) };
  const blank = <div style={size} />;
  const failed = state === "slow" || state === "error";

  return (
    <div ref={ref}>
      <div className="mx-auto w-fit overflow-hidden bg-white shadow-[0_0_0_1px_rgb(25_25_25/0.05),0_50px_90px_-56px_rgb(25_25_25/0.6)]">
        {failed ? (
          <div role="alert" className="grid place-content-center justify-items-center gap-5 p-8 text-center text-base" style={size}>
            <p>{state === "slow" ? "El documento está tardando más de lo normal." : "No pudimos mostrar el documento aquí."}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setState("loading");
                  setAttempt((n) => n + 1);
                }}
                className="h-11 rounded-full bg-foreground px-5 text-sm font-semibold text-background outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2"
              >
                Reintentar
              </button>
              <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center rounded-full bg-foreground/[0.07] px-5 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink">
                Abrir en otra pestaña
              </a>
            </div>
          </div>
        ) : (
          <Document
            key={attempt}
            file={url}
            options={OPTIONS}
            onLoadSuccess={(pdf) => {
              setState("ready");
              setTotal(pdf.numPages);
              onPdf(pdf);
            }}
            onLoadError={() => setState("error")}
            loading={
              <div role="status" className="grid animate-pulse place-items-center text-sm text-muted-foreground" style={size}>
                Abriendo el documento…
              </div>
            }
            error={blank}
            noData={blank}
          >
            <motion.div
              key={page}
              role="img"
              aria-label={`Página ${page} de ${total} de ${title}`}
              initial={{ opacity: 0, x: 28 * shown.turn }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.42, ease: EASE_OUT }}
            >
              <Page
                pageNumber={page}
                width={width}
                renderAnnotationLayer={false}
                renderTextLayer={false}
                loading={blank}
                onLoadSuccess={(p) => setAspect(p.originalWidth / p.originalHeight)}
              />
            </motion.div>
          </Document>
        )}
      </div>
    </div>
  );
}

/** Miniaturas para saltar de página. Con muchas páginas muestra una ventana alrededor de la actual. */
export function PdfThumbs({ pdf, page, onPage, width = 96, limit = 6, className }: { pdf: Pdf; page: number; onPage: (n: number) => void; width?: number; limit?: number; className?: string }) {
  const total = pdf.numPages;
  if (total < 2) return null;
  const count = Math.min(total, limit);
  const first = Math.max(1, Math.min(page - Math.floor(count / 2), total - count + 1));
  return (
    <ul aria-label="Páginas" className={cn("flex flex-wrap gap-[18px]", className)}>
      {Array.from({ length: count }, (_, i) => first + i).map((n) => (
        <li key={n} className="relative">
          {n === page ? <motion.span layoutId="hoja-actual" aria-hidden transition={{ type: "spring", stiffness: 420, damping: 34 }} className="absolute -inset-[6px] rounded-md border-2 border-foreground" /> : null}
          <button
            type="button"
            onClick={() => onPage(n)}
            aria-label={`Ver página ${n}`}
            aria-current={n === page ? "page" : undefined}
            className="relative block overflow-hidden rounded-[3px] bg-white shadow-[0_0_0_1px_rgb(25_25_25/0.12)] outline-none transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2"
          >
            <Page pdf={pdf} pageNumber={n} width={width} renderAnnotationLayer={false} renderTextLayer={false} loading={<div style={{ width, height: width / LETTER }} />} />
          </button>
        </li>
      ))}
    </ul>
  );
}
