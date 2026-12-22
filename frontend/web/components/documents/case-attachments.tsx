"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, FileText, FileType2, ImageIcon } from "lucide-react";

import { formatBytes } from "@/libs/attachments";
import { documentContentUrl } from "@/services/documents-service";
import { fetchCaseAttachments, type CaseAttachment } from "@/services/formats-service";

function iconFor(mime: string, name: string) {
  if (mime.startsWith("image/")) return ImageIcon;
  if (mime.includes("sheet") || mime.includes("excel") || /\.xlsx?$/i.test(name)) return FileSpreadsheet;
  if (mime.includes("word") || /\.docx?$/i.test(name)) return FileType2;
  return FileText;
}

/** «Cotizaciones_proveedor» → «Cotizaciones proveedor»: la clave es la del formato, no un texto pensado para leerse. */
const labelOf = (key: string) => key.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/**
 * Anexos que viajaron con el formato (ADR-008). Los ve el dueño del expediente y quienes firman o reciben su
 * solicitud; para cualquier otra persona el BFF responde 404 y la lista queda vacía.
 */
export function useCaseAttachments(caseId: string | undefined) {
  return useQuery({
    queryKey: ["case-attachments", caseId],
    queryFn: () => fetchCaseAttachments(caseId as string),
    enabled: Boolean(caseId),
    retry: false,
  });
}

export function CaseAttachments({ items }: { items: CaseAttachment[] }) {
  if (items.length === 0) return <p className="text-[15px] text-muted-foreground">Este expediente no tiene anexos.</p>;

  const groups = new Map<string, CaseAttachment[]>();
  for (const a of items) groups.set(a.attachmentKey, [...(groups.get(a.attachmentKey) ?? []), a]);

  return (
    <div className="space-y-6" data-testid="case-attachments">
      {[...groups.entries()].map(([key, files]) => (
        <section key={key} aria-label={labelOf(key)}>
          <h3 className="mb-1 text-sm font-semibold">{labelOf(key)}</h3>
          <ul className="divide-y divide-[#e3e6e0]">
            {files.map((f) => {
              const Icon = iconFor(f.mimeType, f.filename);
              const url = documentContentUrl(f.documentId);
              return (
                <li key={f.documentId} className="flex min-h-16 items-center gap-3">
                  <Icon className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                  <a href={url} target="_blank" rel="noreferrer" title={`SHA-256 ${f.hash}`} className="min-w-0 flex-1 rounded-md py-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-green-ink">
                    <span className="block truncate text-[15px] font-medium">{f.filename}</span>
                    <span className="block text-[13px] tabular-nums text-muted-foreground">{formatBytes(f.sizeBytes)}</span>
                  </a>
                  <a
                    href={url}
                    download={f.filename}
                    aria-label={`Guardar ${f.filename} en mis archivos`}
                    title="Guardar en mis archivos"
                    className="grid size-11 shrink-0 place-items-center rounded-full outline-none transition-colors hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-brand-green-ink"
                  >
                    <Download className="size-[18px]" strokeWidth={1.75} aria-hidden />
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
