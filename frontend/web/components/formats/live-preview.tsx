"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { motion, useAnimate, useReducedMotion } from "motion/react";

import { DispatchFolder, type FolderProgress } from "@/components/formats/dispatch-folder";
import { PdfSurface, useContainerWidth, useViewportHeight } from "@/components/formats/pdf-surface";
import { Pager } from "@/components/new/pdf-preview";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { formatPdfUrl, type FormatDetail } from "@/services/formats-service";

/** Alto que ocupan el encabezado de la app, la barra de la hoja, la pestaña y la bolsa de la carpeta. */
const CHROME_PX = 312;
/** Orilla de la carpeta alrededor de la hoja. */
const PAD = 28;
const PAD_NARROW = 16;

/** Cómo asoman las hojas de atrás. En pantallas angostas asoman menos. */
const BEHIND = [
  { x: 9, y: -10, rotate: 1.2 },
  { x: 13, y: -18, rotate: 2 },
] as const;
const SHEET = "bg-white shadow-[0_0_0_1px_rgb(25_25_25/0.08),0_10px_22px_-14px_rgb(0_0_0/0.6)]";

/** El PDF final imprime las fechas como DD/MM/AAAA; la vista previa debe verse igual. */
const shown = (type: string, v: string) => (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split("-").reverse().join("/") : v);

type Fields = FormatDetail["fields"];
type Values = Readonly<Record<string, string>>;

/**
 * El documento a la vista mientras se llena el formato, dentro de su carpeta: cada dato se escribe en su lugar de la
 * hoja al teclearlo. Los lugares vacíos se insinúan y el dato que se está editando se resalta con su nombre, para que
 * se entienda dónde caerá lo que se escribe. Las demás páginas asoman detrás; al pasar de una a otra la hoja sale y se
 * acomoda atrás, y si se enfoca un dato de otra página la vista salta sola. Es solo una guía: el documento final lo
 * genera el servidor.
 */
export function LivePreview({
  format,
  values,
  activeKey,
  onPick,
  progress,
}: {
  format: Pick<FormatDetail, "id" | "name" | "fields" | "pageCount">;
  values: Values;
  /** Clave del dato que tiene el foco en el formulario (si hay uno). */
  activeKey: string | null;
  /** Al tocar un lugar de la hoja se va a su dato en el formulario. */
  onPick?: (key: string) => void;
  progress: FolderProgress;
}) {
  const reduce = useReducedMotion();
  const { ref, width: available } = useContainerWidth(580);
  const viewport = useViewportHeight();
  const pad = available < 400 ? PAD_NARROW : PAD;
  const lift = pad / PAD;
  // La carpeta cabe entera junto al formulario; la hoja nunca queda más angosta de lo que se puede leer.
  const width = Math.floor(Math.min(available - pad * 2, Math.max(440, ((viewport - CHROME_PX) * 612) / 792)));
  const [page, setPage] = useState(1);
  const pages = Math.max(1, format.pageCount);

  const active = activeKey ? format.fields.find((f) => f.key === activeKey) : undefined;
  // Al enfocar un dato de otra página la vista salta a ella (se ajusta durante el render, sin efecto).
  const activePage = active?.page;
  const [followed, setFollowed] = useState<number | undefined>(undefined);
  if (activePage !== followed) {
    setFollowed(activePage);
    if (activePage && activePage <= pages) setPage(activePage);
  }

  // La hoja que se va, mientras se acomoda detrás de la nueva.
  const [current, setCurrent] = useState(page);
  const [leaving, setLeaving] = useState<{ page: number; turn: number } | null>(null);
  const [turn, setTurn] = useState(0);
  if (current !== page) {
    setCurrent(page);
    setTurn(turn + 1);
    setLeaving(reduce ? null : { page: current, turn: turn + 1 });
  }

  // Copia de la última página dibujada: el visor borra su lienzo en cuanto cambia de página.
  const painted = useRef<HTMLCanvasElement | null>(null);
  const [front, animate] = useAnimate<HTMLDivElement>();
  useLayoutEffect(() => {
    if (turn === 0 || reduce) return;
    const run = animate(
      front.current,
      { x: [9 * lift, -30 * lift, 0], y: [-10 * lift, -30 * lift, 0], rotate: [1.2, -2.6, 0] },
      { duration: 0.85, times: [0, 0.45, 1], ease: EASE_OUT },
    );
    return () => run.complete();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo al pasar de página
  }, [turn]);

  return (
    <div ref={ref} className="min-w-0">
      <div className="mb-3 flex h-11 items-center gap-1" style={{ maxWidth: width + pad * 2 }}>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Así va quedando</h2>
        {pages > 1 ? <Pager page={page} total={pages} onGo={setPage} /> : null}
      </div>

      <DispatchFolder name={format.name} width={width + pad * 2} pad={pad} progress={progress}>
        {BEHIND.slice(0, pages - 1)
          .map((pose, i) => (
            <div key={i} aria-hidden className={cn("absolute inset-0", SHEET)} style={{ transform: `translate(${pose.x * lift}px, ${pose.y * lift}px) rotate(${pose.rotate * lift}deg)` }} />
          ))
          .reverse()}
        {leaving ? (
          <motion.div
            key={leaving.turn}
            aria-hidden
            data-testid="hoja-saliente"
            className={cn("pointer-events-none absolute inset-0 animate-[sheet-behind_0.85s_linear_both] overflow-hidden", SHEET)}
            initial={{ x: 0, y: 0, rotate: 0 }}
            animate={{
              x: [0, 42 * lift, 9 * lift],
              y: [0, -28 * lift, -10 * lift],
              rotate: [0, 4.5, 1.2 * lift],
            }}
            transition={{ duration: 0.85, times: [0, 0.45, 1], ease: EASE_OUT }}
            onAnimationComplete={() => setLeaving((l) => (l?.turn === leaving.turn ? null : l))}
          >
            <PageCopy from={painted} />
            <FieldLayer fields={format.fields} page={leaving.page} values={values} width={width} />
          </motion.div>
        ) : null}
        <div ref={front} className="relative z-[3]">
          <PdfSurface
            file={formatPdfUrl(format.id)}
            page={page}
            width={width}
            readOnly
            onPainted={(canvas) => (painted.current = copyInto(document.createElement("canvas"), canvas))}
            className={cn("block rounded-none border-0", SHEET)}
          >
            <FieldLayer fields={format.fields} page={page} values={values} width={width} activeKey={activeKey} onPick={progress.sent ? undefined : onPick} />
          </PdfSurface>
        </div>
      </DispatchFolder>

      <p className="mt-5 text-[13px] lg:max-[1700px]:pr-36 text-muted-foreground">Es una guía. El documento final, con sus firmas, se genera al enviar.</p>
    </div>
  );
}

/** Fotografía de la página que se estaba viendo, para que la hoja que sale no vaya en blanco. */
function PageCopy({ from }: { from: React.RefObject<HTMLCanvasElement | null> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (ref.current && from.current) copyInto(ref.current, from.current);
  }, [from]);
  return <canvas ref={ref} className="absolute inset-0 size-full" />;
}

function copyInto(target: HTMLCanvasElement, source: HTMLCanvasElement) {
  target.width = source.width;
  target.height = source.height;
  if (source.width) target.getContext("2d")?.drawImage(source, 0, 0);
  return target;
}

function FieldLayer({
  fields,
  page,
  values,
  width,
  activeKey = null,
  onPick,
}: {
  fields: Fields;
  page: number;
  values: Values;
  width: number;
  activeKey?: string | null;
  onPick?: (key: string) => void;
}) {
  const fontScale = width / 612;
  return (
    <div aria-hidden>
      {fields
        .filter((f) => f.page === page)
        .map((f) => {
          const value = values[f.key] ?? "";
          const isActive = f.key === activeKey;
          const nearTop = f.y < 0.06;
          return (
            <span
              key={f.key}
              data-field={f.key}
              onClick={onPick ? () => onPick(f.key) : undefined}
              className={cn(
                "absolute flex items-center overflow-visible whitespace-nowrap rounded-[3px] px-[2px] leading-none text-black motion-safe:transition-[background-color,box-shadow] motion-safe:duration-300",
                onPick ? "cursor-pointer hover:bg-primary/20" : "pointer-events-none",
                isActive ? "z-10 bg-primary/20 ring-2 ring-primary" : value ? "bg-transparent" : "bg-foreground/[0.07]",
              )}
              style={{
                left: `${f.x * 100}%`,
                top: `${f.y * 100}%`,
                width: `${f.w * 100}%`,
                height: `${f.h * 100}%`,
                fontSize: `${(f.fontSize ?? 11) * fontScale}px`,
                justifyContent: f.align === "center" ? "center" : "flex-start",
                fontFamily: "Helvetica, Arial, sans-serif",
              }}
            >
              <span className="min-w-0 overflow-hidden text-ellipsis">{shown(f.type, value)}</span>
              {isActive ? (
                <>
                  <span className="ml-px h-[1.2em] w-[1.5px] shrink-0 bg-brand-green-ink motion-safe:animate-pulse" />
                  <span
                    className={cn(
                      "absolute left-0 max-w-[16rem] truncate rounded-md bg-foreground px-2 py-1 font-sans text-[11px] font-medium leading-none text-background",
                      nearTop ? "top-full mt-1.5" : "bottom-full mb-1.5",
                    )}
                  >
                    {f.label || f.key}
                  </span>
                </>
              ) : null}
            </span>
          );
        })}
    </div>
  );
}
