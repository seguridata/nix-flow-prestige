"use client";

import { useMemo, useState } from "react";

import { PdfSurface, useContainerWidth, useViewportHeight } from "@/components/formats/pdf-surface";
import { Pager } from "@/components/new/pdf-preview";
import { cn } from "@/libs/utils";
import { formatPdfUrl, type FormatDetail } from "@/services/formats-service";

/** Alto que ocupan el encabezado de la app y la barra de la hoja. */
const CHROME_PX = 200;

/** El PDF final imprime las fechas como DD/MM/AAAA; la vista previa debe verse igual. */
const shown = (type: string, v: string) => (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split("-").reverse().join("/") : v);

/**
 * El documento a la vista mientras se llena el formato: cada dato se escribe en su lugar de la hoja al teclearlo.
 * Los lugares todavía vacíos se insinúan con un contorno tenue y el dato que se está editando se resalta con su
 * nombre, para que se entienda dónde caerá lo que se escribe. Con varias páginas se puede pasar de una a otra, y si se
 * enfoca un dato de otra página la vista salta sola. Es solo una guía: el documento final lo genera el servidor.
 */
export function LivePreview({
  format,
  values,
  activeKey,
  onPick,
}: {
  format: Pick<FormatDetail, "id" | "fields" | "pageCount">;
  values: Readonly<Record<string, string>>;
  /** Clave del dato que tiene el foco en el formulario (si hay uno). */
  activeKey: string | null;
  /** Al tocar un lugar de la hoja se va a su dato en el formulario. */
  onPick?: (key: string) => void;
}) {
  const { ref, width: available } = useContainerWidth(580);
  const viewport = useViewportHeight();
  // La hoja cabe entera junto al formulario; nunca más angosta de lo que se puede leer.
  const width = Math.floor(Math.min(available, Math.max(480, ((viewport - CHROME_PX) * 612) / 792)));
  const fontScale = width / 612;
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

  const onPage = useMemo(() => format.fields.filter((f) => f.page === page), [format.fields, page]);

  return (
    <div className="min-w-0">
      <div className="mb-3 flex h-11 items-center gap-1">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">Así va quedando</h2>
        {pages > 1 ? <Pager page={page} total={pages} onGo={setPage} /> : null}
      </div>

      <div ref={ref} className="min-w-0">
        <PdfSurface file={formatPdfUrl(format.id)} page={page} width={width} readOnly className="rounded-none border-0 shadow-[0_0_0_1px_rgb(25_25_25/0.07),0_24px_48px_-28px_rgb(25_25_25/0.45)]">
          <div aria-hidden>
            {onPage.map((f) => {
              const value = values[f.key] ?? "";
              const isActive = f.key === activeKey;
              const nearTop = f.y < 0.06;
              return (
                <span
                  key={f.key}
                  data-field={f.key}
                  onClick={onPick ? () => onPick(f.key) : undefined}
                  className={cn(
                    "absolute flex items-center overflow-visible whitespace-nowrap rounded-[2px] px-[2px] leading-none text-black motion-safe:transition-[background-color,box-shadow] motion-safe:duration-300",
                    onPick ? "cursor-pointer hover:bg-primary/20" : "pointer-events-none",
                    isActive
                      ? "z-10 bg-primary/15 ring-2 ring-primary"
                      : value
                        ? "bg-transparent"
                        : "bg-foreground/[0.04] outline outline-1 -outline-offset-1 outline-dashed outline-foreground/25",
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
                    <span
                      className={cn(
                        "absolute left-0 max-w-[16rem] truncate rounded-sm bg-foreground px-1.5 py-1 font-sans text-[11px] font-medium leading-none text-background",
                        nearTop ? "top-full mt-1" : "bottom-full mb-1",
                      )}
                    >
                      {f.label || f.key}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
        </PdfSurface>
      </div>

      <p className="mt-4 text-[13px] text-muted-foreground">Es una guía. El documento final, con sus firmas, se genera al enviar.</p>
    </div>
  );
}
