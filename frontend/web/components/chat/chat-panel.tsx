"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, CheckCircle2, Mic, Sparkles, Square } from "lucide-react";
import { motion } from "motion/react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/libs/utils";
import { describeWhen, describeWho } from "@/libs/flow";
import { useDictation } from "@/hooks/use-dictation";
import { saveChatDraft, sendChatMessage, type ChatProposal, type SavedDraft } from "@/services/chat-service";

import { ActionCard } from "@/components/chat/action-card";
import { TemplateDrafts } from "@/components/chat/template-drafts";
import { SPRING } from "@/components/new/ficha";
import { useCompanion, type ChatEntry } from "@/store/companion-store";

export const AI_NOTICE = "Borrador generado por IA; requiere revisión humana";

const MAX = 2000;

/** Solo rutas internas: el servidor ya las filtra, aquí se vuelve a comprobar antes de pintar un enlace. */
const safeHref = (href: string) => href.startsWith("/") && !href.startsWith("//") && !href.includes("..");

const TOOL_LABELS: Record<string, string> = {
  mi_resumen: "tu resumen",
  mis_pendientes_de_firma: "tu bandeja",
  mis_envios: "tus envíos",
  mis_tareas: "tus tareas",
  estado_de_solicitud: "el estado de la solicitud",
  documento: "el documento",
  buscar_expedientes: "tus expedientes",
  documentos_de_expediente: "los documentos del expediente",
  detalle_formato: "el formato",
  revisar_antes_de_enviar: "la vista previa del formato",
  procesos_disponibles: "los procesos disponibles",
  formatos_disponibles: "los formatos disponibles",
};

/** Etiqueta visible (texto + icono, no solo color) de todo lo que genera la IA. */
export function AiDraftLabel() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
      <Sparkles className="size-3.5" aria-hidden /> {AI_NOTICE}
    </span>
  );
}

function ProposalCard({ p, conversationId }: { p: ChatProposal; conversationId: string }) {
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState<SavedDraft | null>(null);
  const save = useMutation({
    mutationFn: () => saveChatDraft(p, conversationId),
    onSuccess: (d) => {
      setSaved(d);
      void queryClient.invalidateQueries({ queryKey: ["chat-template-drafts"] });
      toast.success("Guardado como borrador. Revísalo antes de publicar.");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const kind = p.kind === "flow" ? "Flujo" : "Formato (sin PDF)";

  return (
    <article className="space-y-2.5 rounded-[20px] bg-foreground/[0.04] p-4" aria-label={`Propuesta: ${p.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">{kind}</span>
        <h3 className="text-sm font-semibold">{p.name}</h3>
      </div>
      <AiDraftLabel />
      {p.description ? <p className="text-xs text-muted-foreground">{p.description}</p> : null}
      <ol className="space-y-1 text-sm">
        {p.flow.steps.map((s, i) => (
          <li key={s.id}>
            <span className="font-medium">
              {i + 1}. {s.label}
            </span>{" "}
            <span className="text-muted-foreground">
              {s.role === "REVISOR" ? "Revisa" : "Firma"}: {describeWho(s.who)}
              {s.when?.length ? ` · ${describeWhen(s.when, p.flow.variables)}` : ""}
            </span>
          </li>
        ))}
      </ol>
      {p.kind === "template" ? (
        <p className="text-xs text-muted-foreground">Revisa el borrador en Formatos y guárdalo como formato digital; el sistema generará la hoja base.</p>
      ) : null}
      {saved ? (
        <p role="status" className="flex items-center gap-1.5 text-sm font-medium">
          <CheckCircle2 className="size-4" aria-hidden /> Borrador guardado (sin publicar)
          {saved.key ? ` · ${saved.key} v${saved.version}` : ""}
        </p>
      ) : (
        <Button type="button" size="sm" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? "Guardando…" : "Guardar como borrador"}
        </Button>
      )}
    </article>
  );
}

function Dictation({ onText, disabled }: { onText: (text: string, final: boolean) => void; disabled?: boolean }) {
  const d = useDictation(onText);
  if (!d.supported) return null;
  const listening = d.state === "listening";
  return (
    <>
      <button
        type="button"
        disabled={disabled || d.state === "preparing"}
        aria-pressed={listening}
        aria-label={listening ? "Detener dictado" : "Dictar con el micrófono"}
        onClick={() => (listening ? d.stop() : void d.start())}
        className={cn(
          "order-2 grid size-11 shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand-green-ink disabled:opacity-40",
          listening ? "bg-primary" : "hover:bg-foreground/[0.06]",
        )}
      >
        {listening ? <Square className="size-3.5 fill-current" aria-hidden /> : <Mic className="size-[19px]" strokeWidth={1.6} aria-hidden />}
      </button>
      {listening || d.state === "preparing" ? (
        <p role="status" className="order-4 basis-full px-3 pb-2 text-[13px] text-muted-foreground">
          {listening ? `Escuchando. ${d.local ? "Se transcribe en tu equipo." : "Usa el servicio de voz del navegador."}` : "Preparando el micrófono…"}
        </p>
      ) : null}
      {d.state === "needs-consent" ? (
        <div role="alertdialog" aria-label="Permiso para dictar" className="order-4 basis-full space-y-3 rounded-xl bg-foreground/[0.04] p-3.5 text-[13px] leading-snug">
          <p>
            Este navegador no puede transcribir en tu equipo. Si continúas, envía el audio a su propio servicio de voz (en Chrome, de Google). No
            dictes datos sensibles.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void d.start({ allowCloud: true })} className={cn(chip, "bg-foreground text-background hover:bg-[#2b2b2b]")}>
              Usar ese servicio
            </button>
            <button type="button" onClick={d.dismiss} className={chip}>
              Mejor escribo
            </button>
          </div>
        </div>
      ) : null}
      {d.state === "error" && d.error ? (
        <p role="alert" className="order-4 basis-full px-3 pb-2 text-[13px] text-destructive">
          {d.error}
        </p>
      ) : null}
    </>
  );
}

const chip =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full bg-foreground/[0.06] px-[18px] py-2 text-left text-[15px] font-medium leading-snug outline-none transition-colors hover:bg-foreground/[0.1] focus-visible:ring-2 focus-visible:ring-brand-green-ink";

/** Manda una pregunta. La respuesta se guarda aunque la persona cambie de pantalla mientras llega. */
export function useAsk() {
  const add = useCompanion((s) => s.add);
  const setThinking = useCompanion((s) => s.setThinking);
  const send = useMutation({
    mutationFn: ({ message, history, conversationId }: { message: string; history: ChatEntry["turn"][]; conversationId: string }) => sendChatMessage(message, history, conversationId),
    onSuccess: (r, { conversationId }) => {
      // Si mientras tanto se empezó otra conversación, esta respuesta ya no tiene dónde ir.
      if (useCompanion.getState().conversationId !== conversationId) return;
      add({
        turn: { role: "assistant", content: r.reply },
        proposals: r.proposals,
        notes: [...r.warnings, ...r.rejected],
        links: (r.links ?? []).filter((l) => safeHref(l.href)),
        tools: r.tools,
        actions: (r.actions ?? []).map((a) => (a.link && !safeHref(a.link.href) ? { ...a, link: undefined } : a)),
      });
    },
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => setThinking(false),
  });
  return (question: string) => {
    const message = question.trim().slice(0, MAX);
    const { entries, thinking, conversationId } = useCompanion.getState();
    if (!message || thinking) return;
    setThinking(true);
    add({ turn: { role: "user", content: message } });
    send.mutate({ message, history: entries.map((e) => e.turn), conversationId });
  };
}

/**
 * La conversación con el asistente. Consulta Prestige con los permisos de la sesión (el BFF decide qué se ve).
 * Firmar, aprobar y rechazar siempre los hace la persona; el asistente solo lleva a la pantalla.
 * `canDraft`: solo administradores ven y guardan borradores de flujos y formatos.
 */
export function ChatPanel({ canDraft = false, onLeave }: { canDraft?: boolean; /** Se eligió un enlace: el panel puede quitarse de encima. */ onLeave?: () => void }) {
  const { entries, conversationId, thinking, wantsFocus, focused, restart } = useCompanion();
  const ask = useAsk();
  const [text, setText] = useState("");
  const [interim, setInterim] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wantsFocus) return;
    field.current?.focus({ preventScroll: true });
    focused();
  }, [wantsFocus, focused]);
  useEffect(() => {
    if (entries.length) endRef.current?.scrollIntoView?.({ block: "end" });
  }, [entries.length, thinking]);

  const onDictation = (spoken: string, final: boolean) => {
    if (!final) return setInterim(spoken);
    setInterim("");
    if (spoken) setText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}${spoken}`.slice(0, MAX));
  };

  const submit = () => {
    if (!text.trim() || thinking) return;
    ask(text);
    setText("");
  };

  const examples = [
    "¿Qué tengo pendiente de firmar?",
    "¿Qué formatos puedo llenar?",
    "Pide mis vacaciones del 5 al 9 de enero",
    ...(canDraft ? ["Arma un flujo de gasto: firma quien la pide y, si pasa de 50 mil, finanzas"] : []),
  ];

  return (
    <>
      <div className="-mx-2 min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-2 pb-4" aria-live="polite" aria-busy={thinking}>
        {entries.length === 0 ? (
          <>
            <p className="max-w-[34ch] text-pretty text-lg leading-snug">Pregunta por tus documentos o pide algo. Ve lo mismo que tú y nunca firma, aprueba ni rechaza por ti.</p>
            {canDraft ? <TemplateDrafts compact hideWhenEmpty /> : null}
          </>
        ) : null}
        {entries.map((e, i) => (
          <motion.div key={i} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={SPRING} className="space-y-4">
            {e.turn.role === "user" ? (
              <p className="w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-[22px] rounded-br-md bg-[#e2f0bd] px-5 py-3 text-base">
                <span className="sr-only">Tú: </span>
                {e.turn.content}
              </p>
            ) : (
              <p className="whitespace-pre-wrap break-words text-[17px] leading-relaxed">
                <span className="sr-only">Asistente: </span>
                {e.turn.content}
              </p>
            )}
            {e.links?.length ? (
              <ul className="flex flex-wrap gap-2" aria-label="Enlaces sugeridos">
                {e.links.map((l) => (
                  <li key={l.href}>
                    <Link href={l.href as Route} onClick={onLeave} className={chip}>
                      {l.label} <ArrowUpRight className="size-4" strokeWidth={1.75} aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {e.actions?.map((a, j) => <ActionCard key={`a${j}`} action={a} conversationId={conversationId} />)}
            {e.proposals?.map((p, j) => <ProposalCard key={j} p={p} conversationId={conversationId} />)}
            {e.notes?.map((n) => (
              <p key={n} className="text-sm text-muted-foreground">
                {n}
              </p>
            ))}
            {e.tools?.length ? <p className="text-[13px] text-muted-foreground">Consulté {e.tools.map((t) => TOOL_LABELS[t] ?? t).join(", ")} con tus permisos.</p> : null}
          </motion.div>
        ))}
        {thinking ? (
          <p role="status" className="flex items-center gap-1.5">
            <span className="sr-only">Pensando…</span>
            {[0, 1, 2].map((n) => (
              <motion.span key={n} aria-hidden animate={{ y: [0, -5, 0], opacity: [0.4, 1, 0.4] }} transition={{ duration: 1, repeat: Infinity, delay: n * 0.14 }} className="size-2 rounded-full bg-brand-green-ink" />
            ))}
          </p>
        ) : null}
        <div ref={endRef} />
      </div>

      {entries.length === 0 ? (
        <ul aria-label="Ejemplos" className="flex shrink-0 flex-col items-start gap-2 pb-3.5">
          {examples.map((x) => (
            <li key={x}>
              <button type="button" onClick={() => ask(x)} className={cn(chip, "font-normal")}>
                {x}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <form
        className="shrink-0"
        onSubmit={(ev) => {
          ev.preventDefault();
          submit();
        }}
      >
        <div className="flex flex-wrap items-end gap-1 rounded-[22px] p-2 shadow-[inset_0_0_0_1px_#858d87] transition-shadow duration-200 focus-within:shadow-[inset_0_0_0_2px_var(--brand-green-ink)]">
          <label htmlFor="chat-msg" className="sr-only">
            Mensaje para el asistente
          </label>
          <textarea
            id="chat-msg"
            ref={field}
            rows={1}
            value={interim ? `${text}${text ? " " : ""}${interim}` : text}
            readOnly={Boolean(interim)}
            maxLength={MAX}
            placeholder="Pregunta o pide algo"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            className="order-1 max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-3 py-2.5 text-base leading-6 outline-none [field-sizing:content] placeholder:text-muted-foreground"
          />
          <Dictation onText={onDictation} disabled={thinking} />
          <button
            type="submit"
            aria-label="Enviar"
            disabled={!text.trim() || thinking}
            className="order-3 grid size-11 shrink-0 place-items-center rounded-full bg-foreground text-background outline-none transition-[transform,opacity] duration-200 focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 active:scale-95 disabled:opacity-35"
          >
            <ArrowRight className="size-[18px]" strokeWidth={2} aria-hidden />
          </button>
        </div>
        <div className="mt-2.5 flex items-start justify-between gap-4 text-[13px] leading-snug text-muted-foreground">
          <p>Contesta una IA. Tus datos personales se ocultan y nada se ejecuta sin que lo confirmes.</p>
          {entries.length ? (
            <button type="button" onClick={restart} className="shrink-0 rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink">
              Empezar de nuevo
            </button>
          ) : null}
        </div>
      </form>
    </>
  );
}
