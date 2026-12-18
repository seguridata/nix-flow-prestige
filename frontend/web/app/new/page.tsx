"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { Check, CircleDashed, FileText, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { RoutePanel, SentenceChip, SentenceRow, SortableSentenceList, type RouteStop } from "@/components/flow/sentence";
import { SignerAutocomplete } from "@/components/new/signer-autocomplete";
import { SignatureRecipe } from "@/components/new/signature-recipe";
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

const STEPS = ["Documento", "Firmantes", "Firmas", "Revisar"] as const;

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
  const [file, setFile] = useState<File | null>(null);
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
      <div className="mx-auto w-full max-w-5xl">
      <PageHeader
        back={{ href: "/inbox?ver=enviados", label: "Bandeja" }}
        title="Enviar documento a firma"
        description="Cuatro pasos: el documento, quién firma, cómo y una última revisión."
      />

      <div className="mb-10">
        <ol aria-label="Pasos para enviar" className="flex items-center gap-3">
          {STEPS.map((label, index) => (
            <li key={label} className="flex flex-1 items-center gap-3 last:flex-none" aria-current={index === step ? "step" : undefined}>
              <span
                aria-hidden
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  index <= step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                )}
              >
                {index + 1}
              </span>
              <span className={cn("text-sm font-medium", index === step ? "text-foreground" : "text-muted-foreground")}>
                {label}
                {index < step ? <span className="sr-only"> (completado)</span> : null}
              </span>
              {index < STEPS.length - 1 ? <span aria-hidden className="mx-1 h-px flex-1 bg-border" /> : null}
            </li>
          ))}
        </ol>
      </div>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <form
          className="mx-auto w-full max-w-2xl min-w-0 space-y-8 lg:mx-0"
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
          {step === 0 ? (
            <section aria-labelledby="paso-documento" className="space-y-6">
              <div>
                <h2 id="paso-documento" className="text-xl font-semibold">
                  ¿Qué documento vas a enviar a firmar?
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">Dale un título claro y adjunta el PDF.</p>
              </div>

              <Field label="Título del documento" htmlFor="title" error={form.formState.errors.title?.message}>
                <Input id="title" placeholder="Contrato de arrendamiento - Sucursal Polanco" aria-invalid={!!form.formState.errors.title} {...form.register("title")} />
              </Field>

              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">Archivo PDF</span>
                <label
                  htmlFor="pdf-upload"
                  className={cn(
                    "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center transition-colors focus-within:ring-2 focus-within:ring-ring",
                    file ? "border-foreground/40 bg-background" : "border-border bg-muted/40 hover:bg-muted",
                  )}
                >
                  {file ? <FileText className="size-6" strokeWidth={1.5} aria-hidden /> : <Upload className="size-6 text-muted-foreground" strokeWidth={1.5} aria-hidden />}
                  <span className="text-sm font-medium break-all">{file ? file.name : "Arrastra el PDF aquí o haz clic para elegirlo"}</span>
                  <span className="text-xs text-muted-foreground">{file ? "Haz clic para cambiarlo" : "Solo archivos .pdf"}</span>
                  <input id="pdf-upload" type="file" accept="application/pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                </label>
              </div>
            </section>
          ) : null}

          {step === 1 ? (
            <section aria-labelledby="paso-firmantes" className="space-y-6">
              <div>
                <h2 id="paso-firmantes" className="text-xl font-semibold">
                  ¿Quién debe firmar o revisar este documento?
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Lee el orden como una frase y toca cualquier recuadro para cambiarlo. Arrastra el número para cambiar el orden.
                </p>
              </div>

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
              <div>
                <h2 id="paso-opciones" className="text-xl font-semibold">
                  ¿Cómo se va a firmar?
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Arma las firmas en el orden en que se harán. El firmante verá una a la vez, nunca todas juntas.
                </p>
              </div>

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
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 id="lbl-firmas" className="text-base font-semibold">
                      Firmas
                    </h3>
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

                <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-background p-4">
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

              <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-4">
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
              <div>
                <h2 id="paso-revisar" className="text-xl font-semibold">
                  Revisa antes de enviar
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">Al enviar, cada participante recibe su enlace de firma.</p>
              </div>
              <SummaryList items={summary} onEdit={setStep} editable />
              {!summary.every((i) => i.done) ? (
                <p role="alert" className="flex items-start gap-2 text-sm">
                  <CircleDashed className="mt-0.5 size-4 shrink-0" aria-hidden /> Completa lo que está pendiente para poder enviar.
                </p>
              ) : null}
            </section>
          ) : null}

          <div className="flex items-center justify-between gap-3 border-t border-border pt-6">
            <Button type="button" variant="ghost" onClick={() => setStep((s) => Math.max(s - 1, 0))} disabled={step === 0}>
              Atrás
            </Button>
            {step < last ? (
              <Button type="button" onClick={goNext}>
                Continuar
              </Button>
            ) : (
              <Button type="submit" size="lg" disabled={submitting || !summary.every((i) => i.done)}>
                {submitting ? "Enviando…" : "Enviar a firmar"}
              </Button>
            )}
          </div>
        </form>

        {step < last ? (
          <aside aria-label="Resumen del envío" className="hidden lg:block">
            <div className="sticky top-20 rounded-2xl bg-secondary p-6 text-secondary-foreground">
              <h2 className="mb-4 text-lg font-semibold">Resumen</h2>
              <SummaryList items={summary} dark />
            </div>
          </aside>
        ) : (
          <RoutePanel stops={routeStops} className="lg:sticky lg:top-20 lg:self-start" />
        )}
      </div>
      </div>
    </AppShell>
  );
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
