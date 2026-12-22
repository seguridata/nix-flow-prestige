"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Plus, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { addClass, control, FichaRow } from "@/components/new/ficha";
import {
  acceptAttribute,
  acceptText,
  effectiveMin,
  formatBytes,
  validateFile,
  type AttachmentSpec,
} from "@/libs/attachments";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { deleteStagedAttachment, uploadStagedAttachment } from "@/services/formats-service";

export interface UploadItem {
  id: string;
  specKey: string;
  name: string;
  size: number;
  status: "uploading" | "done" | "error";
  progress: number;
  stagedId?: string;
  error?: string;
}

let seq = 0;
const nextId = () => `up-${Date.now().toString(36)}-${++seq}`;

/** Estado de los anexos de un formato: carga previa (staging), progreso, validación inmediata y quitar. */
export function useAttachments(templateId: string, specs: readonly AttachmentSpec[]) {
  const [items, setItems] = useState<UploadItem[]>([]);
  /** Rechazos al elegir archivos (tipo, tamaño, máximo) y errores del servidor, por especificación. */
  const [notices, setNotices] = useState<Record<string, string[]>>({});
  const aborts = useRef(new Map<string, () => void>());
  const itemsRef = useRef<UploadItem[]>([]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // Al salir se cancelan las cargas en curso; lo ya subido caduca solo en el servidor (24 h).
  useEffect(() => {
    const map = aborts.current;
    return () => {
      for (const abort of map.values()) abort();
    };
  }, []);

  const patch = (id: string, p: Partial<UploadItem>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const setNotice = (specKey: string, list: string[]) => setNotices((n) => ({ ...n, [specKey]: list }));

  const add = useCallback(
    (spec: AttachmentSpec, files: File[]) => {
      const rejected: string[] = [];
      let current = itemsRef.current.filter((x) => x.specKey === spec.key && x.status !== "error").length;
      for (const file of files) {
        const problem = validateFile(spec, file, current);
        if (problem) {
          rejected.push(problem);
          continue;
        }
        current++;
        const id = nextId();
        setItems((xs) => [...xs, { id, specKey: spec.key, name: file.name, size: file.size, status: "uploading", progress: 0 }]);
        const handle = uploadStagedAttachment(templateId, spec.key, file, (progress) => patch(id, { progress }));
        aborts.current.set(id, handle.abort);
        handle.promise
          .then((staged) => patch(id, { status: "done", progress: 100, stagedId: staged.stagedId }))
          .catch((e: Error) => patch(id, { status: "error", error: e.message || "No se pudo subir el archivo." }))
          .finally(() => aborts.current.delete(id));
      }
      setNotice(spec.key, rejected);
    },
    [templateId],
  );

  const remove = useCallback((item: UploadItem) => {
    aborts.current.get(item.id)?.();
    aborts.current.delete(item.id);
    setItems((xs) => xs.filter((x) => x.id !== item.id));
    setNotices((n) => ({ ...n, [item.specKey]: [] }));
    // Mejor esfuerzo: si falla, el archivo previo caduca solo.
    if (item.stagedId) void deleteStagedAttachment(item.stagedId).catch(() => undefined);
  }, []);

  const counts: Record<string, number> = {};
  for (const s of specs) counts[s.key] = items.filter((x) => x.specKey === s.key && x.status === "done").length;
  const uploading = items.some((x) => x.status === "uploading");
  const hasErrors = items.some((x) => x.status === "error");

  const staged = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const s of specs) {
      const ids = items.filter((x) => x.specKey === s.key && x.status === "done" && x.stagedId).map((x) => x.stagedId!);
      if (ids.length) out[s.key] = ids;
    }
    return out;
  };

  return { items, notices, counts, uploading, hasErrors, add, remove, staged, setNotice };
}

export type AttachmentsState = ReturnType<typeof useAttachments>;

/** Un anexo del formato como renglón de la ficha: los archivos ya subidos y, debajo, dónde agregar otro. */
export function AttachmentRow({ spec, state, serverError }: { spec: AttachmentSpec; state: AttachmentsState; serverError?: string }) {
  const [over, setOver] = useState(false);
  const mine = state.items.filter((x) => x.specKey === spec.key);
  const count = state.counts[spec.key] ?? 0;
  const min = effectiveMin(spec);
  const full = mine.filter((x) => x.status !== "error").length >= spec.max;
  const problems = [...(state.notices[spec.key] ?? []), ...(serverError ? [serverError] : [])];
  const accepts = acceptText(spec);
  const need = min === 0 ? "Opcional" : min === 1 ? "Al menos 1" : `${Math.min(count, min)} de ${min} listos`;

  return (
    <div data-target={`anexo:${spec.key}`} className="border-t border-[#e3e6e0]">
      <FichaRow
        label={spec.label}
        hint={
          <>
            {spec.help ? <span className="block">{spec.help}</span> : null}
            <span role="status" className="tabular-nums">
              {need}
            </span>
            {`. ${accepts.charAt(0).toUpperCase()}${accepts.slice(1)}, hasta ${spec.maxSizeMB} MB.`}
          </>
        }
        error={
          problems.length > 0
            ? problems.map((m, i) => (
                <span key={i} className="block">
                  {m}
                </span>
              ))
            : undefined
        }
      >
        <ul className="space-y-2" aria-label={`Archivos de ${spec.label}`}>
          <AnimatePresence initial={false} mode="popLayout">
            {mine.map((it) => (
              <motion.li
                key={it.id}
                layout="position"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.15 } }}
                transition={{ duration: 0.4, ease: EASE_OUT }}
              >
                <FileRow item={it} onRemove={() => state.remove(it)} />
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
        {full ? (
          <p className="mt-2 text-[13px] text-muted-foreground">{spec.max === 1 ? "Solo se pide 1 archivo. Quítalo para cambiarlo." : `Llegaste al máximo de ${spec.max} archivos.`}</p>
        ) : (
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const files = Array.from(e.dataTransfer.files);
              if (files.length) state.add(spec, files);
            }}
            className={cn(
              addClass,
              "relative cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-green-ink",
              mine.length > 0 && "mt-2",
              over && "border-solid border-brand-green-ink bg-accent",
            )}
          >
            <Plus className="size-4 shrink-0 transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/add:rotate-90" strokeWidth={1.75} aria-hidden />
            <span className="min-w-0 truncate">{over ? "Suéltalo aquí" : mine.length > 0 ? "Agregar otro archivo" : "Arrastra el archivo o elígelo"}</span>
            <input
              type="file"
              aria-label={`Subir ${spec.label}`}
              multiple={spec.max > 1}
              accept={acceptAttribute(spec) || undefined}
              className="absolute inset-0 cursor-pointer opacity-0 file:cursor-pointer"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length) state.add(spec, files);
              }}
            />
          </label>
        )}
      </FichaRow>
    </div>
  );
}

/** Un archivo con el mismo campo que los demás datos; mientras sube, una línea verde avanza por debajo. */
function FileRow({ item, onRemove }: { item: UploadItem; onRemove: () => void }) {
  const failed = item.status === "error";
  const uploading = item.status === "uploading";
  return (
    <>
      <div className={cn(control, "relative gap-3 overflow-hidden px-4", failed && "shadow-[inset_0_0_0_2px_var(--destructive)]")}>
        <FileText className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.6} aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={item.name}>
          {item.name}
        </span>
        <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{uploading ? `Subiendo ${item.progress}%` : formatBytes(item.size)}</span>
        <button
          type="button"
          onClick={onRemove}
          aria-label={uploading ? `Cancelar la carga de ${item.name}` : `Quitar ${item.name}`}
          className="-mr-2.5 grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
        >
          <X className="size-4" aria-hidden />
        </button>
        {uploading ? (
          <span
            role="progressbar"
            aria-label={`Subiendo ${item.name}`}
            aria-valuenow={item.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="absolute inset-x-0 bottom-0 h-[3px] origin-left bg-primary transition-transform duration-300"
            style={{ transform: `scaleX(${item.progress / 100})` }}
          />
        ) : null}
      </div>
      {failed ? (
        <p role="alert" className="mt-1.5 text-sm text-destructive">
          No se subió: {item.error}
        </p>
      ) : null}
    </>
  );
}
