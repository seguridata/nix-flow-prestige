"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, FileText, Plus, Upload } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";

import { SlaInput } from "@/components/envelope/sla-input";
import { SortableSentenceList } from "@/components/flow/sentence";
import { AppShell } from "@/components/layout/app-shell";
import { envioSchema, type EnvioValues } from "@/components/new/envio-form";
import { Accordion, control, ControlInput, ControlSelect, FichaRow, PersonDot, Segmented, SwapText, ToggleControl } from "@/components/new/ficha";
import { FirmasTable } from "@/components/new/firmas-table";
import { PersonRow } from "@/components/new/person-row";
import { SignatureRecipe } from "@/components/new/signature-recipe";
import { applyEnvelopeTemplate, describeSla, draftToTemplateBody, ENVELOPE_METHOD_OPTIONS, OTP_OPTIONS } from "@/libs/envelope-template";
import { describeSequence, ruleProblem, sequentialConflict, type MethodRule } from "@/libs/method-rule";
import { EASE_OUT } from "@/libs/motion";
import type { Colleague, OtpChannel, SignatureMethod } from "@/libs/types";
import { cn } from "@/libs/utils";
import { createCase } from "@/services/cases-service";
import { fetchColleagues } from "@/services/directory-service";
import { createDocument } from "@/services/documents-service";
import { createEnvelopeTemplate, createSignatureRequest, fetchEnvelopeTemplates, fetchSigningCapabilities } from "@/services/signature-requests-service";

// pdfjs solo existe en el navegador y pesa: se carga cuando ya hay un PDF que mostrar.
const PdfPreview = dynamic(() => import("@/components/new/pdf-preview"), { ssr: false });

const STEPS = ["Documento", "Quién firma", "Cómo firma", "Revisar y enviar"] as const;
const LAST = STEPS.length - 1;

const ORDER_OPTIONS = [
  { value: "seq", label: "Uno tras otro" },
  { value: "par", label: "Todos a la vez" },
] as const;
const RULE_OPTIONS = [
  { value: "same", label: "Todos igual" },
  { value: "each", label: "Distinto por persona" },
] as const;
const OTP_SEGMENTS = OTP_OPTIONS.map((o) => ({ value: o.value, label: o.value === "EMAIL" ? "Por correo" : o.label }));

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
  // Sentido del cambio de paso: adelante entra por la derecha, atrás por la izquierda.
  const [direction, setDirection] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [fileMissing, setFileMissing] = useState(false);
  const [pages, setPages] = useState(0);
  const onPages = useCallback((n: number) => setPages(n), []);
  const pickFile = (next: File | null | undefined) => {
    if (!next) return;
    if (next.type !== "application/pdf" && !/\.pdf$/i.test(next.name)) {
      toast.error("El archivo tiene que ser un PDF.");
      return;
    }
    setPages(0);
    setFileMissing(false);
    setFile(next);
  };
  // Un doble clic en «Continuar» caería sobre «Enviar a firmar»: recién llegado al último paso no se envía.
  const arrivedAt = useRef(0);
  const [openPerson, setOpenPerson] = useState<number | null>(null);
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

  const form = useForm<EnvioValues>({
    resolver: zodResolver(envioSchema),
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

  /** Lo que impide firmar así (o null): se revisa al salir del paso 3 y otra vez al enviar. */
  function signingProblem(values: EnvioValues): string | null {
    const rules = values.signers.map((_, i) => ruleOf(fields[i]?.id));
    if (methods.length === 0 || rules.some((r) => r.length === 0)) return "Marca al menos una firma para cada persona.";
    const problem = rules.map(ruleProblem).find(Boolean);
    if (problem) return problem;
    const conflict = values.sequential ? sequentialConflict(rules) : null;
    if (conflict === null) return null;
    return `${values.signers[conflict]?.name || "Una persona"} debe firmar con autógrafa después de una firma digital obligatoria; la autógrafa la invalidaría. Cambia el orden o las firmas.`;
  }

  function goTo(next: number) {
    arrivedAt.current = Date.now();
    setDirection(next > step ? 1 : -1);
    setOpenPerson(null);
    setStep(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function goNext() {
    if (step === 0) {
      const valid = await form.trigger("title");
      setFileMissing(!file);
      if (!valid || !file) return;
    }
    if (step === 1 && !(await form.trigger("signers"))) return;
    if (step === 2) {
      const problem = signingProblem(form.getValues());
      if (problem) {
        toast.error(problem);
        return;
      }
    }
    goTo(Math.min(step + 1, LAST));
  }

  async function onSubmit(values: EnvioValues) {
    if (!file) {
      setFileMissing(true);
      goTo(0);
      return;
    }
    const problem = signingProblem(values);
    if (problem) {
      toast.error(problem);
      return;
    }
    const rulesFor = values.signers.map((_, i) => ruleOf(fields[i]?.id));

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

  const title = form.watch("title").trim();
  const sequential = form.watch("sequential");
  const signers = form.watch("signers") ?? [];
  const nameOf = (i: number) => signers[i]?.name?.trim() || signers[i]?.email?.trim() || `Persona ${i + 1}`;
  const firstNameOf = (i: number) => nameOf(i).split(/\s+/)[0];
  const whenOf = (i: number) => {
    if (fields.length === 1) return "Solo una persona";
    if (!sequential) return "Al mismo tiempo";
    return i === 0 ? "Primero" : i === fields.length - 1 ? "Al final" : "Después";
  };
  const checks = [
    otpChannel === "EMAIL" ? "Código por correo" : otpChannel === "TOTP" ? "Código de su app" : null,
    requirePasskey ? "Passkey" : null,
    requireIdScan ? "Foto de la INE" : null,
  ].filter((c): c is string => c !== null);
  const checksText = checks.length ? checks.join(", ") : "Sin verificación extra";

  /** Cambia entre una receta común y una por persona; cada quien parte de lo que ya tenía o de la común. */
  function setRuleMode(same: boolean) {
    if (!same && sameRule) setSignerRules(Object.fromEntries(fields.map((f) => [f.id, signerRules[f.id] ?? sharedRule])));
    setSameRule(same);
  }

  function setPersonRule(id: string, rule: MethodRule) {
    // Al tocar la tabla cada persona queda con su propia receta, partiendo de la común.
    if (sameRule) setSignerRules({ ...Object.fromEntries(fields.map((f) => [f.id, sharedRule])), [id]: rule });
    else setSignerRules((prev) => ({ ...prev, [id]: rule }));
    setSameRule(false);
  }

  const heads = [
    { title: "¿Qué vas a enviar?", sub: "Ponle un título y adjunta el PDF. Lo verás completo aquí mismo." },
    { title: "¿Quién firma?", sub: "Elige a cada persona del directorio o escribe su nombre y correo." },
    { title: "¿Cómo firma cada quien?", sub: "Marca las firmas de cada persona. Las hará en el orden en que las marques." },
    {
      title: "¿Todo listo?",
      sub:
        fields.length === 1
          ? `Al enviar, ${firstNameOf(0)} recibe su enlace.`
          : sequential
            ? `Al enviar, ${firstNameOf(0)} recibe su enlace. Los demás, cuando les toque.`
            : "Al enviar, todos reciben su enlace al mismo tiempo.",
    },
  ];
  const head = heads[step]!;

  return (
    <AppShell title="Enviar a firma">
      <div className="mx-auto w-full max-w-[1280px]">
        <StepBar step={step} onGo={goTo} />
        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_440px] xl:gap-12">
          <form
            noValidate
            aria-label="Enviar a firma"
            className="@container min-w-0 self-start rounded-[28px] bg-background px-5 py-7 shadow-[0_0_0_1px_rgb(25_25_25/0.04),0_32px_64px_-44px_rgb(25_25_25/0.35)] sm:px-10 sm:py-9"
            onSubmit={(e) => {
              // Enter en un paso intermedio avanza; solo el último paso envía.
              if (step < LAST) {
                e.preventDefault();
                void goNext();
                return;
              }
              if (Date.now() - arrivedAt.current < 600) {
                e.preventDefault();
                return;
              }
              void form.handleSubmit(onSubmit)(e);
            }}
          >
            <AnimatePresence mode="wait" initial={false} custom={direction}>
              <motion.div
                key={step}
                custom={direction}
                variants={STEP_MOTION}
                initial="enter"
                animate="center"
                exit="leave"
              >
                <StepHead title={head.title} sub={head.sub} />

                {step === 0 ? (
                  <>
                    <FichaRow label="Título" hint="Así lo verá quien firma" htmlFor="title" error={form.formState.errors.title?.message}>
                      <ControlInput
                        id="title"
                        placeholder="Contrato de arrendamiento, sucursal Polanco"
                        autoComplete="off"
                        aria-invalid={Boolean(form.formState.errors.title)}
                        {...form.register("title", { onChange: () => form.clearErrors("title") })}
                      />
                    </FichaRow>
                    <FichaRow label="Archivo" hint="Solo PDF" htmlFor="pdf-upload" error={fileMissing ? "Adjunta el PDF que se va a firmar" : undefined}>
                      <FileControl file={file} pages={pages} invalid={fileMissing} onPick={pickFile} />
                    </FichaRow>
                    {templates.length ? (
                      <FichaRow label="Plantilla" hint="Opcional" htmlFor="template">
                        <ControlSelect id="template" value={templateId} onChange={(event) => onPickTemplate(event.target.value)}>
                          <option value="">Sin plantilla</option>
                          {templates.map((template) => (
                            <option key={template.id} value={template.id}>
                              {template.name}
                            </option>
                          ))}
                        </ControlSelect>
                        {templateId ? <p className="mt-2 text-[13px] text-muted-foreground">Ya llenó firmas, orden, código y plazo. Puedes cambiarlos.</p> : null}
                      </FichaRow>
                    ) : null}
                  </>
                ) : null}

                {step === 1 ? (
                  <>
                    <FichaRow label="Orden">
                      <Segmented
                        label="Orden de firma"
                        value={sequential ? "seq" : "par"}
                        options={ORDER_OPTIONS}
                        onChange={(value) => form.setValue("sequential", value === "seq")}
                      />
                      <SwapText
                        className="mt-2 text-[13px] text-muted-foreground"
                        text={sequential ? "Cada persona recibe el documento cuando la anterior termina." : "Todos reciben el documento al mismo tiempo."}
                      />
                    </FichaRow>
                    <div className="border-t border-[#e3e6e0]">
                      <SortableSentenceList ids={fields.map((f) => f.id)} onReorder={move} itemLabel="Persona" className="gap-0">
                        {fields.map((field, index) => (
                          <PersonRow
                            key={field.id}
                            id={field.id}
                            index={index}
                            count={fields.length}
                            when={whenOf(index)}
                            form={form}
                            colleagues={colleagues}
                            open={openPerson === index}
                            onOpenChange={(open) => setOpenPerson(open ? index : null)}
                            onRemove={() => {
                              setOpenPerson(null);
                              remove(index);
                            }}
                          />
                        ))}
                      </SortableSentenceList>
                    </div>
                    <FichaRow>
                      <button
                        type="button"
                        onClick={() => {
                          append({ name: "", email: "", role: "FIRMANTE" }, { shouldFocus: false });
                          setOpenPerson(fields.length);
                        }}
                        className="group/add flex h-14 w-full items-center justify-center gap-2.5 rounded-[14px] border-[1.5px] border-dashed border-[#858d87] text-[15px] font-medium outline-none transition-[border-color,background-color,transform] duration-200 hover:border-foreground hover:bg-foreground/[0.02] focus-visible:ring-2 focus-visible:ring-brand-green-ink active:scale-[0.99]"
                      >
                        <Plus className="size-4 transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/add:rotate-90" strokeWidth={1.75} aria-hidden />
                        Agregar otra persona
                      </button>
                    </FichaRow>
                  </>
                ) : null}

                {step === 2 ? (
                  <>
                    <FirmasTable methods={available} rows={fields.map((f, i) => ({ id: f.id, name: nameOf(i), rule: ruleOf(f.id) }))} onChange={setPersonRule} />

                    <Accordion title="Verificación y plazo" summary={`${checksText} · ${describeSla(slaHours)} para firmar`}>
                      <FichaRow label="Código" hint={OTP_OPTIONS.find((o) => o.value === otpChannel)?.hint}>
                        <Segmented label="Código de un solo uso" value={otpChannel} options={OTP_SEGMENTS} onChange={setOtpChannel} />
                      </FichaRow>
                      <FichaRow label="Passkey" hint="Huella, rostro o PIN">
                        <ToggleControl label="Passkey" checked={requirePasskey} onChange={setRequirePasskey} />
                      </FichaRow>
                      <FichaRow label="Foto de la INE" hint="Se guarda cifrada, sin validar">
                        <ToggleControl label="Foto de la INE" checked={requireIdScan} onChange={setRequireIdScan} />
                      </FichaRow>
                      <FichaRow label="Plazo" hint="Hasta 365 días" htmlFor="sla">
                        <SlaInput id="sla" variant="ficha" hours={slaHours} onChange={setSlaHours} />
                      </FichaRow>
                    </Accordion>

                    <Accordion title="Orden de las firmas y alternativas" summary="Cambia el orden o deja que la persona elija entre dos tipos">
                      <div className="space-y-6 py-4">
                        {fields.length > 1 ? (
                          <Segmented label="Firmas por persona" value={sameRule ? "same" : "each"} options={RULE_OPTIONS} onChange={(value) => setRuleMode(value === "same")} />
                        ) : null}
                        {sameRule || fields.length === 1 ? (
                          <SignatureRecipe
                            label={fields.length === 1 ? nameOf(0) : "todas las personas"}
                            available={available}
                            value={sameRule ? sharedRule : ruleOf(fields[0]?.id)}
                            onChange={(rule) => (sameRule ? setSharedRule(rule) : setPersonRule(fields[0]!.id, rule))}
                          />
                        ) : (
                          <ul className="space-y-6">
                            {fields.map((f, i) => (
                              <li key={f.id} className="space-y-2.5">
                                <p className="flex items-center gap-3 text-sm font-semibold">
                                  <PersonDot index={i} name={nameOf(i)} />
                                  {nameOf(i)}
                                </p>
                                <SignatureRecipe
                                  label={nameOf(i)}
                                  available={available}
                                  value={signerRules[f.id] ?? sharedRule}
                                  usedElsewhere={fields.filter((o) => o.id !== f.id).flatMap((o) => (signerRules[o.id] ?? sharedRule).flat())}
                                  onChange={(rule) => setPersonRule(f.id, rule)}
                                />
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </Accordion>
                  </>
                ) : null}

                {step === LAST ? (
                  <>
                    <FichaRow label="Documento">
                      <ReviewValue title={title} detail={[file?.name, pages ? `${pages} ${pages === 1 ? "página" : "páginas"}` : null].filter(Boolean).join(", ")} what="el documento" onEdit={() => goTo(0)} />
                    </FichaRow>
                    <FichaRow label={fields.length === 1 ? "Firma" : "Firman"} hint={fields.length === 1 ? undefined : sequential ? "Uno tras otro" : "Todos a la vez"}>
                      <div className="flex items-start gap-4">
                        <ul className="min-w-0 flex-1 space-y-3">
                          {fields.map((f, i) => (
                            <motion.li
                              key={f.id}
                              initial={{ opacity: 0, x: 12 }}
                              animate={{ opacity: 1, x: 0 }}
                              transition={{ duration: 0.45, delay: 0.12 + i * 0.07, ease: EASE_OUT }}
                              className="flex items-center gap-3"
                            >
                              <PersonDot index={i} name={nameOf(i)} />
                              <span className="min-w-0">
                                <span className="block truncate text-[15px] font-semibold">{nameOf(i)}</span>
                                <span className="block text-[13px] leading-snug text-muted-foreground">
                                  {signers[i]?.role === "REVISOR" ? "Revisa. " : ""}
                                  {describeSequence(ruleOf(f.id))}
                                </span>
                              </span>
                            </motion.li>
                          ))}
                        </ul>
                        <EditLink what="quién firma" onClick={() => goTo(1)} />
                      </div>
                    </FichaRow>
                    <FichaRow label="Antes de firmar">
                      <ReviewValue title={checksText} detail={checks.length ? "Una sola vez, antes de la primera firma" : undefined} what="la verificación" onEdit={() => goTo(2)} />
                    </FichaRow>
                    <FichaRow label="Plazo">
                      <ReviewValue title={describeSla(slaHours)} what="el plazo" onEdit={() => goTo(2)} />
                    </FichaRow>
                    <FichaRow label="Guardar plantilla" hint="Opcional" htmlFor="template-name">
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                        <ControlInput
                          id="template-name"
                          placeholder="Nombre de la plantilla"
                          autoComplete="off"
                          value={templateName}
                          onChange={(event) => setTemplateName(event.target.value)}
                          onKeyDown={(event) => {
                            // Enter aquí guarda la plantilla; nunca envía el documento.
                            if (event.key !== "Enter") return;
                            event.preventDefault();
                            void saveTemplate();
                          }}
                        />
                        <button type="button" disabled={savingTemplate} onClick={saveTemplate} className={cn(control, "w-auto justify-center px-5 font-semibold")}>
                          {savingTemplate ? "Guardando…" : "Guardar"}
                        </button>
                      </div>
                    </FichaRow>
                  </>
                ) : null}
              </motion.div>
            </AnimatePresence>

            <div className="mt-6 flex items-center justify-between gap-4 border-t border-[#e3e6e0] pt-6">
              {step > 0 ? (
                <button type="button" onClick={() => goTo(step - 1)} className={LINK}>
                  Atrás
                </button>
              ) : (
                <Link href="/overview" className={LINK}>
                  Cancelar
                </Link>
              )}
              <button key={step === LAST ? "enviar" : "continuar"} type={step === LAST ? "submit" : "button"} onClick={step === LAST ? undefined : goNext} disabled={submitting} className={CTA}>
                {step < LAST ? "Continuar" : submitting ? "Enviando…" : "Enviar a firmar"}
                <span aria-hidden className={cn(CTA_DOT, submitting && "animate-pulse")}>
                  <ArrowRight className="size-[17px]" />
                </span>
              </button>
            </div>
          </form>

          <aside aria-label="Documento" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            {file ? (
              <motion.div
                key={`${file.name}-${file.size}-${file.lastModified}`}
                initial={{ opacity: 0, y: 28 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.7, ease: EASE_OUT }}
              >
                <PdfPreview file={file} prefer={step === 1 || step === 2 ? "last" : "first"} onPages={onPages} />
              </motion.div>
            ) : (
              <EmptySheet onPick={pickFile} />
            )}
          </aside>
        </div>
      </div>
    </AppShell>
  );
}

const STEP_MOTION = {
  enter: (direction: number) => ({ opacity: 0, x: 36 * direction }),
  center: { opacity: 1, x: 0, transition: { duration: 0.45, ease: EASE_OUT } },
  leave: (direction: number) => ({ opacity: 0, x: -24 * direction, transition: { duration: 0.18, ease: "easeIn" as const } }),
};

const LINK =
  "rounded-md py-2 text-sm font-medium text-muted-foreground underline underline-offset-4 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink";
const CTA =
  "group/cta inline-flex h-[52px] items-center gap-3.5 rounded-full bg-foreground pl-6 pr-1.5 text-[15px] font-semibold text-background outline-none transition-[transform,background-color] duration-300 hover:bg-[#2b2b2b] focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50";
const CTA_DOT =
  "flex size-10 items-center justify-center rounded-full bg-primary text-foreground transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/cta:translate-x-0.5 group-hover/cta:scale-105";

/** Los cuatro pasos como líneas que se van llenando; los hechos se pueden volver a abrir. */
function StepBar({ step, onGo }: { step: number; onGo: (n: number) => void }) {
  return (
    <nav aria-label="Pasos para enviar">
      <ol className="grid grid-cols-4 gap-2 sm:gap-3">
        {STEPS.map((label, i) => {
          const done = i < step;
          const now = i === step;
          return (
            <li key={label}>
              <button
                type="button"
                disabled={!done}
                onClick={() => onGo(i)}
                aria-current={now ? "step" : undefined}
                className={cn(
                  "block w-full rounded-sm text-left text-[13px] leading-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-4 focus-visible:ring-offset-canvas sm:text-sm",
                  now ? "font-semibold text-foreground" : "text-muted-foreground",
                  done && "hover:text-foreground",
                )}
              >
                <span aria-hidden className="relative mb-3 block h-[3px] overflow-hidden rounded-full bg-[#cfd4cb]">
                  <motion.span
                    className={cn("absolute inset-0 origin-left rounded-full transition-colors duration-500", done ? "bg-primary" : "bg-foreground")}
                    initial={false}
                    animate={{ scaleX: done || now ? 1 : 0 }}
                    transition={{ duration: 0.6, ease: EASE_OUT }}
                  />
                </span>
                {label}
                {done ? (
                  <motion.span initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 24 }} className="ml-1.5 inline-block align-[-1px]">
                    <Check className="size-3.5" strokeWidth={2.2} aria-hidden />
                    <span className="sr-only">(listo, volver a abrir)</span>
                  </motion.span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepHead({ title, sub }: { title: string; sub: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  // Al cambiar de paso el foco pasa a la pregunta, para que el lector de pantalla la anuncie. En la primera carga no.
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="mb-5">
      <h1 ref={ref} tabIndex={-1} className="text-[clamp(1.75rem,4vw,2.25rem)] font-medium leading-[1.1] tracking-[-0.032em] outline-none">
        {title}
      </h1>
      <p className="mt-2.5 text-[15px] leading-normal text-muted-foreground">{sub}</p>
    </div>
  );
}

/** Soltar un archivo encima de cualquier zona de documento. */
function useDrop(onPick: (file: File | undefined) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    drop: {
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setOver(false);
        onPick(e.dataTransfer.files[0]);
      },
    },
  };
}

function FileControl({ file, pages, invalid, onPick }: { file: File | null; pages: number; invalid: boolean; onPick: (file: File | undefined) => void }) {
  const { over, drop } = useDrop(onPick);
  const Icon = file ? FileText : Upload;
  return (
    <div
      {...drop}
      className={cn(
        control,
        "relative gap-3 px-4 has-[:focus-visible]:shadow-[inset_0_0_0_2px_var(--brand-green-ink)]",
        over && "bg-accent shadow-[inset_0_0_0_2px_var(--brand-green-ink)]",
        invalid && "shadow-[inset_0_0_0_2px_var(--destructive)]",
      )}
    >
      <Icon className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.6} aria-hidden />
      <SwapText className={cn("flex-1", !file && "text-muted-foreground")} text={file ? file.name : "Arrastra el PDF o elígelo"} />
      {pages ? <span className="hidden shrink-0 text-[13px] text-muted-foreground @md:block">{pages === 1 ? "1 página" : `${pages} páginas`}</span> : null}
      <span aria-hidden className="shrink-0 text-sm font-semibold underline underline-offset-4">
        {file ? "Cambiar" : "Elegir"}
      </span>
      <input
        id="pdf-upload"
        type="file"
        accept="application/pdf"
        aria-invalid={invalid}
        className="absolute inset-0 cursor-pointer opacity-0 file:cursor-pointer"
        onChange={(e) => {
          onPick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

/** El lugar de la hoja mientras no hay PDF: también acepta el archivo. */
function EmptySheet({ onPick }: { onPick: (file: File | undefined) => void }) {
  const { over, drop } = useDrop(onPick);
  return (
    <label
      {...drop}
      htmlFor="pdf-upload"
      className={cn(
        "group/hoja flex aspect-[4/3] cursor-pointer flex-col items-center justify-center gap-4 border-[1.5px] border-dashed border-[#858d87] bg-background/60 px-8 text-center transition-[background-color,border-color] duration-300 hover:border-foreground hover:bg-background lg:aspect-[612/792] lg:max-h-[calc(100dvh-8rem)] lg:w-full",
        over && "border-solid border-brand-green-ink bg-accent",
      )}
    >
      <span className="grid size-14 place-items-center rounded-full bg-background shadow-card transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/hoja:-translate-y-1">
        <Upload className="size-5" strokeWidth={1.6} aria-hidden />
      </span>
      <span className="max-w-[26ch] text-[15px] text-muted-foreground">{over ? "Suéltalo aquí" : "Aquí verás tu PDF completo. Arrástralo o haz clic."}</span>
    </label>
  );
}

function EditLink({ what, onClick }: { what: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={`Cambiar ${what}`} className={cn(LINK, "shrink-0")}>
      Cambiar
    </button>
  );
}

function ReviewValue({ title, detail, what, onEdit }: { title: string; detail?: string; what: string; onEdit: () => void }) {
  return (
    <div className="flex min-h-11 items-center gap-4">
      <div className="min-w-0 flex-1">
        <p className="break-words text-[15px] font-semibold leading-snug">{title}</p>
        {detail ? <p className="break-words text-[13px] leading-snug text-muted-foreground">{detail}</p> : null}
      </div>
      <EditLink what={what} onClick={onEdit} />
    </div>
  );
}
