"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, CircleDashed, FileText, Plus, Trash2, Upload } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { EASE_OUT } from "@/libs/motion";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { RoutePanel, SentenceChip, SentenceRow, SortableSentenceList, type RouteStop } from "@/components/flow/sentence";
import { SignerAutocomplete } from "@/components/new/signer-autocomplete";
import { SignatureRecipe } from "@/components/new/signature-recipe";
import { FirmasTable } from "@/components/new/firmas-table";
import { describeSequence, ruleProblem, sequentialConflict, type MethodRule } from "@/libs/method-rule";
import { cn } from "@/libs/utils";
import { createCase } from "@/services/cases-service";
import { createDocument } from "@/services/documents-service";
import { createEnvelopeTemplate, createSignatureRequest, fetchEnvelopeTemplates, fetchSigningCapabilities } from "@/services/signature-requests-service";
import { fetchColleagues } from "@/services/directory-service";
import {
  applyEnvelopeTemplate,
  draftToTemplateBody,
  describeSla,
  ENVELOPE_METHOD_OPTIONS,
  OTP_OPTIONS,
} from "@/libs/envelope-template";
import type { Colleague, OtpChannel, SignatureMethod } from "@/libs/types";
import { SlaInput } from "@/components/envelope/sla-input";
import { VerificationOptions } from "@/components/envelope/verification-options";

const signerSchema = z.object({
  name: z.string().min(2, "Nombre requerido"),
  email: z.string().email("Email inválido"),
  role: z.enum(["FIRMANTE", "REVISOR"]),
});

const formSchema = z.object({
  title: z.string().min(3, "Dale un título al documento"),
  sequential: z.boolean(),
  signers: z.array(signerSchema).min(1, "Agrega al menos un firmante"),
});

type FormValues = z.infer<typeof formSchema>;

const STEPS = ["Documento", "Quién firma", "Qué firma cada quien", "Revisar y enviar"] as const;

/** Una pregunta grande por pantalla; el PDF se queda a la izquierda. */
const QUESTIONS = [
  { id: "paso-documento", title: "¿Qué vas a enviar?", sub: "Dale un título claro y adjunta el PDF." },
  { id: "paso-firmantes", title: "¿Quién firma?", sub: "Lee el orden como una frase y toca cualquier recuadro para cambiarlo. Arrastra el número para cambiar el orden." },
  { id: "paso-opciones", title: "¿Qué firma cada quien?", sub: "Marca en la tabla qué firmas hace cada persona. Quien firma verá una a la vez." },
  { id: "paso-revisar", title: "¿Todo listo?", sub: "Al enviar, cada participante recibe su enlace de firma." },
] as const;

/** Color de cada persona en la hoja, en el orden en que firma. */
const PERSON_TONES = [
  "border-primary/60 bg-[#f1f7e4] [&_[data-dot]]:bg-primary [&_[data-dot]]:text-foreground",
  "border-[#8b7fd6]/60 bg-[#efedfb] [&_[data-dot]]:bg-[#8b7fd6] [&_[data-dot]]:text-white",
  "border-[#e0904a]/60 bg-[#fcefe4] [&_[data-dot]]:bg-[#e0904a] [&_[data-dot]]:text-white",
  "border-[#4a9fd6]/60 bg-[#e6f2fb] [&_[data-dot]]:bg-[#4a9fd6] [&_[data-dot]]:text-white",
];

export default function NewSignatureRequestPage() {
  return (
    <Suspense fallback={<div className="p-8">Preparando el envío…</div>}>
      <NewSignatureRequest />
    </Suspense>
  );
}

function NewSignatureRequest() {
  const router = useRouter();
  const presetTemplate = useSearchParams().get("plantilla");
  const presetApplied = useRef(false);
  const [step, setStep] = useState(0);
  const reduce = useReducedMotion();
  const [file, setFile] = useState<File | null>(null);
  // Vista previa del PDF a la izquierda: un enlace local que se libera al cambiar de archivo.
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const pickFile = (next: File | null) => {
    setFile(next);
    setFileUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return next ? URL.createObjectURL(next) : null;
    });
  };
  const [requirePasskey, setRequirePasskey] = useState(false);
  const [otpChannel, setOtpChannel] = useState<OtpChannel>("NONE");
  const [requireIdScan, setRequireIdScan] = useState(false);
  const [slaHours, setSlaHours] = useState(72);
  const [templateId, setTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // ADR-009 — firmas en orden por firmante: la misma receta para todos o una por participante (por id de fila).
  const [sameRule, setSameRule] = useState(true);
  const [sharedRule, setSharedRule] = useState<MethodRule>([["DIGITAL"]]);
  const [signerRules, setSignerRules] = useState<Record<string, MethodRule>>({});

  const templatesQuery = useQuery({ queryKey: ["envelope-templates"], queryFn: fetchEnvelopeTemplates });
  const templates = templatesQuery.data ?? [];

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: "",
      sequential: true,
      signers: [{ name: "", email: "", role: "FIRMANTE" }],
    },
  });

  const { fields, append, remove, move } = useFieldArray({ control: form.control, name: "signers" });

  // Directorio del tenant para autocompletar firmantes. Degrada en silencio:
  // si falla, los inputs siguen siendo texto libre.
  const colleaguesQuery = useQuery({ queryKey: ["colleagues"], queryFn: fetchColleagues });
  // Solo se ofrecen los tipos de firma con proveedor configurado (p. ej. la biométrica sin Verificamex no aparece).
  const capsQuery = useQuery({ queryKey: ["signing-capabilities"], queryFn: fetchSigningCapabilities });
  const available: SignatureMethod[] = ENVELOPE_METHOD_OPTIONS.map((o) => o.value).filter(
    (m) => !capsQuery.data || capsQuery.data.some((c) => c.method === m && c.configured),
  );
  const colleagues: Colleague[] = colleaguesQuery.data ?? [];

  const pickInto = (index: number) => (c: Colleague) => {
    form.setValue(`signers.${index}.name`, c.name ?? "", { shouldValidate: true, shouldDirty: true });
    form.setValue(`signers.${index}.email`, c.email ?? "", { shouldValidate: true, shouldDirty: true });
  };

  const ruleOf = (fieldId: string | undefined): MethodRule =>
    (sameRule ? sharedRule : (signerRules[fieldId ?? ""] ?? sharedRule)).filter((step) => step.length > 0);
  // Tipos autorizados en la solicitud = todos los que aparecen en alguna receta.
  const methods: SignatureMethod[] = ENVELOPE_METHOD_OPTIONS.map((o) => o.value).filter((m) =>
    (sameRule ? [sharedRule] : fields.map((f) => signerRules[f.id] ?? sharedRule)).some((rule) => rule.some((step) => step.includes(m))),
  );

  // Desde Plantillas, «Usar» llega con ?plantilla=<id>: se aplica una sola vez cuando carga la lista.
  useEffect(() => {
    if (!presetTemplate || presetApplied.current || templates.length === 0) return;
    presetApplied.current = true;
    if (templates.some((t) => t.id === presetTemplate)) onPickTemplate(presetTemplate);
  });

  function onPickTemplate(id: string) {
    setTemplateId(id);
    const template = templates.find((item) => item.id === id);
    if (!template) return;
    const draft = applyEnvelopeTemplate(template);
    // La plantilla guarda tipos autorizados: una sola firma en la que el firmante elige uno.
    setSameRule(true);
    setSharedRule(draft.methods.length ? [draft.methods] : [["DIGITAL"]]);
    setRequirePasskey(draft.requirePasskey);
    setOtpChannel(draft.otpChannel);
    setRequireIdScan(draft.requireIdScan);
    setSlaHours(draft.slaHours);
    form.setValue("sequential", draft.sequential);
  }

  async function saveTemplate() {
    const name = templateName.trim();
    if (name.length < 1) {
      toast.error("Ponle un nombre a la plantilla.");
      return;
    }
    if (methods.length === 0) {
      toast.error("Elige al menos un tipo de firma antes de guardar la plantilla.");
      return;
    }
    setSavingTemplate(true);
    try {
      const created = await createEnvelopeTemplate(
        draftToTemplateBody(name, {
          methods,
          sequential: form.getValues("sequential"),
          otpChannel,
          requireIdScan,
          requirePasskey,
          slaHours,
        }),
      );
      setTemplateId(created.id);
      setTemplateName("");
      await templatesQuery.refetch();
      toast.success("Plantilla guardada. El próximo envío puede partir de ella.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo guardar la plantilla.");
    } finally {
      setSavingTemplate(false);
    }
  }

  async function goNext() {
    if (step === 0) {
      const valid = await form.trigger("title");
      if (!valid) return;
      if (!file) {
        toast.error("Adjunta el PDF que se va a firmar.");
        return;
      }
    }
    if (step === 1) {
      const valid = await form.trigger("signers");
      if (!valid) return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function onSubmit(values: FormValues) {
    if (!file) {
      toast.error("Adjunta el PDF que se va a firmar.");
      return;
    }
    const rulesFor = values.signers.map((_, i) => ruleOf(fields[i]?.id));
    if (methods.length === 0 || rulesFor.some((r) => r.length === 0)) {
      toast.error("Elige el tipo de firma de cada firmante.");
      return;
    }
    const problem = rulesFor.map(ruleProblem).find(Boolean);
    if (problem) {
      toast.error(problem);
      return;
    }
    const conflict = values.sequential ? sequentialConflict(rulesFor) : null;
    if (conflict !== null) {
      toast.error(
        `${values.signers[conflict]?.name || "Un participante"} debe firmar con autógrafa después de una firma digital obligatoria; la autógrafa la invalidaría. Cambia el orden o la regla.`,
      );
      return;
    }

    setSubmitting(true);
    try {
      const kase = await createCase({ title: values.title });
      const document = await createDocument({ caseId: kase.id, file });
      await createSignatureRequest({
        documentId: document.id,
        templateId: templateId || undefined,
        methods,
        order: values.sequential ? "SECUENCIAL" : "PARALELO",
        slaHours,
        requirePasskey,
        otpChannel,
        requireIdScan,
        ...(sameRule && rulesFor[0] ? { signerRule: rulesFor[0] } : {}),
        signers: values.signers.map((s, i) => ({
          signerId: s.email,
          name: s.name,
          email: s.email,
          role: s.role,
          ...(!sameRule && rulesFor[i] ? { methods: rulesFor[i] } : {}),
        })),
      });

      toast.success("Solicitud de firma enviada.");
      router.push(`/documents/${document.id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo enviar la solicitud.");
    } finally {
      setSubmitting(false);
    }
  }

  const title = form.watch("title");
  const sequential = form.watch("sequential");
  const watchedSigners = form.watch("signers");
  const namedSigners = (watchedSigners ?? []).filter((s) => s?.email?.trim()).length;
  const last = STEPS.length - 1;

  const summary: SummaryItem[] = [
    {
      label: "Documento",
      step: 0,
      done: title.trim().length >= 3 && !!file,
      value: title.trim() ? title.trim() : "Sin título",
      detail: file ? file.name : "Falta adjuntar el PDF",
    },
    {
      label: "Firmantes",
      step: 1,
      done: namedSigners > 0,
      value: `${fields.length} ${fields.length === 1 ? "participante" : "participantes"} · ${sequential ? "uno por uno, en orden" : "todos a la vez"}`,
      detail: namedSigners === 0 ? "Falta el correo del primer firmante" : undefined,
    },
    {
      label: "Cómo firma cada quien",
      step: 2,
      done: methods.length > 0 && fields.every((f) => ruleOf(f.id).length > 0),
      value: sameRule
        ? `Todos: ${describeSequence(ruleOf(undefined))}`
        : fields
            .map((f, i) => `${watchedSigners?.[i]?.name?.trim() || `Participante ${i + 1}`}: ${describeSequence(ruleOf(f.id))}`)
            .join(" · "),
      detail: methods.length === 0 ? "Elige al menos un tipo de firma" : undefined,
    },
    {
      label: "Verificación y plazo",
      step: 2,
      done: true,
      value: `${OTP_OPTIONS.find((o) => o.value === otpChannel)?.label ?? ""}${requireIdScan ? " · foto de INE" : ""}${requirePasskey ? " · con passkey" : ""} · ${describeSla(slaHours)}`,
    },
  ];

  const sheetPeople = (watchedSigners ?? []).map((signer) => signer?.name?.trim() || signer?.email?.trim() || "");

  const routeStops: RouteStop[] = [
    { title: "Subes el documento", sub: file ? file.name : title.trim() || undefined },
    ...(watchedSigners ?? []).map((signer, i) => ({
      title: signer?.name?.trim() || signer?.email?.trim() || `Participante ${i + 1}`,
      sub: `${signer?.role === "REVISOR" ? "Revisa" : "Firma"}${!sequential && fields.length > 1 ? " al mismo tiempo que los demás" : ""}`,
    })),
    { title: "Se guarda el expediente", sub: "Queda el registro de quién firmó y cuándo" },
  ];

  return (
    <AppShell title="Enviar documento">
      <div className="mx-auto w-full max-w-[1400px]">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-[1.75rem] font-medium tracking-[-0.025em]">Enviar a firma</h1>
          <StepBar step={step} onGo={setStep} />
        </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-10">
        <PdfSheet file={file} url={fileUrl} people={sheetPeople} className="order-2" />

        <div className="order-1 min-w-0">
        {file ? (
          <p className="mt-5 inline-flex max-w-full items-center gap-1.5 rounded-full bg-[#eaf5d0] px-3 py-1 text-xs font-medium text-brand-green-ink">
            <Check className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{file.name}</span>
          </p>
        ) : null}

        <form
          className="mt-5 w-full min-w-0 space-y-8"
          onSubmit={(e) => {
            // Enter en un paso intermedio avanza; solo el último paso envía.
            if (step < last) {
              e.preventDefault();
              void goNext();
              return;
            }
            void form.handleSubmit(onSubmit)(e);
          }}
        >
          <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={reduce ? false : { opacity: 0, x: 18 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduce ? undefined : { opacity: 0, x: -18 }}
            transition={{ duration: 0.32, ease: EASE_OUT }}
          >
          {step === 0 ? (
            <section aria-labelledby="paso-documento" className="space-y-6">
              <QuestionHead n={0} />

              <Field label="Título del documento" htmlFor="title" error={form.formState.errors.title?.message}>
                <Input id="title" placeholder="Contrato de arrendamiento - Sucursal Polanco" aria-invalid={!!form.formState.errors.title} {...form.register("title")} />
              </Field>

              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">Archivo PDF</span>
                <label
                  htmlFor="pdf-upload"
                  className={cn(
                    "flex cursor-pointer flex-col items-center gap-2 rounded-[1.25rem] border border-dashed px-6 py-12 text-center transition-colors focus-within:ring-2 focus-within:ring-ring",
                    file ? "border-foreground/40 bg-background" : "border-border bg-muted/40 hover:bg-muted",
                  )}
                >
                  {file ? <FileText className="size-6" strokeWidth={1.5} aria-hidden /> : <Upload className="size-6 text-muted-foreground" strokeWidth={1.5} aria-hidden />}
                  <span className="text-sm font-medium break-all">{file ? file.name : "Arrastra el PDF aquí o haz clic para elegirlo"}</span>
                  <span className="text-xs text-muted-foreground">{file ? "Haz clic para cambiarlo" : "Solo archivos .pdf"}</span>
                  <input id="pdf-upload" type="file" accept="application/pdf" className="sr-only" onChange={(e) => pickFile(e.target.files?.[0] ?? null)} />
                </label>
              </div>
            </section>
          ) : null}

          {step === 1 ? (
            <section aria-labelledby="paso-firmantes" className="space-y-6">
              <QuestionHead n={1} />

              <p className="rounded-2xl border border-border bg-muted/60 p-4 text-base leading-[2.25] sm:p-5 sm:text-lg">
                Firman{" "}
                <SentenceChip label={sequential ? "uno tras otro" : "todos a la vez"} title="Orden de firma">
                  <Select
                    aria-label="Orden de firma"
                    value={sequential ? "seq" : "par"}
                    onChange={(event) => form.setValue("sequential", event.target.value === "seq")}
                  >
                    <option value="seq">Uno tras otro, en el orden de abajo</option>
                    <option value="par">Todos a la vez</option>
                  </Select>
                  <p className="text-sm text-muted-foreground">
                    {sequential ? "Cada persona recibe el documento cuando la anterior termina." : "Todos reciben el documento al mismo tiempo."}
                  </p>
                </SentenceChip>
                .
              </p>

              <SortableSentenceList ids={fields.map((f) => f.id)} onReorder={move} itemLabel="Participante">
                {fields.map((field, index) => {
                  const signer = watchedSigners?.[index];
                  const role = signer?.role ?? "FIRMANTE";
                  const personLabel = signer?.name?.trim() || signer?.email?.trim() || "Elige a la persona";
                  const prefix =
                    fields.length === 1
                      ? "Solo"
                      : !sequential
                        ? "Al mismo tiempo"
                        : index === 0
                          ? "Primero"
                          : index === fields.length - 1
                            ? "Por último"
                            : "Después";
                  const rowErrors = form.formState.errors.signers?.[index];
                  const rowError = [rowErrors?.name?.message, rowErrors?.email?.message].filter(Boolean).join(" · ");
                  return (
                    <SentenceRow
                      key={field.id}
                      sortableId={field.id}
                      dragLabel="al participante"
                      n={index + 1}
                      actions={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-11"
                          onClick={() => remove(index)}
                          disabled={fields.length === 1}
                          aria-label={`Quitar al participante ${index + 1}`}
                        >
                          <Trash2 />
                        </Button>
                      }
                    >
                      {prefix}{" "}
                      <SentenceChip label={role === "REVISOR" ? "revisa" : "firma"} title={`Papel del participante ${index + 1}`}>
                        <Select id={`role-${index}`} aria-label={`Papel del participante ${index + 1}`} {...form.register(`signers.${index}.role`)}>
                          <option value="FIRMANTE">Firmante</option>
                          <option value="REVISOR">Revisor</option>
                        </Select>
                      </SentenceChip>{" "}
                      <SentenceChip label={personLabel} title={`Participante ${index + 1}`}>
                        <Field label="Nombre" error={rowErrors?.name?.message}>
                          <SignerAutocomplete
                            register={form.register(`signers.${index}.name`)}
                            value={form.watch(`signers.${index}.name`) ?? ""}
                            colleagues={colleagues}
                            onPick={pickInto(index)}
                            placeholder="María González"
                            aria-label="Nombre del firmante"
                          />
                        </Field>
                        <Field label="Correo" error={rowErrors?.email?.message}>
                          <SignerAutocomplete
                            register={form.register(`signers.${index}.email`)}
                            value={form.watch(`signers.${index}.email`) ?? ""}
                            colleagues={colleagues}
                            onPick={pickInto(index)}
                            placeholder="maria@empresa.com"
                            aria-label="Correo del firmante"
                          />
                        </Field>
                      </SentenceChip>
                      .
                      {rowError ? (
                        <span role="alert" className="block text-sm leading-normal text-destructive">
                          {rowError}. Toca el recuadro de la persona para corregirlo.
                        </span>
                      ) : null}
                    </SentenceRow>
                  );
                })}
              </SortableSentenceList>
              {form.formState.errors.signers?.message ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.signers.message}
                </p>
              ) : null}

              <Button type="button" variant="outline" onClick={() => append({ name: "", email: "", role: "FIRMANTE" })}>
                <Plus /> Y después, otra persona
              </Button>
            </section>
          ) : null}

          {step === 2 ? (
            <section aria-labelledby="paso-opciones" className="space-y-8">
              <QuestionHead n={2} />

              {templates.length ? (
                <Field
                  label="Partir de una plantilla"
                  htmlFor="template"
                  optional
                  hint="Rellena tipos de firma, orden, verificación y plazo. Lo que cambies aquí se envía tal cual."
                >
                  <Select id="template" value={templateId} onChange={(event) => onPickTemplate(event.target.value)}>
                    <option value="">Sin plantilla</option>
                    {templates.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}

              <section aria-labelledby="lbl-firmas" className="space-y-4">
                <div>
                  <h3 id="lbl-firmas" className="text-base font-semibold">
                    Firmas de cada persona
                  </h3>
                  <p className="text-sm text-muted-foreground">Marca los tipos de firma que hará cada quien. Firmará en el orden en que los marques.</p>
                </div>
                <FirmasTable
                  methods={available}
                  rows={fields.map((f, i) => ({
                    id: f.id,
                    name: watchedSigners?.[i]?.name?.trim() || watchedSigners?.[i]?.email?.trim() || `Participante ${i + 1}`,
                    role: watchedSigners?.[i]?.role ?? "FIRMANTE",
                    rule: ruleOf(f.id),
                  }))}
                  onChange={(id, rule) => {
                    if (sameRule) {
                      // Al tocar la tabla cada persona queda con su propia receta, partiendo de la común.
                      setSignerRules({ ...Object.fromEntries(fields.map((f) => [f.id, sharedRule])), [id]: rule });
                      setSameRule(false);
                      return;
                    }
                    setSignerRules((prev) => ({ ...prev, [id]: rule }));
                  }}
                />
                <details className="group/adv rounded-[1.25rem] bg-foreground/[0.03] px-5 py-4">
                  <summary className="cursor-pointer list-none text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    Ajustar el orden o dar a elegir entre dos tipos
                  </summary>
              <div className="space-y-4 pt-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold">Orden y alternativas</h3>
                    <p className="text-sm text-muted-foreground">
                      {fields.length > 1 ? "¿Todos firman igual?" : "Qué hará el firmante, en orden."}
                    </p>
                  </div>
                  {fields.length > 1 ? (
                    <div role="radiogroup" aria-label="Firmas por persona" className="inline-flex rounded-lg bg-muted p-1">
                      {[
                        { same: true, label: "Todos igual" },
                        { same: false, label: "Distinto por persona" },
                      ].map((o) => (
                        <button
                          key={o.label}
                          type="button"
                          role="radio"
                          aria-checked={sameRule === o.same}
                          onClick={() => {
                            if (!o.same && sameRule) {
                              // Cada persona parte de la receta común.
                              setSignerRules(Object.fromEntries(fields.map((f) => [f.id, signerRules[f.id] ?? sharedRule])));
                            }
                            setSameRule(o.same);
                          }}
                          className={cn(
                            "rounded-md px-3 py-1.5 text-sm font-medium outline-none transition-[background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring",
                            sameRule === o.same ? "bg-background shadow-[0_1px_2px_rgba(25,25,25,0.12)]" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {sameRule ? (
                  <SignatureRecipe label="todos los firmantes" available={available} value={sharedRule} onChange={setSharedRule} />
                ) : (
                  <ul className="space-y-6">
                    {fields.map((f, i) => {
                      const who = watchedSigners?.[i]?.name?.trim() || watchedSigners?.[i]?.email?.trim() || `Participante ${i + 1}`;
                      const others = fields.filter((o) => o.id !== f.id).flatMap((o) => (signerRules[o.id] ?? sharedRule).flat());
                      return (
                        <li key={f.id} className="space-y-2">
                          <p className="flex items-center gap-2 text-sm font-semibold">
                            <span aria-hidden className="flex size-6 items-center justify-center rounded-full bg-muted text-xs">
                              {i + 1}
                            </span>
                            {who}
                          </p>
                          <SignatureRecipe
                            label={who}
                            available={available}
                            value={signerRules[f.id] ?? sharedRule}
                            usedElsewhere={others}
                            onChange={(rule) => setSignerRules((prev) => ({ ...prev, [f.id]: rule }))}
                          />
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
                </details>
              </section>

              <section aria-labelledby="lbl-verificacion" className="space-y-4 border-t border-border pt-8">
                <div>
                  <h3 id="lbl-verificacion" className="text-base font-semibold">
                    Verificación antes de firmar <span className="font-normal text-muted-foreground">(opcional)</span>
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    Se pide una vez, antes de la primera firma. La biometría no va aquí: es un tipo de firma.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-[1.25rem] bg-background p-4 shadow-card">
                  <div>
                    <p id="lbl-passkey" className="text-sm font-medium">
                      Passkey
                    </p>
                    <p className="text-sm text-muted-foreground">El firmante confirma que es él con la huella, el rostro o el PIN de su dispositivo.</p>
                  </div>
                  <Switch aria-labelledby="lbl-passkey" checked={requirePasskey} onCheckedChange={setRequirePasskey} />
                </div>

                <VerificationOptions
                  otpChannel={otpChannel}
                  onOtpChannel={setOtpChannel}
                  requireIdScan={requireIdScan}
                  onRequireIdScan={setRequireIdScan}
                />
              </section>

              <Field label="Plazo para firmar" htmlFor="sla" hint="En horas o en días, hasta 365 días.">
                <SlaInput id="sla" hours={slaHours} onChange={setSlaHours} />
              </Field>

              <div className="space-y-3 rounded-[1.25rem] bg-foreground/[0.04] p-5">
                <Field label="Guardar esta configuración como plantilla" htmlFor="template-name" optional hint="La próxima vez podrás partir de ella.">
                  <Input id="template-name" placeholder="Nombre de la plantilla" value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
                </Field>
                <Button type="button" variant="outline" disabled={savingTemplate} onClick={saveTemplate}>
                  {savingTemplate ? "Guardando…" : "Guardar plantilla"}
                </Button>
              </div>
            </section>
          ) : null}

          {step === last ? (
            <section aria-labelledby="paso-revisar" className="space-y-6">
              <QuestionHead n={3} />
              <SummaryList items={summary} onEdit={setStep} editable />
              {!summary.every((i) => i.done) ? (
                <p role="alert" className="flex items-start gap-2 text-sm">
                  <CircleDashed className="mt-0.5 size-4 shrink-0" aria-hidden /> Completa lo que está pendiente para poder enviar.
                </p>
              ) : null}
            </section>
          ) : null}

          </motion.div>
          </AnimatePresence>

          {step === last ? <RoutePanel stops={routeStops} /> : null}

          <div className="flex flex-wrap items-center gap-x-5 gap-y-3 pt-2">
            {step < last ? (
              <button type="button" onClick={goNext} className={CTA}>
                Continuar
                <span aria-hidden className={CTA_DOT}>
                  <ArrowRight className="size-4" />
                </span>
              </button>
            ) : (
              <button type="submit" disabled={submitting || !summary.every((i) => i.done)} className={CTA}>
                {submitting ? "Enviando…" : "Enviar a firmar"}
                <span aria-hidden className={CTA_DOT}>
                  <ArrowRight className="size-4" />
                </span>
              </button>
            )}
            {step > 0 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(s - 1, 0))}
                className="text-sm font-medium text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
              >
                Atrás
              </button>
            ) : null}
            {step < last ? <span className="ml-auto hidden text-sm text-muted-foreground sm:block">Enter para seguir</span> : null}
          </div>
        </form>
        </div>
      </div>
      </div>
    </AppShell>
  );
}

const CTA =
  "group/cta inline-flex h-12 items-center gap-3 rounded-full bg-foreground pl-5 pr-1.5 text-[15px] font-medium text-background transition-transform active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40";
const CTA_DOT =
  "flex size-9 items-center justify-center rounded-full bg-primary text-foreground transition-transform duration-300 group-hover/cta:translate-x-0.5";

/** Barra carbón con los cuatro pasos: los hechos se pueden volver a abrir; el actual va en verde. */
function StepBar({ step, onGo }: { step: number; onGo: (n: number) => void }) {
  const reduce = useReducedMotion();
  return (
    <nav aria-label="Pasos para enviar" className="max-w-full overflow-x-auto">
      <ol className="flex w-max items-center gap-1 rounded-full bg-foreground p-1.5">
        {STEPS.map((label, i) => {
          const state = i < step ? "done" : i === step ? "now" : "todo";
          return (
            <li key={label} className="relative">
              {state === "now" ? (
                <motion.span
                  layoutId="envio-paso"
                  aria-hidden
                  className="absolute inset-0 rounded-full bg-primary"
                  transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 380, damping: 32 }}
                />
              ) : null}
              <button
                type="button"
                disabled={state !== "done"}
                onClick={() => onGo(i)}
                aria-current={state === "now" ? "step" : undefined}
                className={cn(
                  "relative flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary",
                  state === "now" && "text-foreground",
                  state === "done" && "text-background hover:text-primary",
                  state === "todo" && "text-background/45",
                )}
              >
                {state === "done" ? <Check className="size-3.5" strokeWidth={2.6} aria-hidden /> : <span className="text-xs opacity-70">{i + 1}</span>}
                <span className={cn(state !== "now" && "hidden md:inline")}>{label}</span>
                {state === "done" ? <span className="sr-only">(completado, volver a abrir)</span> : null}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** La pregunta del paso, en grande. */
function QuestionHead({ n }: { n: number }) {
  const q = QUESTIONS[n]!;
  return (
    <div className="mb-7">
      <p className="text-sm font-medium text-brand-green-ink">
        Paso {n + 1} de {QUESTIONS.length}
      </p>
      <h2 id={q.id} className="mt-2 text-[clamp(2rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.035em]">
        {q.title}
      </h2>
      <p className="mt-3 max-w-[56ch] text-[15px] leading-relaxed text-muted-foreground">{q.sub}</p>
    </div>
  );
}

/** El PDF fijo a un lado mientras se responde; abajo, quién firma, con su color. */
function PdfSheet({ file, url, people, className }: { file: File | null; url: string | null; people: string[]; className?: string }) {
  // Cada persona conserva su color por su lugar en el orden, aunque otra aún no tenga nombre.
  const named = people.map((who, i) => ({ who, i })).filter((p) => p.who);
  return (
    <aside aria-label="Documento" className={cn("lg:sticky lg:top-24 lg:self-start", className)}>
      <div className="rounded-[1.75rem] bg-foreground/[0.04] p-1.5">
        <div className="overflow-hidden rounded-[calc(1.75rem-0.375rem)] bg-background shadow-card">
          <div className="flex items-center justify-between gap-3 px-5 py-3.5 text-sm">
            <span className="truncate text-muted-foreground">{file ? file.name : "Tu documento"}</span>
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </div>
          {url ? (
            <object data={url} type="application/pdf" aria-label={`Vista previa de ${file?.name ?? "el documento"}`} className="block h-[40vh] w-full bg-muted lg:h-[58vh]">
              <p className="p-5 text-sm text-muted-foreground">Tu navegador no muestra el PDF aquí, pero ya está adjunto.</p>
            </object>
          ) : (
            <div className="flex h-[24vh] flex-col items-center justify-center gap-3 bg-foreground/[0.02] px-6 text-center lg:h-[58vh]">
              <span className="flex size-12 items-center justify-center rounded-full bg-background shadow-card">
                <Upload className="size-5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="max-w-[28ch] text-sm text-muted-foreground">Aquí verás el PDF en cuanto lo adjuntes.</p>
            </div>
          )}
          {named.length ? (
            <div className="space-y-2.5 px-5 py-4">
              <p className="text-xs text-muted-foreground">Quién firma este documento</p>
              <ul className="flex flex-wrap gap-2">
                <AnimatePresence initial={false}>
                  {named.map(({ who, i }) => (
                    <motion.li
                      key={`${i}-${who}`}
                      layout
                      initial={{ opacity: 0, scale: 0.92 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.92 }}
                      transition={{ duration: 0.25, ease: EASE_OUT }}
                      className={cn("inline-flex h-9 items-center gap-2 rounded-xl border pl-1.5 pr-3 text-sm font-medium", PERSON_TONES[i % PERSON_TONES.length])}
                    >
                      <span data-dot className="flex size-6 items-center justify-center rounded-full text-[10px] font-semibold">
                        {initialsOf(who)}
                      </span>
                      Firma de {who.split(/\s+/)[0]}
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function initialsOf(text: string) {
  const parts = text.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toLocaleUpperCase("es-MX") || "?";
}

interface SummaryItem {
  label: string;
  step: number;
  done: boolean;
  value: string;
  detail?: string;
}

/** Lista de lo que se enviará. Cada línea dice si está lista con icono y texto, no solo con color. */
function SummaryList({
  items,
  onEdit,
  editable = false,
  dark = false,
}: {
  items: SummaryItem[];
  onEdit?: (step: number) => void;
  editable?: boolean;
  /** Sobre la tarjeta carbón del resumen lateral. */
  dark?: boolean;
}) {
  return (
    <dl className={cn(dark ? "divide-y divide-white/15" : "divide-y divide-border rounded-lg border border-border bg-background")}>
      {items.map((item) => (
        <div key={item.label} className={cn("flex items-start justify-between gap-3 py-3", dark ? "first:pt-0 last:pb-0" : "px-4")}>
          <div className="min-w-0">
            <dt className={cn("text-sm", dark ? "text-white/60" : "text-muted-foreground")}>{item.label}</dt>
            <dd className={cn("mt-0.5 text-sm font-medium break-words", dark && "text-white")}>{item.value}</dd>
            {item.detail ? (
              <dd className={cn("mt-0.5 flex items-center gap-1.5 text-sm", dark ? "text-white/70" : "text-muted-foreground")}>
                {item.done ? <Check className={cn("size-4", dark && "text-primary")} aria-hidden /> : <CircleDashed className="size-4" aria-hidden />}
                {item.detail}
              </dd>
            ) : null}
          </div>
          {editable && onEdit ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => onEdit(item.step)} aria-label={`Cambiar ${item.label.toLowerCase()}`}>
              Cambiar
            </Button>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
