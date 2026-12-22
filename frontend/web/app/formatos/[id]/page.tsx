"use client";

import { use, useDeferredValue, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Pencil } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";

import { AttachmentRow, useAttachments } from "@/components/formats/attachments-block";
import { DeleteFormatButton } from "@/components/formats/delete-format-button";
import { LivePreview } from "@/components/formats/live-preview";
import { type Person } from "@/components/formats/person-picker";
import { AskedPeople, firstSignerNote, RouteAccordion, SignerDots } from "@/components/formats/route-accordion";
import { VariableRow } from "@/components/formats/variable-row";
import { AppShell } from "@/components/layout/app-shell";
import { Accordion, cardClass, CTA, CTA_DOT } from "@/components/new/ficha";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { attachmentErrorsFrom, attachmentStatus, effectiveMin, unmetSpecs } from "@/libs/attachments";
import { optionsFor, type FlowVariable } from "@/libs/flow";
import { needsPerson } from "@/libs/format-steps";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { useSession } from "@/store/session-store";
import { ApiError } from "@/services/api-client";
import {
  fetchFormat,
  instantiateFormat,
  previewFormatFlow,
  type AskedSigner,
  type FormatDetail,
  type ResolvedStep,
} from "@/services/formats-service";

const today = () => new Date().toISOString().slice(0, 10);

/** Formulario y hoja, uno junto al otro; en pantallas muy anchas crecen los dos. */
const LAYOUT =
  "mx-auto grid w-full max-w-[1280px] grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_460px] xl:gap-12 min-[1700px]:max-w-[1432px] min-[1700px]:grid-cols-[minmax(0,1fr)_580px]";

/** Lo que tardan las hojas en guardarse en la carpeta antes de abrir el documento enviado. */
const SENT_MS = 1300;

/** Cuántos datos pendientes se nombran a la vez; el resto se cuenta. */
const MAX_CHIPS = 4;

export default function UsarFormatoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const format = useQuery({ queryKey: ["format", id], queryFn: () => fetchFormat(id), retry: false });

  return (
    <AppShell title="Formatos" wide>
      {format.isLoading ? (
        <div className={LAYOUT}>
          <Skeleton className="h-[640px] rounded-[28px]" />
          <Skeleton className="aspect-[612/792] rounded-none" />
        </div>
      ) : format.isError || !format.data ? (
        <div className={cn(cardClass, "mx-auto max-w-[720px]")}>
          <BackLink />
          <h1 className="mt-3 text-[clamp(1.75rem,4vw,2.25rem)] font-medium leading-[1.1] tracking-[-0.032em]">Formato no disponible</h1>
          <p role="alert" className="mt-2.5 text-[15px] text-muted-foreground">
            Este formato no existe o no está publicado.
          </p>
        </div>
      ) : (
        <UsarForm format={format.data} />
      )}
    </AppShell>
  );
}

function BackLink() {
  return (
    <Link
      href="/formatos"
      className="inline-flex min-h-10 w-fit items-center gap-2 rounded-md text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
    >
      <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden />
      Todos los formatos
    </Link>
  );
}

function UsarForm({ format }: { format: FormatDetail }) {
  const router = useRouter();
  const session = useSession();
  const canEdit = session.roles.includes("admin");

  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of format.fields) {
      if (f.prefill === "user.name") init[f.key] = session.name;
      if (f.prefill === "user.email") init[f.key] = session.email ?? "";
      if (f.prefill === "today") init[f.key] = today();
    }
    return init;
  });
  const [asked, setAsked] = useState<Record<string, Person>>({});

  const typed = useMemo(() => {
    const out: Record<string, string | number> = {};
    for (const v of format.flow.variables) {
      const raw = values[v.key];
      if (raw === undefined || raw === "") continue;
      out[v.key] = v.type === "number" ? Number(raw) : raw;
    }
    return out;
  }, [values, format.flow.variables]);

  const deferred = useDeferredValue(JSON.stringify(typed));
  const preview = useQuery({
    queryKey: ["flow-preview", format.id, deferred],
    queryFn: () => previewFormatFlow(format.id, JSON.parse(deferred)),
    placeholderData: (prev) => prev,
    retry: false,
  });

  const specs = format.attachmentSpecs ?? [];
  const att = useAttachments(format.id, specs);
  const [attachmentErrors, setAttachmentErrors] = useState<Record<string, string>>({});
  const pendingSpecs = unmetSpecs(specs, att.counts);

  const missing = format.flow.variables.filter((v) => v.required && !String(values[v.key] ?? "").trim());
  const activeAsk = (preview.data?.steps ?? []).filter((s) => s.active && needsPerson(s));
  const missingPeople = activeAsk.filter((s) => !asked[s.stepId]);
  const ready = missing.length === 0 && missingPeople.length === 0 && pendingSpecs.length === 0 && !att.uploading;

  const send = useMutation({
    mutationFn: () =>
      instantiateFormat(format.id, {
        values: typed,
        // Solo los pasos que de verdad se preguntan: los que resolvió la tabla no llevan askedSigners.
        askedSigners: Object.fromEntries(
          Object.entries(asked)
            .filter(([stepId]) => activeAsk.some((s) => s.stepId === stepId))
            .map(([k, p]) => [k, { signerId: p.signerId, name: p.name, email: p.email } satisfies AskedSigner]),
        ),
        ...(specs.length > 0 ? { attachments: att.staged() } : {}),
      }),
    onMutate: () => setAttachmentErrors({}),
    onSuccess: () => {
      toast.success("Enviado a firma.");
    },
    onError: (e: Error) => {
      // El servidor valida los anexos antes de crear nada: se muestra el error en el anexo que corresponde.
      const perSpec = e instanceof ApiError ? attachmentErrorsFrom(e.body) : {};
      if (Object.keys(perSpec).length > 0) {
        setAttachmentErrors(perSpec);
        if (optionalSpecs.some((x) => perSpec[x.key])) setOptionalOpen(true);
        toast.error("Revisa los anexos marcados.");
      } else toast.error(e.message || "No se pudo enviar.");
    },
  });

  // Ya enviado: se deja ver cómo se guarda en la carpeta y se abre el documento.
  const reduce = useReducedMotion();
  const sentId = send.data?.documentId;
  useEffect(() => {
    if (!sentId) return;
    const t = setTimeout(() => router.push(`/documents/${sentId}` as never), reduce ? 0 : SENT_MS);
    return () => clearTimeout(t);
  }, [sentId, reduce, router]);

  // Dato con el foco: resalta su lugar en la hoja.
  const [activeKey, setActiveKey] = useState<string | null>(null);

  // Lo opcional va aparte y cerrado, salvo que un dato obligatorio dependa de él o que no haya nada más que llenar.
  const variables = format.flow.variables;
  const parents = new Set(variables.filter((v) => v.required && v.dependsOn).map((v) => v.dependsOn!.variable));
  const anyRequired = variables.some((v) => v.required) || specs.some((x) => effectiveMin(x) > 0);
  const inline = (v: FlowVariable) => v.required || parents.has(v.key) || !anyRequired;
  const mainVars = variables.filter(inline);
  const optionalVars = variables.filter((v) => !inline(v));
  const mainSpecs = specs.filter((x) => effectiveMin(x) > 0 || !anyRequired);
  const optionalSpecs = specs.filter((x) => !mainSpecs.includes(x));
  const [optionalOpen, setOptionalOpen] = useState(false);

  // Lo que falta, en el orden en que aparece: cada pendiente lleva a su renglón.
  const pending = [
    ...missing.map((v) => ({ target: `dato:${v.key}`, label: v.label || v.key })),
    ...missingPeople.map((s) => ({ target: `persona:${s.stepId}`, label: `Persona para ${s.label}` })),
    ...pendingSpecs.map((x) => {
      const n = attachmentStatus(x, att.counts[x.key] ?? 0).missing;
      return { target: `anexo:${x.key}`, label: n > 1 ? `${x.label} (faltan ${n})` : x.label };
    }),
  ];
  const total = variables.filter((v) => v.required).length + activeAsk.length + specs.filter((x) => effectiveMin(x) > 0).length;
  const pendingText = pending.length === 1 ? "Falta 1 dato" : `Faltan ${pending.length} datos`;

  const goTo = (target: string) => {
    if (optionalVars.some((v) => target === `dato:${v.key}`)) flushSync(() => setOptionalOpen(true));
    const row = Array.from(document.querySelectorAll<HTMLElement>("[data-target]")).find((el) => el.dataset.target === target);
    const control = row?.querySelector<HTMLElement>("input:checked, input:not([type=radio]), select, textarea, button");
    if (!row || !control) return;
    row.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    control.focus({ preventScroll: true });
  };

  const setValue = (key: string, val: string) =>
    setValues((s) => {
      const next = { ...s, [key]: val };
      // Una lista dependiente solo conserva su valor si sigue siendo una opción del nuevo valor de la que depende.
      for (const v of format.flow.variables) {
        if (v.dependsOn?.variable === key && next[v.key] && !optionsFor(v, next).includes(next[v.key]!)) next[v.key] = "";
      }
      return next;
    });

  const row = (v: FlowVariable) => (
    <VariableRow
      key={v.key}
      variable={v}
      options={optionsFor(v, values)}
      parentLabel={v.dependsOn ? (variables.find((x) => x.key === v.dependsOn!.variable)?.label ?? v.dependsOn.variable) : undefined}
      value={values[v.key] ?? ""}
      onChange={(val) => setValue(v.key, val)}
    />
  );
  const attachment = (x: (typeof specs)[number]) => <AttachmentRow key={x.key} spec={x} state={att} serverError={attachmentErrors[x.key]} />;

  const optionalNames = [...optionalVars.map((v) => v.label || v.key), ...optionalSpecs.map((x) => x.label)];
  const optionalFilled = [...optionalVars.map((v) => values[v.key] ?? ""), ...optionalSpecs.map((x) => ((att.counts[x.key] ?? 0) > 0 ? x.label : ""))].filter(Boolean);
  const steps =
    preview.data?.steps ?? format.flow.steps.map((s): ResolvedStep => ({ stepId: s.id, label: s.label, role: s.role, who: s.who, active: !s.when?.length }));

  return (
    <div className={LAYOUT}>
      <form
        noValidate
        aria-label={format.name}
        className={cardClass}
        onSubmit={(e) => {
          e.preventDefault();
          if (send.isPending || send.isSuccess || att.uploading) return;
          if (ready) send.mutate();
          else if (pending[0]) goTo(pending[0].target);
        }}
        onFocusCapture={(e) => setActiveKey((e.target as HTMLElement).closest<HTMLElement>("[data-field-key]")?.dataset.fieldKey ?? null)}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setActiveKey(null);
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <BackLink />
          {canEdit ? (
            <div className="flex items-center gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href={`/formatos/${format.id}/editar` as never}>
                  <Pencil /> Editar formato
                </Link>
              </Button>
              <DeleteFormatButton id={format.id} name={format.name} variant="outline" onDeleted={() => router.push("/formatos" as never)} />
            </div>
          ) : null}
        </div>
        <h1 className="mt-3 text-balance text-[clamp(1.75rem,4vw,2.5rem)] font-medium leading-[1.08] tracking-[-0.032em]">{format.name}</h1>
        {format.description ? <p className="mt-2.5 max-w-[65ch] text-[15px] leading-normal text-muted-foreground">{format.description}</p> : null}

        {total > 0 ? (
          <div className="mb-6 mt-5">
            <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[#e3e6e0]">
              <motion.div className="h-full origin-left rounded-full bg-primary" initial={{ scaleX: 0 }} animate={{ scaleX: (total - pending.length) / total }} transition={{ duration: 0.8, ease: EASE_OUT }} />
            </div>
            <div className="mt-3.5 flex min-h-11 flex-wrap items-center gap-2">
              <p role="status" className={cn("mr-1.5 text-[15px]", pending.length > 0 ? "text-muted-foreground" : "font-medium text-brand-green-ink")}>
                {pending.length > 0 ? pendingText : "Todo listo para enviarse"}
              </p>
              <AnimatePresence initial={false} mode="popLayout">
                {pending.slice(0, MAX_CHIPS).map((p) => (
                  <motion.button
                    key={p.target}
                    layout="position"
                    type="button"
                    onClick={() => goTo(p.target)}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.15 } }}
                    transition={{ duration: 0.35, ease: EASE_OUT }}
                    className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full bg-foreground/[0.06] px-4 py-2 text-left text-sm font-medium outline-none transition-colors hover:bg-foreground/[0.12] focus-visible:ring-2 focus-visible:ring-brand-green-ink"
                  >
                    <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-[#c2571f]" />
                    <span className="min-w-0 truncate">{p.label}</span>
                  </motion.button>
                ))}
              </AnimatePresence>
              {pending.length > MAX_CHIPS ? <span className="text-sm text-muted-foreground">y {pending.length - MAX_CHIPS} más</span> : null}
            </div>
          </div>
        ) : (
          <div className="h-6" />
        )}

        {mainVars.map(row)}
        <AskedPeople
          steps={steps}
          asked={asked}
          onAsk={(stepId, p) =>
            setAsked((a) => {
              const n = { ...a };
              if (p) n[stepId] = p;
              else delete n[stepId];
              return n;
            })
          }
        />
        {mainSpecs.map(attachment)}
        {variables.length === 0 && specs.length === 0 ? <p className="border-t border-[#e3e6e0] py-5 text-[15px] text-muted-foreground">Este formato no pide datos.</p> : null}

        {optionalNames.length > 0 ? (
          <Accordion
            title="Datos opcionales"
            summary={optionalFilled.length > 0 ? optionalFilled.join(", ") : optionalNames.join(", ")}
            open={optionalOpen}
            onOpenChange={setOptionalOpen}
          >
            {[...optionalVars.map(row), ...optionalSpecs.map(attachment)]}
          </Accordion>
        ) : null}

        <div aria-busy={preview.isFetching}>
          <RouteAccordion steps={steps} asked={asked} error={preview.isError ? (preview.error instanceof Error ? preview.error.message : "Intenta de nuevo.") : undefined} />
        </div>

        <div className="flex justify-end border-t border-[#e3e6e0] pt-6">
          <button
            type="submit"
            disabled={send.isPending || send.isSuccess || att.uploading}
            className={cn(CTA, !ready && !att.uploading && "bg-[#e3e6e0] text-foreground hover:bg-[#d6dad1]")}
          >
            {send.isSuccess ? "Enviado" : send.isPending ? "Enviando…" : att.uploading ? "Subiendo archivos…" : ready ? "Enviar a firma" : pendingText}
            <span aria-hidden className={cn(CTA_DOT, !ready && !att.uploading && "bg-background", send.isPending && "animate-pulse")}>
              <ArrowRight className="size-[17px]" />
            </span>
          </button>
        </div>
      </form>

      <aside aria-label="Documento" className="min-w-0 max-lg:-mx-3 max-lg:overflow-x-clip max-lg:px-3 lg:sticky lg:top-24 lg:self-start">
        <LivePreview
          format={format}
          values={values}
          activeKey={activeKey}
          onPick={(key) => goTo(`dato:${key}`)}
          progress={{
            total,
            done: total - pending.length,
            text: send.isSuccess ? "Enviado a firma" : send.isPending ? "Enviando…" : pending.length > 0 ? pendingText : "Todo listo",
            signers: (max) => <SignerDots steps={steps} asked={asked} max={max} ring="ring-[#2c312d]" className="flex" />,
            sent: send.isSuccess,
            sentNote: firstSignerNote(steps, asked),
          }}
        />
      </aside>
    </div>
  );
}
