"use client";

import { use, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";

import type { DraftField, SignerColor } from "@/components/documents/field-editor-types";
import type { FieldRect } from "@/components/documents/signature-field-canvas";
import { AppShell } from "@/components/layout/app-shell";
import { CTA, CTA_DOT, PersonDot, Segmented, SPRING, SwapText } from "@/components/new/ficha";
import { Pager } from "@/components/new/pdf-preview";
import { Skeleton } from "@/components/ui/skeleton";
import type { SignatureFieldType } from "@/libs/types";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { documentContentUrl, fetchDocument } from "@/services/documents-service";
import { bulkCreateFields, fetchFields } from "@/services/signature-fields-service";
import { fetchSignatureRequestsForDocument } from "@/services/signature-requests-service";

const SignatureFieldCanvas = dynamic(() => import("@/components/documents/signature-field-canvas").then((m) => m.SignatureFieldCanvas), {
  ssr: false,
  loading: () => <div className="aspect-[612/792] animate-pulse bg-white" />,
});

const TYPES = [
  { value: "SIGNATURE", label: "Firma" },
  { value: "INITIALS", label: "Iniciales" },
  { value: "DATE", label: "Fecha" },
] as const satisfies readonly { value: SignatureFieldType; label: string }[];

const DEFAULT_SIZE: Record<SignatureFieldType, { w: number; h: number }> = {
  SIGNATURE: { w: 0.2, h: 0.055 },
  INITIALS: { w: 0.09, h: 0.045 },
  DATE: { w: 0.13, h: 0.04 },
  TEXT: { w: 0.2, h: 0.045 },
};

const LABELS: Record<SignatureFieldType, string> = {
  SIGNATURE: "Firma",
  INITIALS: "Iniciales",
  DATE: "Fecha",
  TEXT: "Texto",
};

/** Color de cada persona en la hoja; es el mismo de su círculo con iniciales. */
const PALETTE: SignerColor[] = [
  { border: "#84bd00", bg: "rgb(132 189 0 / 0.2)" },
  { border: "#6f61cc", bg: "rgb(111 97 204 / 0.17)" },
  { border: "#e08a3c", bg: "rgb(224 138 60 / 0.18)" },
  { border: "#2f7fb5", bg: "rgb(47 127 181 / 0.17)" },
];

const countText = (n: number) => (n === 0 ? "Sin campos" : n === 1 ? "1 campo" : `${n} campos`);

export default function SignatureFieldsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: documentId } = use(params);
  const router = useRouter();

  const queryClient = useQueryClient();

  const documentQuery = useQuery({
    queryKey: ["document", documentId],
    queryFn: () => fetchDocument(documentId),
  });

  const requestsQuery = useQuery({
    queryKey: ["signature-requests", "document", documentId],
    queryFn: () => fetchSignatureRequestsForDocument(documentId),
  });

  const fieldsQuery = useQuery({
    queryKey: ["signature-fields", documentId],
    queryFn: () => fetchFields(documentId),
  });

  const request = requestsQuery.data?.[0];
  const signers = useMemo(() => request?.signers ?? [], [request]);

  const [draftFields, setDraftFields] = useState<DraftField[]>([]);
  const [seeded, setSeeded] = useState(false);
  const [pickedSignerId, setSelectedSignerId] = useState<string | null>(null);
  // Por defecto, el primer firmante hasta que el usuario elija otro.
  const selectedSignerId = pickedSignerId ?? signers[0]?.signerId ?? null;
  const [selectedType, setSelectedType] = useState<SignatureFieldType>("SIGNATURE");
  const [pageNumber, setPageNumber] = useState(1);
  const [numPages, setNumPages] = useState(0);

  if (!seeded && fieldsQuery.data) {
    // Siembra única de los borradores desde el servidor (en render, sin efecto).
    setSeeded(true);
    setDraftFields(
      fieldsQuery.data.map((f) => ({
        key: crypto.randomUUID(),
        signerId: f.signerId,
        type: f.type,
        page: f.page,
        xPct: f.xPct,
        yPct: f.yPct,
        widthPct: f.widthPct,
        heightPct: f.heightPct,
        required: f.required,
      })),
    );
  }

  const colorFor = (signerId: string): SignerColor => PALETTE[Math.max(0, signers.findIndex((s) => s.signerId === signerId)) % PALETTE.length]!;
  const nameFor = (signerId: string) => signers.find((s) => s.signerId === signerId)?.name ?? "Persona sin nombre";

  function handlePlaceField(rect: FieldRect) {
    if (!selectedSignerId) return;
    setDraftFields((prev) => [
      ...prev,
      {
        key: crypto.randomUUID(),
        signerId: selectedSignerId,
        type: selectedType,
        page: pageNumber,
        required: true,
        ...rect,
      },
    ]);
  }

  function handleRemoveField(key: string) {
    setDraftFields((prev) => prev.filter((f) => f.key !== key));
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      bulkCreateFields(
        documentId,
        draftFields.map((f) => ({
          signerId: f.signerId,
          type: f.type,
          page: f.page,
          xPct: f.xPct,
          yPct: f.yPct,
          widthPct: f.widthPct,
          heightPct: f.heightPct,
          required: f.required,
        })),
      ),
    onSuccess: () => {
      toast.success("Campos guardados");
      queryClient.invalidateQueries({ queryKey: ["signature-fields", documentId] });
      router.push(`/documents/${documentId}`);
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "No se pudieron guardar los campos.");
    },
  });

  // ¿Lo que se ve coincide con lo guardado en el servidor? (comparación visual, no cambia lo que se envía)
  const dirty = useMemo(() => {
    if (!seeded || !fieldsQuery.data) return false;
    const sig = (f: {
      signerId: string;
      type: string;
      page: number;
      xPct: number;
      yPct: number;
      widthPct: number;
      heightPct: number;
      required: boolean;
    }) => [f.signerId, f.type, f.page, f.xPct, f.yPct, f.widthPct, f.heightPct, f.required].join("|");
    const a = draftFields.map(sig).sort().join(";");
    const b = fieldsQuery.data.map(sig).sort().join(";");
    return a !== b;
  }, [draftFields, fieldsQuery.data, seeded]);

  const title = (documentQuery.data?.filename ?? "Documento").replace(/\.pdf$/i, "");
  const problem = documentQuery.isError ? "No encontramos este documento. Puede que ya no exista o que no tengas acceso." : requestsQuery.isError || fieldsQuery.isError ? "No pudimos cargar las personas y los campos de este documento." : null;
  const loading = !problem && (requestsQuery.isPending || fieldsQuery.isPending);
  const saving = saveMutation.isPending;
  const typeText = LABELS[selectedType].toLowerCase();

  return (
    <AppShell title={`Campos de ${title}`} wide>
      <div className="mx-auto max-w-[1280px] pb-20 min-[106.25rem]:max-w-[1432px]">
        <Link
          href={`/documents/${documentId}`}
          className="-ml-1 inline-flex min-h-11 max-w-full items-center gap-2 rounded-md px-1 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
        >
          <ArrowLeft className="size-4 shrink-0" strokeWidth={1.75} aria-hidden /> <span className="truncate">{title}</span>
        </Link>

        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] items-start gap-9 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-12 min-[106.25rem]:grid-cols-[minmax(0,1fr)_800px] min-[106.25rem]:gap-[72px]">
          <motion.section initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE_OUT }} className="min-w-0 lg:sticky lg:top-24">
            <h1 className="text-balance text-[34px] font-medium leading-[1.06] tracking-[-0.045em] sm:text-[52px]">¿Dónde firma cada quien?</h1>

            {problem ? (
              <div role="alert" className="mt-4 text-lg text-muted-foreground">
                <p>{problem}</p>
                <button
                  type="button"
                  onClick={() => void Promise.all([documentQuery.refetch(), requestsQuery.refetch(), fieldsQuery.refetch()])}
                  className="mt-5 h-11 rounded-full bg-foreground/[0.07] px-5 text-sm font-semibold text-foreground outline-none hover:bg-foreground/[0.11] focus-visible:ring-2 focus-visible:ring-brand-green-ink"
                >
                  Reintentar
                </button>
              </div>
            ) : loading ? (
              <div role="status" aria-label="Cargando" className="mt-8 grid gap-3">
                <Skeleton className="h-[72px] rounded-[20px]" />
                <Skeleton className="h-[72px] rounded-[20px]" />
                <Skeleton className="mt-6 h-14 rounded-[14px]" />
              </div>
            ) : !request ? (
              <div className="mt-4">
                <p className="text-pretty text-lg text-muted-foreground">Este documento todavía no se envía a firma. Primero elige quién firma y después coloca sus campos.</p>
                <Link href="/new" className={cn(CTA, "mt-7")}>
                  Enviar a firma
                  <span className={CTA_DOT}>
                    <ArrowLeft className="size-4 rotate-[135deg]" aria-hidden />
                  </span>
                </Link>
              </div>
            ) : (
              <>
                <p className="mt-3 text-pretty text-lg text-muted-foreground">Elige a la persona, elige qué debe poner y toca la hoja.</p>

                <h2 id="persona" className="mb-2.5 mt-8 text-sm font-semibold">Persona</h2>
                <div role="radiogroup" aria-labelledby="persona" className="grid gap-2">
                  {signers.map((s, i) => {
                    const on = s.signerId === selectedSignerId;
                    return (
                      <label
                        key={s.signerId}
                        className="relative flex min-h-[72px] cursor-pointer items-center gap-3.5 rounded-[20px] py-3 pl-3.5 pr-5 transition-colors duration-300 hover:bg-foreground/[0.04] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-green-ink has-[:focus-visible]:ring-offset-2"
                      >
                        {on ? <motion.span layoutId="persona-elegida" aria-hidden transition={SPRING} className="absolute inset-0 rounded-[20px] bg-background shadow-[0_0_0_2px_var(--foreground),0_24px_40px_-30px_rgb(25_25_25/0.6)]" /> : null}
                        <input type="radio" name="persona" className="sr-only" checked={on} onChange={() => setSelectedSignerId(s.signerId)} />
                        <PersonDot index={i} name={nameFor(s.signerId)} className="relative size-11 text-sm" />
                        <span className="relative min-w-0 flex-1">
                          <span className="block truncate text-base font-semibold">{nameFor(s.signerId)}</span>
                          <span className="block text-sm text-muted-foreground">
                            {s.role === "REVISOR" ? "Revisa" : "Firma"}. {countText(draftFields.filter((f) => f.signerId === s.signerId).length)}
                          </span>
                        </span>
                        <span aria-hidden className="relative size-3.5 shrink-0 rounded-full" style={{ backgroundColor: colorFor(s.signerId).border }} />
                      </label>
                    );
                  })}
                </div>

                <h2 className="mb-2.5 mt-7 text-sm font-semibold">Qué debe poner</h2>
                <Segmented label="Qué debe poner" value={selectedType} options={TYPES} onChange={setSelectedType} />

                <ul aria-label="Campos colocados" className="mt-7 max-h-[280px] overflow-y-auto border-t border-foreground/10 pt-1.5">
                  <AnimatePresence initial={false}>
                    {draftFields.map((f) => (
                      <motion.li key={f.key} layout="position" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -16 }} transition={SPRING} className="flex min-h-[52px] items-center gap-3.5">
                        <span aria-hidden className="size-3.5 shrink-0 rounded-full" style={{ backgroundColor: colorFor(f.signerId).border }} />
                        <button
                          type="button"
                          onClick={() => setPageNumber(f.page)}
                          className="min-h-11 min-w-0 flex-1 truncate rounded-md text-left text-[15px] outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-brand-green-ink"
                        >
                          <span className="font-semibold">{LABELS[f.type]}</span> de {nameFor(f.signerId)}
                        </button>
                        <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">Página {f.page}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveField(f.key)}
                          aria-label={`Quitar ${LABELS[f.type].toLowerCase()} de ${nameFor(f.signerId)}, página ${f.page}`}
                          className="grid size-11 shrink-0 place-items-center rounded-full outline-none hover:bg-foreground/[0.06] hover:text-destructive focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-green-ink"
                        >
                          <Trash2 className="size-[17px]" strokeWidth={1.75} aria-hidden />
                        </button>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                  {draftFields.length === 0 ? <li className="py-3.5 text-[15px] text-muted-foreground">Aún no colocas ningún campo.</li> : null}
                </ul>

                <div className="mt-6 flex flex-wrap items-center gap-x-[18px] gap-y-3">
                  <button type="button" onClick={() => saveMutation.mutate()} disabled={saving || !dirty} className={cn(CTA, "h-[60px] pl-7 pr-2.5")}>
                    {saving ? "Guardando" : "Guardar campos"}
                    <span className={CTA_DOT}>
                      <Check className="size-[18px]" strokeWidth={2.4} aria-hidden />
                    </span>
                  </button>
                  <div role="status" className="text-[15px] text-muted-foreground">
                    <SwapText text={saving ? "Un momento" : dirty ? "Aún no se guardan" : "Todo al día"} />
                  </div>
                </div>
              </>
            )}
          </motion.section>

          <motion.section
            aria-label="Documento"
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1, ease: EASE_OUT }}
            className="min-w-0 rounded-[22px] bg-[#e1e6da] p-3.5 sm:rounded-[32px] sm:p-8 sm:pb-4"
          >
            {documentQuery.data ? (
              <SignatureFieldCanvas
                url={documentContentUrl(documentId)}
                title={title}
                page={pageNumber}
                onPdf={(pdf) => setNumPages(pdf.numPages)}
                fields={draftFields.filter((f) => f.page === pageNumber)}
                colorFor={colorFor}
                size={DEFAULT_SIZE[selectedType]}
                activeSignerId={request ? selectedSignerId : null}
                onPlace={handlePlaceField}
                onRemove={handleRemoveField}
                labelFor={(type) => LABELS[type]}
                nameFor={nameFor}
              />
            ) : (
              <div className={cn("aspect-[612/792] bg-white", !problem && "animate-pulse")} />
            )}
            <div className="mt-3 flex min-h-10 items-center justify-between gap-4">
              <p className="min-w-0 text-[15px]">
                {request && selectedSignerId ? (
                  <>
                    Colocas <b className="font-semibold">{typeText}</b> de <b className="font-semibold">{nameFor(selectedSignerId)}</b>
                  </>
                ) : null}
              </p>
              {numPages > 1 ? <Pager page={pageNumber} total={numPages} onGo={setPageNumber} /> : null}
            </div>
          </motion.section>
        </div>
      </div>
    </AppShell>
  );
}
