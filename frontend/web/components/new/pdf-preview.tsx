"use client";

import { useEffect, useState } from "react";
import { Document, Page } from "react-pdf";
import { ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";

import { motion } from "motion/react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
// `pdf-surface` también deja listo el worker de pdfjs, fijado a su versión exacta.
import { useContainerWidth } from "@/components/formats/pdf-surface";
import { EASE_OUT } from "@/libs/motion";

type Pdf = Parameters<NonNullable<React.ComponentProps<typeof Document>["onLoadSuccess"]>>[0];

const LETTER = 612 / 792;
/** Alto que ocupan el encabezado de la app, los pasos, la barra de la hoja y las miniaturas. */
const CHROME_PX = 270;
const MAX_THUMBS = 6;

/** Alto de la ventana, para que la hoja quepa entera sin desplazarse. */
function useViewportHeight() {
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
 * La hoja completa del PDF recién elegido, sin el visor del navegador: se lee en este equipo, no se sube.
 * `prefer` lleva a la primera o a la última página (donde suelen ir las firmas) cuando cambia el paso.
 */
export default function PdfPreview({ file, prefer, onPages }: { file: File; prefer: "first" | "last"; onPages: (n: number) => void }) {
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  // Hacia dónde se hojea: la hoja nueva entra por ese lado.
  const [turn, setTurn] = useState(1);
  const [aspect, setAspect] = useState(LETTER);
  const [big, setBig] = useState(false);
  const { ref, width: available } = useContainerWidth(440);
  const viewport = useViewportHeight();
  const width = Math.floor(Math.min(available, Math.max(360, viewport - CHROME_PX) * aspect));
  const height = Math.round(width / aspect);
  const total = pdf?.numPages ?? 0;

  const [seen, setSeen] = useState(prefer);
  if (seen !== prefer) {
    setSeen(prefer);
    setTurn(prefer === "last" ? 1 : -1);
    setPage(prefer === "last" ? Math.max(total, 1) : 1);
  }

  const go = (n: number) => {
    setTurn(n >= page ? 1 : -1);
    setPage(Math.min(Math.max(n, 1), Math.max(total, 1)));
  };
  const first = Math.max(1, Math.min(page - 2, total - MAX_THUMBS + 1));
  const thumbs = Array.from({ length: Math.min(total, MAX_THUMBS) }, (_, i) => first + i);
  const blank = <div style={{ width, height }} />;

  return (
    <div>
      <div className="mb-3 flex h-11 items-center gap-1">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold" title={file.name}>
          {file.name}
        </p>
        {total > 0 ? (
          <>
            <Pager page={page} total={total} onGo={go} />
            <IconButton label="Ver en grande" onClick={() => setBig(true)}>
              <Maximize2 />
            </IconButton>
          </>
        ) : null}
      </div>

      <div ref={ref}>
        {problem ? (
          <p role="status" className="flex aspect-[612/792] items-center justify-center bg-background p-8 text-center text-sm text-muted-foreground shadow-card">
            {problem}
          </p>
        ) : (
          <Document
            file={file}
            onLoadSuccess={(doc) => {
              setPdf(doc);
              onPages(doc.numPages);
              if (prefer === "last") setPage(doc.numPages);
            }}
            onLoadError={() => setProblem("No pudimos mostrar este PDF. Revisa que el archivo abra bien.")}
            onPassword={() => setProblem("Este PDF tiene contraseña. Quítasela para que las personas puedan verlo y firmarlo.")}
            loading={<Sheet width={width} height={height} />}
            error={blank}
            noData={blank}
          >
            <div className="mx-auto w-fit overflow-hidden bg-white shadow-[0_0_0_1px_rgb(25_25_25/0.07),0_24px_48px_-28px_rgb(25_25_25/0.45)]" role="img" aria-label={`Página ${page} de ${total} de ${file.name}`}>
              <motion.div key={page} initial={{ opacity: 0, x: 28 * turn }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.42, ease: EASE_OUT }}>
              <Page
                pageNumber={page}
                width={width}
                renderAnnotationLayer={false}
                renderTextLayer={false}
                loading={blank}
                onLoadSuccess={(p) => setAspect(p.originalWidth / p.originalHeight)}
              />
              </motion.div>
            </div>
            {total > 1 ? (
              <ul aria-label="Páginas" className="mt-5 flex justify-center gap-3">
                {thumbs.map((n) => (
                  <li key={n} className="relative">
                    {n === page ? <motion.span layoutId="miniatura" aria-hidden transition={{ type: "spring", stiffness: 420, damping: 34 }} className="absolute -inset-[5px] rounded-md border-2 border-brand-green-ink" /> : null}
                    <button
                      type="button"
                      onClick={() => go(n)}
                      aria-label={`Ver página ${n}`}
                      aria-current={n === page ? "page" : undefined}
                      className="relative block overflow-hidden rounded-[3px] bg-white shadow-[0_0_0_1px_rgb(25_25_25/0.14)] outline-none transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2"
                    >
                      <Page pageNumber={n} width={48} renderAnnotationLayer={false} renderTextLayer={false} loading={<div style={{ width: 48, height: 62 }} />} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </Document>
        )}
      </div>

      {pdf ? (
        <Dialog open={big} onOpenChange={setBig}>
          <DialogContent className="flex h-[94dvh] w-[min(1000px,96vw)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl p-0">
            <div className="flex items-center gap-2 border-b border-[#e3e6e0] py-2 pl-5 pr-14">
              <DialogTitle className="min-w-0 flex-1 truncate text-base">{file.name}</DialogTitle>
              <DialogDescription className="sr-only">El documento en grande, página por página.</DialogDescription>
              <Pager page={page} total={total} onGo={go} />
            </div>
            <BigPage key={page} pdf={pdf} page={page} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function BigPage({ pdf, page }: { pdf: Pdf; page: number }) {
  const { ref, width } = useContainerWidth(900);
  return (
    <div tabIndex={0} aria-label={`Página ${page}`} role="region" className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 outline-none sm:p-8">
      <div ref={ref}>
        <div className="mx-auto w-fit bg-white shadow-card">
          <Page pdf={pdf} pageNumber={page} width={width} renderAnnotationLayer={false} renderTextLayer={false} loading={<div style={{ width, height: width / LETTER }} />} />
        </div>
      </div>
    </div>
  );
}

function Sheet({ width, height }: { width: number; height: number }) {
  return (
    <div role="status" className="mx-auto flex animate-pulse items-center justify-center bg-background text-sm text-muted-foreground shadow-card" style={{ width, height }}>
      Abriendo el PDF…
    </div>
  );
}

function Pager({ page, total, onGo }: { page: number; total: number; onGo: (n: number) => void }) {
  return (
    <div className="flex shrink-0 items-center">
      <IconButton label="Página anterior" disabled={page <= 1} onClick={() => onGo(page - 1)}>
        <ChevronLeft />
      </IconButton>
      <span aria-live="polite" className="whitespace-nowrap text-[13px] tabular-nums text-muted-foreground">
        {page} de {total}
      </span>
      <IconButton label="Página siguiente" disabled={page >= total} onClick={() => onGo(page + 1)}>
        <ChevronRight />
      </IconButton>
    </div>
  );
}

function IconButton({ label, ...props }: { label: string } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="grid size-10 shrink-0 place-items-center rounded-full outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-brand-green-ink disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-4"
      {...props}
    />
  );
}
