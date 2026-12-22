"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, CheckCircle2, MessageSquareText, Mic, MicOff, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/libs/utils";
import { describeWhen, describeWho } from "@/libs/flow";
import { useDictation } from "@/hooks/use-dictation";
import { saveChatDraft, sendChatMessage, type ChatAction, type ChatLink, type ChatProposal, type ChatTurn, type SavedDraft } from "@/services/chat-service";

import { ActionCard } from "@/components/chat/action-card";
import { TemplateDrafts } from "@/components/chat/template-drafts";

export const AI_NOTICE = "Borrador generado por IA; requiere revisión humana";

const MAX = 2000;
const newConversationId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now()));

interface Entry {
  turn: ChatTurn;
  proposals?: ChatProposal[];
  notes?: string[];
  links?: ChatLink[];
  tools?: string[];
  actions?: ChatAction[];
}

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
    <article className="space-y-2 rounded-lg border border-border bg-background p-3" aria-label={`Propuesta: ${p.name}`}>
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

const inputClass =
  "flex min-h-11 w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50";

function DictationButton({ onText, disabled }: { onText: (text: string, final: boolean) => void; disabled?: boolean }) {
  const d = useDictation(onText);
  if (!d.supported) return null;
  const listening = d.state === "listening";
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={listening ? "default" : "outline"}
        disabled={disabled || d.state === "preparing"}
        aria-pressed={listening}
        aria-label={listening ? "Detener dictado" : "Dictar con el micrófono"}
        onClick={() => (listening ? d.stop() : void d.start())}
      >
        {listening ? <MicOff aria-hidden /> : <Mic aria-hidden />}
        {listening ? "Detener" : d.state === "preparing" ? "Preparando…" : "Dictar"}
      </Button>
      {listening ? (
        <span role="status" className="text-xs text-muted-foreground">
          Escuchando{d.local ? " · se transcribe en tu equipo" : " · servicio de voz del navegador"}
        </span>
      ) : null}
      {d.state === "needs-consent" ? (
        <div role="alertdialog" aria-label="Permiso para dictar" className="basis-full space-y-2 rounded-md border border-border bg-muted p-2.5 text-xs">
          <p>
            Este navegador no puede transcribir en tu equipo. Si continúas, el navegador envía el audio a su propio servicio de voz
            (en Chrome, de Google). No dictes datos sensibles.
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={() => void d.start({ allowCloud: true })}>
              Usar el servicio del navegador
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={d.dismiss}>
              Mejor escribo
            </Button>
          </div>
        </div>
      ) : null}
      {d.state === "error" && d.error ? (
        <span role="alert" className="text-xs text-destructive">
          {d.error}
        </span>
      ) : null}
    </>
  );
}

/**
 * Asistente de IA en un panel lateral. Consulta Prestige con los permisos de la sesión (el BFF decide qué se ve).
 * Firmar, aprobar y rechazar siempre los hace la persona; el asistente solo lleva a la pantalla.
 * `canDraft`: solo administradores ven y guardan borradores de flujos y formatos.
 */
export function ChatPanel({ canDraft = false }: { canDraft?: boolean }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [text, setText] = useState("");
  const [interim, setInterim] = useState("");
  const [conversationId] = useState(newConversationId);
  const endRef = useRef<HTMLDivElement>(null);

  const send = useMutation({
    mutationFn: (message: string) => sendChatMessage(message, entries.map((e) => e.turn), conversationId),
    onSuccess: (r) =>
      setEntries((prev) => [
        ...prev,
        {
          turn: { role: "assistant", content: r.reply },
          proposals: r.proposals,
          notes: [...r.warnings, ...r.rejected],
          links: (r.links ?? []).filter((l) => safeHref(l.href)),
          tools: r.tools,
          actions: (r.actions ?? []).map((a) => (a.link && !safeHref(a.link.href) ? { ...a, link: undefined } : a)),
        },
      ]),
    onError: (e: Error) => toast.error(e.message),
  });

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [entries.length, send.isPending]);

  const onDictation = (spoken: string, final: boolean) => {
    if (!final) return setInterim(spoken);
    setInterim("");
    if (spoken) setText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}${spoken}`.slice(0, MAX));
  };

  // La página del documento trae su propia barra abajo: en pantallas angostas el botón sube para no taparla.
  const raised = /^\/(documents\/[^/]+|inbox\/firmar)$/.test(usePathname() ?? "");

  const submit = () => {
    const message = text.trim();
    if (!message || send.isPending) return;
    setEntries((prev) => [...prev, { turn: { role: "user", content: message } }]);
    setText("");
    send.mutate(message);
  };

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          type="button"
          className={cn("fixed bottom-5 right-5 z-40 h-12 rounded-full bg-primary px-5 text-brand-carbon shadow-elevated hover:bg-primary/90", raised && "max-xl:bottom-[104px]")}
          aria-label="Abrir el asistente de IA"
        >
          <MessageSquareText aria-hidden /> Asistente
        </Button>
      </SheetTrigger>
      <SheetContent title="Asistente de IA">
        <div className="flex items-start justify-between gap-3 border-b border-border p-4">
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold">Asistente de IA</h2>
            <AiDraftLabel />
            <p className="text-xs text-muted-foreground">
              Consulta y prepara acciones con tus mismos permisos; nada se ejecuta sin tu confirmación. No firma, aprueba ni rechaza:
              eso siempre lo haces tú.
            </p>
          </div>
          <SheetClose asChild>
            <Button type="button" variant="outline" size="sm">
              Cerrar
            </Button>
          </SheetClose>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite" aria-busy={send.isPending}>
          {canDraft ? <TemplateDrafts compact /> : null}
          {entries.length === 0 ? (
            <div className="space-y-1 text-sm text-muted-foreground">
              <p>Puedes preguntar, por ejemplo:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                <li>«¿Qué tengo pendiente de firmar?»</li>
                <li>«¿Por qué no avanza el contrato que envié ayer?»</li>
                <li>«¿Qué formatos puedo llenar?»</li>
                <li>«Pide mis vacaciones del 5 al 9 de enero.»</li>
                {canDraft ? <li>«Arma un flujo de gasto: firma quien la pide y, si pasa de 50 mil, finanzas.»</li> : null}
              </ul>
            </div>
          ) : null}
          {entries.map((e, i) => (
            <div key={i} className="space-y-2">
              <p className={e.turn.role === "user" ? "ml-8 rounded-lg bg-secondary p-2.5 text-sm text-secondary-foreground" : "mr-4 rounded-lg bg-muted p-2.5 text-sm"}>
                <span className="sr-only">{e.turn.role === "user" ? "Tú: " : "Asistente: "}</span>
                {e.turn.content}
              </p>
              {e.tools?.length ? (
                <p className="text-xs text-muted-foreground">Consulté {e.tools.map((t) => TOOL_LABELS[t] ?? t).join(", ")} con tus permisos.</p>
              ) : null}
              {e.links?.length ? (
                <ul className="flex flex-wrap gap-2" aria-label="Enlaces sugeridos">
                  {e.links.map((l) => (
                    <li key={l.href}>
                      <Link
                        href={l.href as Route}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs font-medium hover:bg-muted"
                      >
                        {l.label} <ArrowUpRight className="size-3.5" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
              {e.notes?.map((n) => (
                <p key={n} className="text-xs text-muted-foreground">
                  {n}
                </p>
              ))}
              {e.actions?.map((a, j) => <ActionCard key={`a${j}`} action={a} conversationId={conversationId} />)}
              {e.proposals?.map((p, j) => <ProposalCard key={j} p={p} conversationId={conversationId} />)}
            </div>
          ))}
          {send.isPending ? <p className="text-sm text-muted-foreground">Pensando…</p> : null}
          <div ref={endRef} />
        </div>

        <form
          className="space-y-2 border-t border-border p-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            submit();
          }}
        >
          <label htmlFor="chat-msg" className="sr-only">
            Mensaje para el asistente
          </label>
          <textarea
            id="chat-msg"
            className={inputClass}
            rows={2}
            value={text}
            maxLength={MAX}
            placeholder={canDraft ? "Pregunta o describe el flujo o formato que necesitas" : "Pregunta por tus pendientes, envíos o documentos"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {interim ? (
            <p className="text-xs italic text-muted-foreground" aria-live="polite">
              {interim}…
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <DictationButton onText={onDictation} disabled={send.isPending} />
              <span className="text-xs text-muted-foreground">Los datos personales se ocultan antes de enviarse.</span>
            </div>
            <Button type="submit" size="sm" disabled={!text.trim() || send.isPending}>
              <Send aria-hidden /> Enviar
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
