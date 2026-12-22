"use client";

import { useState } from "react";
import { Check, Copy, Minus, X } from "lucide-react";

import { HashChip } from "@/components/evidence/hash-chip";
import { auditLabel } from "@/libs/envelope-status";
import { OFFLINE_VERIFY_COMMAND, custodyLabel, type CheckRow } from "@/libs/evidence-checks";
import type { ChainOfCustodyEvent } from "@/libs/types";
import { cn } from "@/libs/utils";

const when = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const STATE = { pass: { icon: Check, word: "Correcto" }, fail: { icon: X, word: "Falló" }, absent: { icon: Minus, word: "No aplica" } } as const;

/** Una fila por comprobación que el servidor hizo; el dato que la respalda va debajo. */
export function CheckList({ rows, detail = {} }: { rows: CheckRow[]; detail?: Partial<Record<CheckRow["id"], React.ReactNode>> }) {
  return (
    <ul aria-label="Comprobaciones" className="space-y-4 py-5">
      {rows.map((row) => {
        const { icon: Icon, word } = STATE[row.state];
        return (
          <li key={row.id} className="grid grid-cols-[20px_minmax(0,1fr)] gap-3">
            <Icon className={cn("mt-0.5 size-[18px]", row.state === "pass" ? "text-brand-green-ink" : row.state === "fail" ? "text-destructive" : "text-muted-foreground")} strokeWidth={2.4} aria-hidden />
            <div className="min-w-0">
              <p className="text-[15px] font-medium leading-snug">
                {row.title}
                <span className={row.state === "pass" ? "sr-only" : "font-normal text-muted-foreground"}>. {word}</span>
              </p>
              <p className="text-sm leading-snug text-muted-foreground">{row.description}</p>
              {detail[row.id] ? <div className="mt-2">{detail[row.id]}</div> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Steps({ items }: { items: { text: string; detail: string; hash?: string }[] }) {
  return (
    <ol className="space-y-4 py-5">
      {items.map((it, i) => (
        <li key={i} className="grid grid-cols-[9px_minmax(0,1fr)_auto] items-start gap-3.5">
          <span aria-hidden className="mt-[7px] size-[9px] rounded-full bg-primary" />
          <div className="min-w-0">
            <p className="break-words text-[15px] leading-snug">{it.text}</p>
            <p className="text-[13px] tabular-nums text-muted-foreground">{it.detail}</p>
          </div>
          {it.hash ? <HashChip value={it.hash} head={6} tail={0} label="la huella de este paso" /> : null}
        </li>
      ))}
    </ol>
  );
}

/** Cadena de custodia: quién hizo qué y la huella del documento después de cada paso, para poder cotejarla. */
export function CustodySteps({ custody, nameOf }: { custody: ChainOfCustodyEvent[]; nameOf: (actorId: string) => string }) {
  return (
    <Steps
      items={custody.map((e) => ({
        text: e.action === "SIGNATURE_APPLIED" ? `${nameOf(e.actorId)} firmó` : `${custodyLabel(e.action)}: ${nameOf(e.actorId)}`,
        detail: when.format(new Date(e.at)),
        hash: e.hashAfter,
      }))}
    />
  );
}

export function EventSteps({ events, nameOf }: { events: { action: string; actorId: string; actorName?: string | null; createdAt: string }[]; nameOf: (actorId: string) => string }) {
  return <Steps items={events.map((e) => ({ text: auditLabel(e.action), detail: `${e.actorName?.trim() || nameOf(e.actorId)}, ${when.format(new Date(e.createdAt))}` }))} />;
}

export function ConsentSteps({ consents, nameOf }: { consents: { signerId: string; textVersion: string; acceptedAt: string }[]; nameOf: (actorId: string) => string }) {
  return <Steps items={consents.map((c) => ({ text: `${nameOf(c.signerId)} aceptó firmar`, detail: `Versión ${c.textVersion}, ${when.format(new Date(c.acceptedAt))}` }))} />;
}

/** El expediente en ZIP lleva su propio verificador, que corre sin conexión con Node. */
export function OfflineCheck() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(OFFLINE_VERIFY_COMMAND);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* El portapapeles puede estar bloqueado: el comando sigue visible para copiarlo a mano. */
    }
  }

  return (
    <div className="py-5">
      <p className="mb-3 text-sm text-muted-foreground">Dentro del ZIP, en una terminal:</p>
      <div className="flex items-center gap-2 rounded-[14px] bg-foreground py-1.5 pl-4 pr-1.5 text-background">
        <code className="min-w-0 flex-1 break-words font-mono text-[13px] leading-relaxed">{OFFLINE_VERIFY_COMMAND}</code>
        <button
          type="button"
          onClick={copy}
          aria-label="Copiar comando"
          className="grid size-11 shrink-0 place-items-center rounded-full outline-none transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-primary"
        >
          {copied ? <Check className="size-[17px]" aria-hidden /> : <Copy className="size-[17px]" strokeWidth={1.7} aria-hidden />}
        </button>
      </div>
      <p className="mt-3 text-[13px] leading-snug text-muted-foreground" aria-live="polite">
        {copied ? "Comando copiado." : "Requiere Node.js y no se conecta a Prestige. El LEEME.txt del ZIP explica cada comprobación."}
      </p>
    </div>
  );
}
