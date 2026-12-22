"use client";

import { useState } from "react";
import { Document, Page } from "react-pdf";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";

// `pdf-surface` también deja listo el worker de pdfjs, fijado a su versión exacta.
import { useContainerWidth } from "@/components/formats/pdf-surface";
import { Button } from "@/components/ui/button";

const LETTER = 792 / 612;
const OPTIONS = { disableRange: true } as const;

/**
 * El PDF que el firmante externo está por firmar, para leerlo antes de decidir. Una página a la vez al ancho del
 * teléfono y «Abrir completo» para leerlo en grande; si no se puede dibujar aquí, ese enlace sigue sirviendo.
 */
export default function PublicDocument({ url, title }: { url: string; title: string }) {
  const { ref, width } = useContainerWidth(640);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const blank = <div style={{ width, height: Math.round(width * LETTER) }} />;

  return (
    <section aria-label="Documento por firmar" className="overflow-hidden rounded-lg border border-border">
      <div ref={ref} className="bg-muted/60">
        {failed ? (
          <div role="alert" className="space-y-3 p-6 text-center text-sm">
            <p>No pudimos mostrar el documento aquí.</p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setFailed(false);
                setAttempt((n) => n + 1);
              }}
            >
              Reintentar
            </Button>
          </div>
        ) : (
          <Document
            key={attempt}
            file={url}
            options={OPTIONS}
            onLoadSuccess={(pdf) => setTotal(pdf.numPages)}
            onLoadError={() => setFailed(true)}
            loading={
              <p role="status" className="grid place-items-center text-sm text-muted-foreground" style={{ width, height: Math.round(width * LETTER) }}>
                Abriendo el documento…
              </p>
            }
            error={blank}
            noData={blank}
          >
            <div role="img" aria-label={`Página ${page} de ${total} de ${title}`}>
              <Page pageNumber={page} width={width} renderAnnotationLayer={false} renderTextLayer={false} loading={blank} />
            </div>
          </Document>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5">
        {total > 1 && !failed ? (
          <div className="flex items-center">
            <Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Página anterior" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              <ChevronLeft />
            </Button>
            <span aria-live="polite" className="whitespace-nowrap px-1 text-sm tabular-nums text-muted-foreground">
              {page} de {total}
            </span>
            <Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Página siguiente" disabled={page >= total} onClick={() => setPage(page + 1)}>
              <ChevronRight />
            </Button>
          </div>
        ) : (
          <span />
        )}
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-11 items-center gap-2 rounded-md px-3 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          Abrir completo <ExternalLink className="size-4" aria-hidden />
        </a>
      </div>
    </section>
  );
}
