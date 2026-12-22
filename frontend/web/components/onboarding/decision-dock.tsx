"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";

import { Textarea } from "@/components/ui/textarea";
import { EASE_OUT } from "@/libs/motion";
import { CORRECTION_ITEMS, MIN_REASON, correctionPhrase, predictReviewMode, type OnboardingCaseView } from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";
import { ApiError, apiClient } from "@/services/api-client";
import { buildOnboardingCorrectionPayload, buildOnboardingEnablePayload, buildOnboardingRejectPayload } from "@/services/payloads";

export type DecisionKind = "approve" | "correct" | "reject";
interface Draft {
  kind: DecisionKind;
  items: string[];
  notes: string;
}

const day = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
const draftKey = (id: string) => `mesa:${id}`;

const readDraft = (id: string): Draft | null => JSON.parse(sessionStorage.getItem(draftKey(id)) ?? "null") as Draft | null;

const TEXT = {
  approve: { title: "Aprobar el alta", action: "Aprobar alta", done: "Alta aprobada" },
  correct: { title: "¿Qué debe corregir?", action: "Pedir corrección", done: "Corrección pedida" },
  reject: { title: "Rechazar el alta", action: "Rechazar alta", done: "Alta rechazada" },
} as const;

const dockButton =
  "min-h-[52px] rounded-full px-3 text-sm font-medium outline-none transition-colors hover:bg-white/[0.12] focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:opacity-45 sm:px-5 sm:text-[15px]";
const cta =
  "group/go inline-flex min-h-[52px] items-center justify-between gap-2 rounded-full bg-primary pl-4 pr-1.5 text-sm font-semibold text-foreground outline-none transition-[background-color,transform,opacity] duration-300 hover:bg-[#93cc11] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-foreground active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 sm:gap-3.5 sm:pl-6 sm:text-[15px]";

/** Barra fija de la mesa: la decisión siempre a la mano, sin una opción elegida de antemano. */
export function DecisionDock({ row, seen, nextName, onNext, onDecided }: { row: OnboardingCaseView; /** Sus tres imágenes están en pantalla: sin verlas no se aprueba. */ seen: boolean; nextName: string | null; onNext: () => void; onDecided: (row: OnboardingCaseView) => void }) {
  const queryClient = useQueryClient();
  // Aprobar puede pedir iniciar sesión otra vez y volver aquí: lo escrito no se pierde.
  const [draft] = useState(() => readDraft(row.id));
  const [kind, setKind] = useState<DecisionKind | null>(draft?.kind ?? null);
  const [items, setItems] = useState<string[]>(draft?.items ?? []);
  const [notes, setNotes] = useState(draft?.notes ?? "");
  const [done, setDone] = useState<DecisionKind | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => sessionStorage.removeItem(draftKey(row.id)), [row.id]);

  useEffect(() => {
    if (kind) panel.current?.querySelector<HTMLElement>("[data-first]")?.focus();
  }, [kind]);

  const override = kind === "approve" && predictReviewMode(row) === "needs-override";
  const needsReason = kind !== "approve" || override;
  const missing = Math.max(0, MIN_REASON - notes.trim().length);
  const blockedBy = kind === "approve" && !seen ? "Para aprobar deben verse la selfie y los dos lados de la INE." : kind === "correct" && items.length === 0 ? "Elige qué debe corregir." : needsReason && missing > 0 ? `Escribe un motivo de al menos ${MIN_REASON} caracteres.` : null;

  const decide = useMutation({
    mutationFn: (k: DecisionKind) => {
      const seenUpdatedAt = row.updatedAt;
      const path = `/onboarding/${row.id}/actions`;
      if (k === "correct") return apiClient.post<OnboardingCaseView>(`${path}/request-correction`, buildOnboardingCorrectionPayload({ items, notes, seenUpdatedAt }));
      if (k === "reject") return apiClient.post<OnboardingCaseView>(`${path}/reject`, buildOnboardingRejectPayload({ notes, seenUpdatedAt }));
      sessionStorage.setItem(draftKey(row.id), JSON.stringify({ kind: k, items, notes } satisfies Draft));
      return apiClient.post<OnboardingCaseView>(`${path}/enable`, buildOnboardingEnablePayload({ override, notes, seenUpdatedAt }));
    },
    onSuccess: (updated, k) => {
      sessionStorage.removeItem(draftKey(row.id));
      setDone(k);
      setKind(null);
      onDecided(updated);
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding-audit", row.id] });
    },
    onError: (error) => {
      const code = error instanceof ApiError ? (error.body as { error?: string } | undefined)?.error : undefined;
      if (code === "step_up_required") return;
      sessionStorage.removeItem(draftKey(row.id));
      if (code === "ONBOARDING_CHANGED") void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      toast.error(error instanceof Error ? error.message : "No se pudo guardar la decisión");
    },
  });

  const first = row.fullName.split(" ")[0];
  const requester = row.requestedByName ?? "quien pidió el alta";
  const outcome =
    done === "approve" ? `${first} ya puede firmar. ${requester} recibió el aviso.` : `${requester} recibió tu motivo.`;

  return (
    <div className="pointer-events-none fixed bottom-3 left-3 right-[calc(0.75rem+var(--companion,0px))] z-[45] flex flex-col items-center gap-3 sm:bottom-6">
      <AnimatePresence mode="popLayout" initial={false}>
        {done ? (
          <motion.div
            key="done"
            role="status"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE_OUT }}
            className="pointer-events-auto flex w-full max-w-[640px] flex-wrap items-center gap-4 rounded-[28px] bg-foreground p-4 text-background shadow-elevated sm:flex-nowrap sm:rounded-full sm:p-2 sm:pl-3"
          >
            <span aria-hidden className={cn("grid size-12 shrink-0 place-items-center rounded-full", done === "approve" ? "bg-primary text-foreground" : "bg-white/[0.14]")}>
              {done === "reject" ? <X className="size-5" /> : <Check className="size-5" strokeWidth={2.4} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[17px] font-semibold">{TEXT[done].done}</span>
              <span className="block text-sm text-white/75">{outcome}</span>
            </span>
            {nextName ? (
              <button type="button" className={cn(cta, "max-sm:w-full")} onClick={onNext}>
                Seguir con {nextName}
                <span aria-hidden className="grid size-10 place-items-center rounded-full bg-foreground text-background">
                  <ArrowRight className="size-[18px]" />
                </span>
              </button>
            ) : (
              <span className="pr-5 text-sm text-white/75">Era la última</span>
            )}
          </motion.div>
        ) : null}

        {!done && kind ? (
          <motion.div
            key={kind}
            ref={panel}
            role="group"
            aria-label={TEXT[kind].title}
            onKeyDown={(e) => e.key === "Escape" && !decide.isPending && setKind(null)}
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.4, ease: EASE_OUT }}
            className="pointer-events-auto max-h-[calc(100dvh-8rem)] w-full max-w-[540px] overflow-y-auto rounded-[28px] bg-background p-5 shadow-elevated ring-1 ring-foreground/[0.06] sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-[22px] font-medium tracking-[-0.02em]">{TEXT[kind].title}</h2>
              <button type="button" aria-label="Cerrar" disabled={decide.isPending} onClick={() => setKind(null)} className="-mr-2 -mt-1.5 grid size-11 place-items-center rounded-full text-muted-foreground outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-brand-green-ink">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <p className="mt-1 text-[15px] leading-snug text-muted-foreground">
              {kind === "approve"
                ? override
                  ? "El motor no confirmó la identidad. Si tú sí la confirmas, explica por qué."
                  : "Confirmas que comparaste su rostro y su INE. Podrá firmar desde ahora."
                : kind === "correct"
                  ? `${requester} recibe tu motivo y el alta vuelve aquí cuando se corrija.`
                  : `No podrá firmar y su cuenta se deshabilita. ${requester} recibe tu motivo.`}
            </p>
            {kind === "correct" ? (
              <div role="group" aria-label="Qué debe corregir" className="mt-4 flex flex-wrap gap-2">
                {CORRECTION_ITEMS.map((item, i) => {
                  const on = items.includes(item.value);
                  return (
                    <button
                      key={item.value}
                      type="button"
                      data-first={i === 0 ? "" : undefined}
                      aria-pressed={on}
                      onClick={() => setItems(on ? items.filter((v) => v !== item.value) : [...items, item.value])}
                      className={cn(
                        "inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2",
                        on ? "bg-primary font-semibold text-foreground" : "bg-foreground/[0.07] font-medium hover:bg-foreground/[0.12]",
                      )}
                    >
                      {on ? <Check className="size-4" strokeWidth={2.4} aria-hidden /> : null}
                      {item.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <label htmlFor="mesa-motivo" className="mb-2 mt-4 block text-sm font-semibold">
              {needsReason ? "Motivo" : "Nota"}
              {needsReason ? null : <span className="ml-1.5 font-normal text-muted-foreground">(opcional)</span>}
            </label>
            <Textarea id="mesa-motivo" data-first={kind === "correct" ? undefined : ""} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} className="min-h-[92px]" aria-describedby="mesa-ayuda" />
            <p id="mesa-ayuda" className="mt-2 text-[13px] text-muted-foreground">
              {blockedBy ?? (kind === "correct" ? `Pedirás corregir ${correctionPhrase(items)}.` : "Queda en la historia con tu nombre.")}
            </p>
            <button
              type="button"
              disabled={Boolean(blockedBy) || decide.isPending}
              onClick={() => decide.mutate(kind)}
              className={cn(cta, "mt-4 w-full focus-visible:ring-brand-green-ink focus-visible:ring-offset-background", kind !== "approve" && "bg-foreground text-background hover:bg-[#2b2b2b]")}
            >
              {decide.isPending ? "Guardando…" : TEXT[kind].action}
              <span aria-hidden className={cn("grid size-10 place-items-center rounded-full", kind === "approve" ? "bg-foreground text-background" : "bg-primary text-foreground")}>
                <Check className="size-[18px]" strokeWidth={2.4} />
              </span>
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {done ? null : row.reviewBlock ? (
        <p className="pointer-events-auto max-w-[640px] rounded-[28px] bg-foreground px-6 py-4 text-center text-[15px] text-background shadow-elevated">
          {row.reviewBlock === "REQUESTER" ? "Tú pediste esta alta. La debe decidir otra persona de RH o administración." : "Es tu propia alta. La debe decidir otra persona de RH o administración."}
        </p>
      ) : (
        <div role="group" aria-label="Tu decisión" className="pointer-events-auto flex max-w-full items-center rounded-full bg-foreground p-2 text-background shadow-elevated max-sm:w-full max-sm:justify-between sm:gap-1">
          {row.biometricConsentAt ? <span className="whitespace-nowrap pl-5 pr-4 text-[15px] text-white/80 max-md:hidden">Consentimiento firmado el {day.format(new Date(row.biometricConsentAt))}</span> : null}
          {(["reject", "correct"] as const).map((k) => (
            <button key={k} type="button" aria-expanded={kind === k} disabled={decide.isPending} onClick={() => setKind(kind === k ? null : k)} className={cn(dockButton, kind === k && "bg-white/[0.18]")}>
              {k === "reject" ? "Rechazar" : "Pedir corrección"}
            </button>
          ))}
          <button type="button" aria-expanded={kind === "approve"} disabled={decide.isPending} onClick={() => setKind(kind === "approve" ? null : "approve")} className={cta}>
            Aprobar
            <span aria-hidden className="grid size-10 place-items-center rounded-full bg-foreground text-background transition-transform duration-500 group-hover/go:scale-105">
              <Check className="size-[18px]" strokeWidth={2.4} />
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
