"use client";

import { useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

import { PersonPicker, type Person } from "@/components/formats/person-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { createCase } from "@/services/cases-service";
import { logChatAction, type ChatAction } from "@/services/chat-service";
import { instantiateFormat } from "@/services/formats-service";
import { cancelRequest } from "@/services/signature-requests-service";

const PREFILL_HINT: Record<string, string> = { "user.name": "tu nombre", "user.email": "tu correo", today: "la fecha de hoy" };

interface Done {
  message: string;
  href?: string;
  label?: string;
}

/**
 * Tarjeta de una acción propuesta por el asistente. Nada se ejecuta hasta el clic en «Confirmar», y se ejecuta con las
 * mismas funciones (y por lo tanto las mismas rutas y permisos) que usa el resto de la web.
 */
export function ActionCard({ action, conversationId }: { action: ChatAction; conversationId: string }) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((action.fields ?? []).map((f) => [f.key, f.value])),
  );
  const [asked, setAsked] = useState<Record<string, Person | null>>({});
  const [armed, setArmed] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  const missing = [
    ...(action.fields ?? []).filter((f) => f.required && !f.prefill && !values[f.key]?.trim()).map((f) => f.label),
    ...(action.askSteps ?? []).filter((s) => !asked[s.stepId]).map((s) => s.label),
  ];

  const run = useMutation({
    mutationFn: async (): Promise<Done & { ref?: string }> => {
      if (action.type === "crear_expediente") {
        const c = await createCase({ title: action.payload.title ?? "", folderId: action.payload.folderId });
        return { message: "Expediente creado.", href: "/documentos", label: "Ver en Documentos", ref: c.id };
      }
      if (action.type === "cancelar_solicitud") {
        await cancelRequest(action.payload.requestId ?? "");
        return { message: "Solicitud cancelada.", href: action.link?.href, label: action.link?.label, ref: action.payload.requestId };
      }
      const askedSigners = Object.fromEntries(
        Object.entries(asked)
          .filter((e): e is [string, Person] => e[1] !== null)
          .map(([k, p]) => [k, { signerId: p.signerId, name: p.name, email: p.email }]),
      );
      const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ""));
      const r = await instantiateFormat(action.payload.templateId ?? "", { values: filled, askedSigners, title: action.payload.title });
      return { message: "Enviado a firma.", href: `/documents/${r.documentId}`, label: "Ver documento", ref: r.signatureRequestId };
    },
    onSuccess: (r) => {
      setDone(r);
      void logChatAction({ type: action.type, ok: true, ref: r.ref, conversationId });
      void queryClient.invalidateQueries();
      toast.success(r.message);
    },
    onError: (e: Error) => {
      setArmed(false);
      void logChatAction({ type: action.type, ok: false, conversationId });
      toast.error(e.message);
    },
  });

  return (
    <article className="space-y-2 rounded-lg border border-border bg-background p-3" aria-label={`Acción propuesta: ${action.title}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">Por confirmar</span>
        <h3 className="text-sm font-semibold">{action.title}</h3>
      </div>
      {action.summary.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-sm">
          {action.summary.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : null}
      {action.warnings.map((w) => (
        <p key={w} className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {w}
        </p>
      ))}

      {action.ready && !done && action.fields?.length ? (
        <fieldset className="space-y-2" disabled={run.isPending}>
          <legend className="text-xs font-medium text-muted-foreground">Revisa los datos antes de enviar</legend>
          {action.fields.map((f) => {
            const id = `chat-${conversationId}-${action.payload.templateId}-${f.key}`;
            const label = `${f.label}${f.required && !f.prefill ? " *" : ""}`;
            return (
              <div key={f.key} className="space-y-1">
                <label htmlFor={id} className="text-xs font-medium">
                  {label}
                </label>
                {f.type === "select" ? (
                  <Select id={id} value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}>
                    <option value="">Elige…</option>
                    {(f.options ?? []).map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    id={id}
                    type={f.type === "date" ? "date" : f.type === "number" ? "number" : "text"}
                    value={values[f.key] ?? ""}
                    placeholder={f.prefill ? `Si lo dejas vacío se usa ${PREFILL_HINT[f.prefill] ?? "el valor del formato"}` : undefined}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                )}
              </div>
            );
          })}
          {action.askSteps?.map((s) => (
            <div key={s.stepId} className="space-y-1">
              <p className="text-xs font-medium">
                {s.label}: {s.prompt}
                {s.hint ? <span className="font-normal text-muted-foreground"> (mencionaste a {s.hint})</span> : null}
              </p>
              <PersonPicker label={s.prompt} value={asked[s.stepId] ?? null} onChange={(p) => setAsked((a) => ({ ...a, [s.stepId]: p }))} />
            </div>
          ))}
        </fieldset>
      ) : null}

      {done ? (
        <p role="status" className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
          <CheckCircle2 className="size-4" aria-hidden /> {done.message}
          {done.href ? (
            <Link href={done.href as Route} className="inline-flex items-center gap-1 underline underline-offset-2">
              {done.label ?? "Abrir"} <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          ) : null}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {action.ready ? (
            armed ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant={action.destructive ? "destructive" : "default"}
                  disabled={run.isPending}
                  onClick={() => run.mutate()}
                >
                  {run.isPending ? "Ejecutando…" : action.destructive ? "Sí, confirmar" : "Confirmar"}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={run.isPending} onClick={() => setArmed(false)}>
                  No
                </Button>
              </>
            ) : (
              <Button type="button" size="sm" variant={action.destructive ? "destructive" : "default"} disabled={missing.length > 0} onClick={() => setArmed(true)}>
                {action.destructive ? "Cancelar solicitud…" : "Revisar y confirmar"}
              </Button>
            )
          ) : null}
          {action.link ? (
            <Link href={action.link.href as Route} className="inline-flex items-center gap-1 text-xs font-medium underline underline-offset-2">
              {action.ready ? action.link.label : `Terminar en la pantalla: ${action.link.label}`} <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          ) : null}
          {action.ready && missing.length ? <span className="text-xs text-muted-foreground">Falta: {missing.join(", ")}</span> : null}
          {armed && !run.isPending ? (
            <span role="alert" className="basis-full text-xs font-medium">
              {action.destructive ? "Esta acción no se puede deshacer. ¿Confirmas?" : "Se ejecutará con tu cuenta. ¿Confirmas?"}
            </span>
          ) : null}
        </div>
      )}
    </article>
  );
}
