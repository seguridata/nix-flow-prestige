"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, Check, FileText, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { FormatAiAssistant } from "@/components/ai/format-ai-assistant";
import { AttachmentSpecsEditor } from "@/components/formats/attachment-specs-editor";
import { chip, PartTitle, pillButton } from "@/components/formats/edit-row";
import { FormatFields } from "@/components/formats/format-fields";
import { FormatHeader } from "@/components/formats/format-header";
import { FormatRoute } from "@/components/formats/format-route";
import { LocateStep } from "@/components/formats/locate-step";
import { Accordion, cardClass, control, ControlInput, ControlSelect, CTA, CTA_DOT, FichaRow, Segmented, SPRING, ToggleControl } from "@/components/new/ficha";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MultilateralWarningDialog } from "@/components/signature/multilateral-warning-dialog";
import { effectiveMin, specProblems, type AttachmentSpec } from "@/libs/attachments";
import { ENVELOPE_METHOD_OPTIONS, OTP_OPTIONS } from "@/libs/envelope-template";
import { emptyFlow, splitFlowProblems, type Flow } from "@/libs/flow";
import { syncFields, unplacedVariables } from "@/libs/format-draft";
import { EASE_OUT } from "@/libs/motion";
import type { OtpChannel, SignatureMethod } from "@/libs/types";
import { useMethodToggle } from "@/libs/use-method-toggle";
import { cn } from "@/libs/utils";
import {
  createFormat,
  deleteFormat,
  fetchFlowDefinitions,
  fetchSignaturePolicy,
  formatPdfUrl,
  saveFormDocument,
  setFormatPublished,
  updateFormat,
  type FormatDetail,
  type FormatDraft,
  type FormatField,
  type FormatKind,
  type SignatureBox,
} from "@/services/formats-service";
import { fetchLookupTables } from "@/services/lookup-tables-service";

/** Una frase corta por método: lo que hace quien firma. */
const METHOD_HINT: Record<SignatureMethod, string> = {
  DIGITAL: "Certificado emitido por la CA interna.",
  AUTOGRAFA: "Dibuja su firma sobre el PDF.",
  BIOMETRICA: "Valida su INE con una selfie.",
  ACCEPT: "Confirma con un toque, sin trazo.",
  PASSKEY: "Usa la huella o el rostro de su dispositivo.",
  MULTILATERAL: "Cada quien usa su certificado y llave. No se combina con Digital ni con el certificado de un solo uso.",
  SSH: "Firma con su llave SSH (ssh-keygen).",
  CERTIFICADO_UNICO: "Se emite solo para esta firma, tras validar con código o passkey.",
  VIDEOFIRMA: "Lee en cámara una frase; se graba y se sella.",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const TITLE_ID = "ed-step-title";

/**
 * Alta y edición de un formato: índice de partes a la izquierda y la parte abierta en su hoja. Lleva también el
 * encabezado de la página, con publicar y guardar. Todo el estado vive aquí: cambiar de parte no pierde nada.
 */
export function FormatEditor({ initial, mode = "PDF", proposal, notice }: { initial?: FormatDetail; mode?: FormatKind; /** Aviso sobre el resumen del encabezado. */ notice?: React.ReactNode; proposal?: { name: string; description: string | null; flow: Flow; flowKey?: string; flowVersion?: number } }) {
  const kind: FormatKind = initial?.kind ?? mode;
  const isForm = kind === "FORM";
  const router = useRouter();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  const [saved, setSaved] = useState<FormatDetail | undefined>(initial);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState(initial?.name ?? proposal?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? proposal?.description ?? "");
  const [category, setCategory] = useState(initial?.category ?? "");
  const [flow, setFlow] = useState<Flow>(initial?.flow ?? proposal?.flow ?? { ...emptyFlow() });
  const [flowRef, setFlowRef] = useState<{ key: string; version: number } | null>(
    initial?.flowKey && initial.flowVersion ? { key: initial.flowKey, version: initial.flowVersion } : proposal?.flowKey && proposal.flowVersion ? { key: proposal.flowKey, version: proposal.flowVersion } : null,
  );
  const [fields, setFields] = useState<FormatField[]>(initial?.fields ?? []);
  const [boxes, setBoxes] = useState<SignatureBox[]>(initial?.signatureBoxes ?? []);
  const [specs, setSpecs] = useState<AttachmentSpec[]>(initial?.attachmentSpecs ?? []);
  const [methods, setMethods] = useState<SignatureMethod[] | null>((initial?.methods as SignatureMethod[] | undefined) ?? null);
  const [otpChannel, setOtpChannel] = useState<FormatDraft["otpChannel"]>(initial?.otpChannel ?? "NONE");
  const [requireIdScan, setRequireIdScan] = useState(initial?.requireIdScan ?? false);
  const [requirePasskey, setRequirePasskey] = useState(initial?.requirePasskey ?? false);
  const [dirty, setDirty] = useState(!initial);
  const [pages, setPages] = useState(initial?.pageCount ?? 1);
  const [page, setPage] = useState(1);
  const [placing, setPlacing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [current, setCurrent] = useState(0);
  const [visited, setVisited] = useState<number[]>([0]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };

  const policy = useQuery({ queryKey: ["signature-policy"], queryFn: fetchSignaturePolicy, staleTime: 5 * 60_000 });
  const allowed = policy.data?.allowedMethods;
  // Sin elección propia se parte de Autógrafa (lo natural en un formato) si la política la permite.
  // Un formato guardado puede traer métodos que la política ya no permite: no se arrastran en silencio.
  // MULTILATERAL nunca es la elección por defecto: solo se elige a propósito, con aviso.
  const chosenMethods: SignatureMethod[] = (
    methods ??
    (allowed
      ? allowed.includes("AUTOGRAFA")
        ? ["AUTOGRAFA"]
        : allowed.filter((m) => m !== "MULTILATERAL").slice(0, 1)
      : [])
  ).filter((m) => !allowed || allowed.includes(m));
  const { toggle: toggleMethod, warning: multilateralWarning } = useMethodToggle(chosenMethods, touch(setMethods));

  const published = useQuery({ queryKey: ["flows", "published"], queryFn: () => fetchFlowDefinitions(true) });
  // Con las tablas se validan las consultas del flujo (existen, están activas, sus columnas existen).
  const lookupTables = useQuery({ queryKey: ["lookup-tables"], queryFn: fetchLookupTables, staleTime: 30_000 });
  // Un formato digital publicado no se edita: se despublica primero (la hoja base se regenera al guardar).
  const locked = isForm && !!saved?.published;
  const baseFlows = (published.data ?? []).filter((d) => d.flow);

  const cleanFields = useMemo(() => syncFields(fields, flow.variables), [fields, flow.variables]);
  const unplaced = unplacedVariables(cleanFields, flow.variables);

  // Los mismos pendientes de siempre, repartidos por el paso donde se resuelven.
  const nameProblems = name.trim().length < 3 ? ["Ponle un nombre al formato (mínimo 3 letras)."] : [];
  const pdfProblems = !isForm && !saved && !file ? ["Sube el PDF base."] : [];
  const flowIssues = splitFlowProblems(flow, lookupTables.data);
  const fieldProblems = [...(isForm && flow.variables.length === 0 ? ["Agrega al menos un dato que se pida."] : []), ...flowIssues.data];
  const attachmentProblems = specProblems(specs);
  const rulesProblems = chosenMethods.length === 0 ? ["Elige al menos un tipo de firma."] : [];

  const placed = flow.variables.length - unplaced.length;
  const stepDefs: { id: string; label: string; detail: string; problems: string[] }[] = [
    isForm
      ? { id: "info", label: "Información", detail: category.trim() || "Nombre y descripción", problems: nameProblems }
      : { id: "doc", label: "Documento", detail: file ? file.name : saved ? `PDF de ${plural(pages, "página", "páginas")}` : "Falta el PDF", problems: [...pdfProblems, ...nameProblems] },
    { id: "datos", label: "Datos que se piden", detail: flow.variables.length ? plural(flow.variables.length, "dato", "datos") : "Ninguno", problems: fieldProblems },
    { id: "firma", label: "Quién firma", detail: plural(flow.steps.length, "paso", "pasos"), problems: flowIssues.steps },
    ...(isForm ? [] : [{ id: "ubicar", label: "Ubicar datos", detail: flow.variables.length ? `${placed} de ${flow.variables.length} en el PDF` : "Sin datos", problems: [] }]),
    { id: "anexos", label: "Anexos", detail: specs.length ? specs.map((x) => x.label || "Sin nombre").join(", ") : "No se piden", problems: attachmentProblems },
    { id: "reglas", label: "Reglas", detail: `${flow.order === "PARALELO" ? "Todos a la vez" : "En orden"}, ${plural(flow.slaHours, "hora", "horas")}`, problems: rulesProblems },
    { id: "revisar", label: "Revisar y guardar", detail: saved ? (saved.published ? "Publicado" : "Borrador") : "Resumen", problems: [] },
  ];
  const problems = stepDefs.flatMap((s) => s.problems);
  const last = stepDefs.length - 1;
  const stepId = stepDefs[current]?.id;
  const indexOf = (id: string) => stepDefs.findIndex((s) => s.id === id);

  /** Sin guardar se avanza en orden: un paso con pendientes bloquea los siguientes. Ya guardado se navega libre. */
  const blockedReason = (i: number): string | undefined => {
    if (saved) return undefined;
    for (let j = 0; j < i; j++) {
      const sd = stepDefs[j];
      const p = sd?.problems ?? [];
      if (p.length > 0) return `Antes completa «${sd?.label}»: ${p[0]}`;
    }
    return undefined;
  };

  const isDone = (i: number) => (i === last ? !!saved && !dirty && problems.length === 0 : (stepDefs[i]?.problems.length ?? 0) === 0 && (!!saved || visited.includes(i)));

  const go = (i: number) => {
    const n = Math.max(0, Math.min(last, i));
    if (n > current && blockedReason(n)) return;
    moved.current = true;
    setCurrent(n);
    setVisited((v) => (v.includes(n) ? v : [...v, n]));
  };

  useEffect(() => {
    if (!moved.current) return;
    heading.current?.focus({ preventScroll: true });
    // La parte nueva empieza arriba, aunque la anterior fuera larga.
    if ((heading.current?.getBoundingClientRect().top ?? 100) < 88) heading.current?.scrollIntoView({ block: "center" });
  }, [current]);

  const draft = (): FormatDraft => ({
    name: name.trim(),
    description: description.trim() || undefined,
    category: category.trim() || undefined,
    fields: cleanFields,
    signatureBoxes: boxes,
    attachmentSpecs: specs,
    flow,
    flowKey: flowRef?.key,
    flowVersion: flowRef?.version,
    methods: chosenMethods,
    otpChannel,
    requireIdScan,
    requirePasskey,
  });

  const save = useMutation({
    mutationFn: () =>
      isForm ? saveFormDocument(draft(), saved?.id) : saved ? updateFormat(saved.id, draft()) : createFormat(file!, draft()),
    onSuccess: async (f) => {
      const wasNew = !saved;
      setSaved(f);
      setFields(f.fields);
      setBoxes(f.signatureBoxes);
      setSpecs(f.attachmentSpecs ?? specs);
      setPages(f.pageCount || 1);
      setDirty(false);
      setFile(null);
      toast.success(wasNew ? (isForm ? "Formato digital creado como borrador." : "Formato creado como borrador.") : "Cambios guardados.");
      await queryClient.invalidateQueries({ queryKey: ["formats"] });
      await queryClient.invalidateQueries({ queryKey: ["format", f.id] });
      if (wasNew) router.replace(`/formatos/${f.id}/editar` as never);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const publish = useMutation({
    mutationFn: (next: boolean) => setFormatPublished(saved!.id, next),
    onSuccess: async (f) => {
      setSaved(f);
      toast.success(f.published ? "Formato publicado: ya lo ve todo el mundo." : "Formato despublicado.");
      await queryClient.invalidateQueries({ queryKey: ["formats"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: () => deleteFormat(saved!.id),
    onSuccess: async () => {
      toast.success("Formato eliminado.");
      await queryClient.invalidateQueries({ queryKey: ["formats"] });
      router.push("/formatos" as never);
    },
    onError: (e: Error) => {
      setConfirmDelete(false);
      toast.error(e.message);
    },
  });

  const pdfSource: string | File | null = file ?? (saved ? formatPdfUrl(saved.id) : null);
  const canSave = !locked && problems.length === 0 && dirty && !save.isPending;
  const stepBlock = current < last ? blockedReason(current + 1) : undefined;
  const saveLabel = save.isPending ? "Guardando…" : saved ? "Guardar cambios" : isForm ? "Crear formato digital" : "Crear formato";

  /** Cambiar el flujo a mano lo separa del proceso publicado del que partió. */
  const changeFlow = (f: Flow) => {
    setFlow(f);
    setFlowRef(null);
    setDirty(true);
  };

  // Con el encabezado fuera de la vista, guardar sigue a la mano en una barra abajo.
  const actionsRef = useRef<HTMLDivElement>(null);
  const [actionsAway, setActionsAway] = useState(false);
  useEffect(() => {
    const el = actionsRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setActionsAway(entry ? !entry.isIntersecting : false));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  /* ───────── Partes ───────── */

  const metaRows = (
    <>
      <FichaRow label="Nombre" htmlFor="ed-name" error={dirty && nameProblems.length > 0 && name.length > 0 ? nameProblems[0] : undefined}>
        <ControlInput id="ed-name" aria-label="Nombre del formato" value={name} maxLength={120} placeholder="Ej. Solicitud de vacaciones" onChange={(e) => touch(setName)(e.target.value)} />
      </FichaRow>
      <FichaRow label="Categoría" hint="Opcional" htmlFor="ed-category">
        <ControlInput id="ed-category" value={category} maxLength={60} placeholder="Ej. Recursos Humanos" onChange={(e) => touch(setCategory)(e.target.value)} />
      </FichaRow>
      <FichaRow label="Descripción" hint="Opcional. La ve quien elige el formato" htmlFor="ed-description">
        <textarea id="ed-description" value={description} maxLength={300} rows={3} onChange={(e) => touch(setDescription)(e.target.value)} className={cn(control, "h-auto min-h-[104px] resize-y px-4 py-3.5 leading-snug")} />
      </FichaRow>
    </>
  );

  const documentPart = (
    <>
      <PartTitle id={TITLE_ID} headingRef={heading} title="Documento" text="El PDF que se llena y se firma, y cómo se llama." />
      <FichaRow label="Archivo base" hint={saved ? "Para cambiarlo, crea otro formato" : "En PDF"}>
        <div className={cn(control, "gap-3 pl-4 pr-1.5")}>
          <FileText className="size-[18px] shrink-0" strokeWidth={1.6} aria-hidden />
          <span className={cn("min-w-0 flex-1 truncate", !file && !saved && "text-muted-foreground")}>{file ? file.name : saved ? `PDF guardado, ${plural(pages, "página", "páginas")}` : "Aún no hay PDF"}</span>
          {saved ? null : (
            <button type="button" className={pillButton} onClick={() => input.current?.click()}>
              {file ? "Cambiar" : "Elegir PDF"}
            </button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f || saved) return;
            setFile(f);
            setDirty(true);
            if (!name.trim()) setName(f.name.replace(/\.pdf$/i, "").replace(/[_]+/g, " "));
          }}
        />
      </FichaRow>
      {!saved && file ? (
        <div className="border-t border-[#e3e6e0] py-4">
          <FormatAiAssistant
            file={file}
            onApply={(meta) => {
              setName(meta.name);
              setDescription(meta.description ?? "");
              setFlow(meta.flow);
              setFlowRef(null);
              setFields(meta.fields);
              setBoxes(meta.signatureBoxes);
              setDirty(true);
            }}
          />
        </div>
      ) : null}
      {metaRows}
    </>
  );

  const infoPart = (
    <>
      <PartTitle
        id={TITLE_ID}
        headingRef={heading}
        title="Información"
        text="Sin PDF: el sistema genera la hoja base con el título, una caja por dato, la lista de anexos y una caja de firma por paso."
      />
      {metaRows}
    </>
  );

  const routePart = (
    <>
      <FormatRoute value={flow} onChange={changeFlow} titleId={TITLE_ID} headingRef={heading} />
      {baseFlows.length > 0 ? (
        <div className="mt-8">
          <Accordion title="Partir de un flujo publicado" summary={flowRef ? `Basado en «${flowRef.key}», versión ${flowRef.version}. Si cambias algo, deja de estar ligado a él.` : "Copia sus datos y pasos para que los ajustes."}>
            <FichaRow label="Flujo" hint="Reemplaza los datos y pasos de arriba" htmlFor="ed-base-flow">
              <ControlSelect
                id="ed-base-flow"
                value=""
                onChange={(e) => {
                  const def = baseFlows.find((d) => d.id === e.target.value);
                  if (!def?.flow) return;
                  setFlow(def.flow);
                  setFlowRef({ key: def.key, version: def.version });
                  setDirty(true);
                }}
              >
                <option value="">Elige uno…</option>
                {baseFlows.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}, versión {d.version}
                  </option>
                ))}
              </ControlSelect>
            </FichaRow>
          </Accordion>
        </div>
      ) : null}
    </>
  );

  const attachmentsPart = (
    <>
      <PartTitle
        id={TITLE_ID}
        headingRef={heading}
        title="Anexos"
        text={specs.length ? "Archivos que debe adjuntar quien llena el formato. Se guardan cifrados en el mismo expediente." : "Este formato no pide archivos. Agrégalos solo si hacen falta, por ejemplo cotizaciones o comprobantes."}
      />
      <AttachmentSpecsEditor
        value={specs}
        onChange={(v) => {
          setSpecs(v);
          setDirty(true);
        }}
      />
    </>
  );

  const rulesPart = (
    <>
      <PartTitle id={TITLE_ID} headingRef={heading} title="Reglas" text="En qué orden se firma, con qué tipos de firma y qué se verifica antes." />
      <FichaRow label="Orden">
        <Segmented
          label="Orden de los pasos"
          value={flow.order}
          options={[
            { value: "SECUENCIAL", label: "Uno tras otro" },
            { value: "PARALELO", label: "Todos a la vez" },
          ]}
          onChange={(order) => changeFlow({ ...flow, order })}
        />
      </FichaRow>
      <FichaRow label="Horas para completar" htmlFor="ed-sla">
        <ControlInput id="ed-sla" type="number" min={1} max={2160} value={flow.slaHours} onChange={(e) => changeFlow({ ...flow, slaHours: Math.max(1, Math.min(2160, Number(e.target.value) || 72)) })} />
      </FichaRow>
      <FichaRow label="Tipos de firma" hint="Quien firma elige uno" error={rulesProblems[0]}>
        <div className="flex flex-wrap gap-2">
          {ENVELOPE_METHOD_OPTIONS.filter((m) => !allowed || allowed.includes(m.value)).map((m) => {
            const on = chosenMethods.includes(m.value);
            return (
              <button key={m.value} type="button" aria-pressed={on} onClick={() => toggleMethod(m.value)} className={chip(on)}>
                {on ? <Check className="size-4 text-primary" strokeWidth={2.4} aria-hidden /> : null}
                {m.label}
              </button>
            );
          })}
        </div>
        {chosenMethods.length ? (
          <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
            {chosenMethods.map((m) => (
              <li key={m}>
                <span className="font-medium text-foreground">{ENVELOPE_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m}.</span> {METHOD_HINT[m]}
              </li>
            ))}
          </ul>
        ) : null}
        <MultilateralWarningDialog {...multilateralWarning} />
      </FichaRow>
      <FichaRow label="Código" hint={OTP_OPTIONS.find((o) => o.value === otpChannel)?.hint}>
        <Segmented<OtpChannel> label="Código de un solo uso" value={otpChannel} options={OTP_OPTIONS} onChange={touch(setOtpChannel)} />
        {chosenMethods.includes("CERTIFICADO_UNICO") && otpChannel === "NONE" && !requirePasskey ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            El certificado de un solo uso se emite después de validar al firmante: pide código o passkey.
          </p>
        ) : null}
      </FichaRow>
      <FichaRow label="Passkey" hint="Con cualquier tipo de firma">
        <ToggleControl label="Pedir passkey" checked={requirePasskey} onChange={touch(setRequirePasskey)} />
      </FichaRow>
      <FichaRow label="Foto de la INE" hint="Se guarda cifrada, sin validar">
        <ToggleControl label="Pedir foto de la INE" checked={requireIdScan} onChange={touch(setRequireIdScan)} />
      </FichaRow>
    </>
  );

  const summary: { id: string; label: string; value: React.ReactNode }[] = [
    { id: isForm ? "info" : "doc", label: "Nombre", value: [name.trim() || "Sin nombre", category.trim()].filter(Boolean).join(", ") },
    ...(isForm ? [] : [{ id: "doc", label: "Documento", value: file ? file.name : saved ? `PDF de ${plural(pages, "página", "páginas")}` : "Sin PDF" }]),
    { id: "datos", label: "Datos que se piden", value: flow.variables.map((v) => v.label || v.key).join(", ") || "Ninguno" },
    { id: "firma", label: "Quién firma", value: flow.steps.length > 6 ? `${flow.steps.length} pasos, de «${flow.steps[0]?.label}» a «${flow.steps.at(-1)?.label}»` : flow.steps.map((x) => x.label || "Paso sin nombre").join(", ") || "Ninguno" },
    ...(isForm ? [] : [{ id: "ubicar", label: "Datos en el PDF", value: unplaced.length ? `${placed} de ${flow.variables.length}. No aparecen impresos: ${unplaced.map((v) => v.label || v.key).join(", ")}` : flow.variables.length ? "Todos" : "Ninguno" }]),
    { id: "anexos", label: "Anexos", value: specs.map((x) => `${x.label || "Sin nombre"} (de ${effectiveMin(x)} a ${x.max})`).join(", ") || "Ninguno" },
    { id: "reglas", label: "Tipos de firma", value: chosenMethods.map((m) => ENVELOPE_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m).join(", ") || "Ninguno" },
    { id: "reglas", label: "Verificación", value: [OTP_OPTIONS.find((k) => k.value === otpChannel)?.label ?? otpChannel, requireIdScan ? "foto de la INE" : "", requirePasskey ? "passkey" : ""].filter(Boolean).join(", ") },
  ];
  const problemGroups = stepDefs.filter((x) => x.problems.length > 0);

  const reviewPart = (
    <>
      <PartTitle id={TITLE_ID} headingRef={heading} title="Revisar y guardar" text={saved ? "Toca un renglón para cambiarlo." : "Se guarda como borrador; después lo publicas para que lo usen todos."} />
      {problemGroups.length > 0 ? (
        <div role="status" className="mb-6 rounded-[20px] bg-[#fdf3e3] p-5">
          <p className="text-base font-semibold">Falta esto para poder guardar</p>
          <ul className="mt-2 space-y-1">
            {problemGroups.map((g) => (
              <li key={g.id}>
                <button type="button" onClick={() => go(indexOf(g.id))} className="min-h-11 rounded-md py-1 text-left text-[15px] outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-brand-green-ink">
                  <span className="font-semibold">{g.label}.</span> {g.problems.slice(0, 2).join(" ")}
                  {g.problems.length > 2 ? ` Y ${plural(g.problems.length - 2, "aviso más", "avisos más")}.` : ""}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className="border-t border-foreground">
        {summary.map((row) => (
          <li key={row.label} className="border-b border-[#e3e6e0]">
            <button
              type="button"
              aria-label={`Cambiar: ${row.label}`}
              onClick={() => go(indexOf(row.id))}
              className="group/fila grid min-h-14 w-full grid-cols-[minmax(0,1fr)_20px] items-center gap-x-6 gap-y-0.5 rounded-[10px] py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink @2xl:grid-cols-[200px_minmax(0,1fr)_20px]"
            >
              <span className="text-sm text-muted-foreground max-@2xl:col-start-1">{row.label}</span>
              <span className="break-words text-base max-@2xl:col-start-1">{row.value}</span>
              <ArrowRight className="size-[18px] text-muted-foreground transition-transform duration-300 group-hover/fila:translate-x-1 max-@2xl:col-start-2 max-@2xl:row-span-2 max-@2xl:row-start-1" strokeWidth={1.6} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {saved ? (
        <button type="button" className={cn(pillButton, "mt-6 text-destructive")} onClick={() => setConfirmDelete(true)}>
          <Trash2 className="size-4" strokeWidth={1.75} aria-hidden /> Eliminar formato
        </button>
      ) : null}
    </>
  );

  const parts: Record<string, React.ReactNode> = {
    info: infoPart,
    doc: documentPart,
    datos: <FormatFields value={flow} onChange={changeFlow} titleId={TITLE_ID} headingRef={heading} />,
    firma: routePart,
    ubicar: (
      <>
        <PartTitle id={TITLE_ID} headingRef={heading} title="Ubicar datos" text="Lo que no ubiques se pide, pero no aparece impreso." />
        <LocateStep
          flow={flow}
          cleanFields={cleanFields}
          fields={fields}
          setFields={touch(setFields)}
          placing={placing}
          setPlacing={setPlacing}
          page={page}
          setPage={setPage}
          pages={pages}
          setPages={setPages}
          pdfSource={pdfSource}
          onGoToFields={() => go(indexOf("datos"))}
        />
      </>
    ),
    anexos: attachmentsPart,
    reglas: rulesPart,
    revisar: reviewPart,
  };

  const lead = locked
    ? "Está publicado y así no se edita. Despublícalo para cambiarlo; la hoja base se vuelve a generar al guardar."
    : `${flow.variables.length ? `Pide ${plural(flow.variables.length, "dato", "datos")}` : "Todavía no pide datos"} y pasa por ${flow.steps.length > 1 ? "hasta " : ""}${plural(flow.steps.length, "paso", "pasos")}. ${
        !saved
          ? "Se guarda como borrador hasta que lo publiques."
          : dirty
            ? "Tienes cambios sin guardar."
            : saved.published
              ? "Está publicado: ya lo puede usar todo el mundo."
              : "Es un borrador: publícalo para que lo usen todos."
      }`;

  return (
    <div>
      <FormatHeader
        title={name.trim() || "Nuevo formato"}
        lead={
          <>
            {notice}
            <p role="status">{lead}</p>
          </>
        }
        actions={
          <div ref={actionsRef} className="flex flex-wrap items-center gap-2.5">
            {saved ? (
              <button type="button" className={cn(pillButton, "h-[52px] px-6 font-semibold")} disabled={dirty || publish.isPending} title={dirty ? "Guarda los cambios para poder publicar" : undefined} onClick={() => publish.mutate(!saved.published)}>
                {saved.published ? "Despublicar" : "Publicar"}
              </button>
            ) : null}
            <button type="button" className={CTA} disabled={!canSave} onClick={() => save.mutate()}>
              {saveLabel}
              <span className={CTA_DOT}>
                <Check className="size-[18px]" strokeWidth={2} aria-hidden />
              </span>
            </button>
          </div>
        }
      />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)] xl:gap-10">
        <nav aria-label="Partes del formato" className="-mx-4 overflow-x-auto px-4 pb-1 lg:sticky lg:top-24 lg:mx-0 lg:overflow-visible lg:px-0">
          <ol className="flex gap-1 lg:grid lg:gap-0.5">
            {stepDefs.map((d, i) => {
              const on = i === current;
              const blocked = i > current ? blockedReason(i) : undefined;
              const done = isDone(i);
              const pendingIssues = d.problems.length > 0 && (!!saved || visited.includes(i));
              return (
                <li key={d.id} className="shrink-0">
                  <button
                    type="button"
                    aria-current={on ? "step" : undefined}
                    disabled={!!blocked}
                    title={blocked}
                    onClick={() => go(i)}
                    className="relative flex min-h-[62px] w-full items-center gap-3.5 rounded-[18px] px-4 py-2 text-left outline-none transition-colors duration-300 enabled:hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-brand-green-ink disabled:opacity-50"
                  >
                    {on ? <motion.span layoutId="parte-formato" aria-hidden transition={SPRING} className="absolute inset-0 rounded-[18px] bg-background shadow-[0_0_0_1px_rgb(25_25_25/0.05),0_18px_34px_-28px_rgb(25_25_25/0.5)]" /> : null}
                    <span
                      aria-hidden
                      className={cn(
                        "relative grid size-6 shrink-0 place-items-center rounded-[9px] text-xs font-semibold transition-colors duration-300",
                        done ? (on ? "bg-primary text-foreground" : "bg-[#dcebb8] text-[#3f5c00]") : pendingIssues ? "bg-[#f6dcae] text-[#6b4300]" : "bg-foreground/[0.08] text-muted-foreground",
                      )}
                    >
                      {done ? <Check className="size-[13px]" strokeWidth={2.8} /> : pendingIssues ? "!" : i + 1}
                    </span>
                    <span className="relative min-w-0">
                      <span className={cn("block text-base", on ? "font-semibold" : "font-medium")}>{d.label}</span>
                      <span className="block max-w-[200px] truncate text-[13px] text-muted-foreground">{pendingIssues && !done ? `Falta: ${d.problems.length === 1 ? "1 cosa" : `${d.problems.length} cosas`}` : d.detail}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <AnimatePresence mode="wait" initial={false}>
          <motion.section
            key={stepId}
            aria-labelledby={TITLE_ID}
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
            className={cn(cardClass, "sm:px-11")}
          >
            {/* La revisión nunca se bloquea: ahí se elimina un formato ya publicado. */}
            {stepId === "revisar" ? (
              reviewPart
            ) : (
              <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
                {parts[stepId ?? ""]}
              </fieldset>
            )}
            <div className="mt-9 flex flex-wrap items-center gap-x-4 gap-y-3">
              {current > 0 ? (
                <button type="button" className={cn(pillButton, "h-[52px] px-6")} onClick={() => go(current - 1)}>
                  <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden /> Atrás
                </button>
              ) : null}
              {stepBlock ? (
                <p role="status" className="min-w-0 flex-1 text-right text-[15px] text-muted-foreground max-sm:order-first max-sm:basis-full max-sm:text-left">
                  {stepBlock.replace(/^Antes completa «[^»]+»: /, "")}
                </p>
              ) : null}
              {current < last ? (
                <button type="button" className={cn(CTA, !stepBlock && "ml-auto")} disabled={!!stepBlock} onClick={() => go(current + 1)}>
                  Siguiente
                  <span className={CTA_DOT}>
                    <ArrowRight className="size-[18px]" strokeWidth={2} aria-hidden />
                  </span>
                </button>
              ) : null}
            </div>
          </motion.section>
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {actionsAway && canSave ? (
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 40 }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
            className="pointer-events-none fixed bottom-3 left-3 right-[calc(0.75rem+var(--companion,0px))] z-30 flex justify-center max-sm:justify-start sm:bottom-6"
          >
            <button type="button" onClick={() => save.mutate()} className={cn(CTA, "pointer-events-auto shadow-[0_30px_60px_-20px_rgb(25_25_25/0.6)]")}>
              {saved ? "Guardar cambios" : "Guardar borrador"}
              <span className={CTA_DOT}>
                <Save className="size-[17px]" strokeWidth={1.8} aria-hidden />
              </span>
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`¿Eliminar «${saved?.name ?? ""}»?`}
        description="Deja de aparecer en la biblioteca. Los documentos que ya se enviaron con este formato no se tocan."
        confirmLabel="Eliminar formato"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
