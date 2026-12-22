"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";

import { PdfSheet, type Pdf } from "@/components/documents/pdf-sheet";
import { Pager } from "@/components/new/pdf-preview";

/**
 * El PDF que el firmante externo está por firmar, para leerlo antes de decidir. Una hoja a la vez y «Abrir completo»
 * para leerlo en grande; si no se puede dibujar aquí, ese enlace sigue sirviendo.
 */
export default function PublicDocument({ url, title }: { url: string; title: string }) {
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [page, setPage] = useState(1);

  return (
    <section aria-label="Documento por firmar" className="min-w-0 rounded-[22px] bg-[#e1e6da] p-3 pb-1.5 sm:rounded-[32px] sm:p-9 sm:pb-5">
      <PdfSheet url={url} title={title} page={page} max={760} onPdf={setPdf} />
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-4">
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-md px-1 text-[15px] font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-brand-green-ink">
          Abrir completo <ExternalLink className="size-4" strokeWidth={1.7} aria-hidden />
        </a>
        {pdf && pdf.numPages > 1 ? <Pager page={page} total={pdf.numPages} onGo={(n) => setPage(Math.min(Math.max(n, 1), pdf.numPages))} /> : null}
      </div>
    </section>
  );
}
