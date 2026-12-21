"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo } from "react";
import { motion, type Variants } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CircleAlert, CircleCheck, Send } from "lucide-react";

import { AppShell, EASE_OUT } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { groupEnvelopes, statusSentence, type EnvelopeRow } from "@/libs/envelope-status";
import { actionQueue, dueLabel, type ActionItem, type OverviewAttention } from "@/libs/overview";
import { agendaWhen, greeting, pendingPhrase, todayLabel } from "@/libs/overview-copy";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { fetchInbox, fetchSent } from "@/services/inbox-service";
import { useSession } from "@/store/session-store";

interface Summary {
  requests: number;
  completed: number;
  pendingTasks: number;
  runs: number;
}
interface Health {
  postgres: boolean;
  objectStorage: boolean;
  temporalAddress: string;
}
interface OverviewData {
  attention: OverviewAttention;
}

const OPERATOR_ROLES = ["sender", "rh", "admin"];
const QUEUE_LIMIT = 6;
const IN_PROGRESS_LIMIT = 4;

/** Lo que vence antes va primero; lo que no vence, al final. */
const byDue = (a: EnvelopeRow, b: EnvelopeRow) => {
  const ta = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY;
  const tb = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY;
  return ta - tb;
};

/** Entrada de la casa: sube un poco y pasa de desenfocado a nítido, en cascada. */
const rise: Variants = {
  hidden: { opacity: 0, y: 14, filter: "blur(6px)" },
  show: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: 0.8, ease: EASE_OUT } },
};
const stagger: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.07, delayChildren: 0.05 } } };

export default function OverviewPage() {
  const { signerId, roles, tenantId, name } = useSession();
  const isOperator = roles.some((r) => OPERATOR_ROLES.includes(r));
  const canOnboard = roles.includes("rh") || roles.includes("admin");

  const inbox = useQuery({ queryKey: ["inbox", signerId, tenantId], queryFn: () => fetchInbox(signerId) });
  const sent = useQuery({ queryKey: ["sent", signerId, tenantId], queryFn: () => fetchSent(signerId) });
  const board = useQuery({
    queryKey: ["ops-overview"],
    queryFn: () => apiClient.get<OverviewData>("/operations/overview"),
    enabled: isOperator,
  });
  const summary = useQuery({
    queryKey: ["ops-summary"],
    queryFn: () => apiClient.get<Summary>("/operations/summary"),
    enabled: isOperator,
  });
  const health = useQuery({
    queryKey: ["ops-health"],
    queryFn: () => apiClient.get<Health>("/operations/health"),
    enabled: isOperator,
  });

  const groups = useMemo(() => groupEnvelopes(inbox.data, sent.data), [inbox.data, sent.data]);
  const attention = board.data?.attention;
  const signRows = useMemo(() => [...groups.action].sort(byDue), [groups.action]);
  const dueById = useMemo(
    () => new Map(signRows.map((r) => [`firma-${r.signatureRequestId}`, r.expiresAt] as const)),
    [signRows],
  );
  const actions = useMemo(
    () =>
      actionQueue({
        sign: signRows,
        review: attention?.reviewOnboarding ?? [],
        broken: attention?.brokenRuns ?? [],
      }),
    [signRows, attention],
  );
  const inProgress = useMemo(() => [...groups.sent].sort(byDue), [groups.sent]);

  const loading = inbox.isLoading || (isOperator && board.isLoading);
  // Si algo no cargó no se puede afirmar que todo está al día.
  const failed = inbox.isError || sent.isError || (isOperator && board.isError);
  const first = actions[0];
  const firstName = name.split(" ")[0] ?? "";
  const phrase = pendingPhrase(actions.length);
  const firstDue = first ? dueLabel(dueById.get(first.id as `firma-${string}`)) : null;

  return (
    <AppShell title="Inicio">
      <motion.div className="mx-auto max-w-[1280px]" data-tour="overview" initial="hidden" animate="show" variants={stagger}>
        <section className="flex flex-wrap items-center gap-x-12 gap-y-8 pb-12 pt-2 sm:pt-6">
          <motion.div variants={rise} className="min-w-0 flex-[999_1_560px]">
            <p className="mb-4 text-[15px] text-muted-foreground">{todayLabel(new Date())}</p>
            {loading ? (
              <Skeleton className="h-28 w-full max-w-xl rounded-2xl" />
            ) : failed ? (
              <h1 className="text-balance text-4xl font-medium leading-[1.06] tracking-[-0.03em] sm:text-5xl">No se pudo cargar tu resumen</h1>
            ) : (
              <h1 className="max-w-[19ch] text-balance text-[clamp(2.4rem,5vw,4rem)] font-medium leading-[1.06] tracking-[-0.032em]">
                {greeting(new Date())}
                {firstName ? `, ${firstName}` : ""}.{" "}
                {phrase.lead ? <span className="font-light italic text-muted-foreground">{phrase.lead}</span> : null}
                {phrase.lead ? " " : ""}
                {phrase.rest}
              </h1>
            )}
            <p className="mt-5 max-w-[52ch] text-pretty text-[17px] leading-relaxed text-muted-foreground">
              {failed
                ? "Revisa tu conexión e inténtalo de nuevo. Mientras no cargue, no podemos decirte que todo esté al día."
                : loading
                  ? " "
                  : first
                    ? `Lo más urgente: ${first.title}${firstDue && firstDue.tone !== "none" ? `, que vence ${firstDue.text.toLowerCase()}` : ""}.`
                    : "Cuando algo necesite tu firma o tu revisión, aparecerá aquí en orden de urgencia."}
            </p>
            {canOnboard ? (
              <div className="mt-6">
                <Button asChild variant="outline" className="rounded-full px-5">
                  <Link href="/onboarding">Nueva alta</Link>
                </Button>
              </div>
            ) : null}
          </motion.div>

          <motion.figure variants={rise} className="m-0 flex-[1_1_320px]">
            <div className="rounded-3xl bg-foreground/[0.04] p-1.5 shadow-[inset_0_0_0_1px_rgb(25_25_25/0.05)]">
              <div className="flex items-center gap-5 rounded-[1.15rem] bg-background p-4 pr-6 shadow-[0_1px_2px_rgb(25_25_25/0.04),0_14px_30px_-22px_rgb(25_25_25/0.4)]">
                {/* eslint-disable-next-line @next/next/no-img-element -- ilustración de marca estática */}
                <img src="/brand/evidence-seal.jpg" alt="" width={96} height={96} className="size-24 shrink-0 rounded-2xl object-cover" />
                <figcaption className="min-w-0">
                  <p className="text-base font-semibold tracking-tight">Todo lo firmado se puede comprobar</p>
                  <p className="mt-1.5 text-sm leading-snug text-muted-foreground">
                    {summary.data && summary.data.completed > 0
                      ? `${summary.data.completed} ${summary.data.completed === 1 ? "expediente completado" : "expedientes completados"}, cada uno con PDF congelado y bitácora encadenada.`
                      : "Cada expediente guarda el PDF congelado y una bitácora encadenada."}
                  </p>
                  <Link
                    href={"/verificar" as Route}
                    className="mt-2.5 inline-block rounded-sm text-[13px] font-medium underline decoration-primary decoration-2 underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Abrir el verificador
                  </Link>
                </figcaption>
              </div>
            </div>
          </motion.figure>
        </section>

        <section className="flex flex-wrap items-start gap-x-14 gap-y-12">
          <motion.div variants={rise} className="min-w-0 flex-[999_1_560px]" aria-labelledby="agenda">
            <div className="mb-3.5 flex items-baseline justify-between gap-4">
              <h2 id="agenda" className="flex items-baseline gap-2 text-[22px] font-semibold tracking-[-0.015em]">
                Tu agenda
                {!loading && actions.length > 0 ? (
                  <span className="text-base font-normal tabular-nums text-muted-foreground">{actions.length}</span>
                ) : null}
              </h2>
              <Link href={"/inbox?ver=accion" as Route} className="rounded-sm text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                Ver la Bandeja
              </Link>
            </div>
            <Agenda
              items={actions}
              dueById={dueById}
              loading={loading}
              failed={failed}
              onRetry={() => {
                void inbox.refetch();
                void sent.refetch();
                if (isOperator) void board.refetch();
              }}
            />
          </motion.div>

          <motion.aside variants={rise} aria-labelledby="curso" className="min-w-0 flex-[1_1_340px]">
            <div className="mb-3.5 flex items-baseline justify-between gap-4">
              <h2 id="curso" className="text-[22px] font-semibold tracking-[-0.015em]">
                Esperando a otros
              </h2>
              {inProgress.length > IN_PROGRESS_LIMIT ? (
                <Link href={"/inbox?ver=enviados" as Route} className="rounded-sm text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                  Los {inProgress.length}
                </Link>
              ) : null}
            </div>
            <Waiting rows={inProgress.slice(0, IN_PROGRESS_LIMIT)} loading={inbox.isLoading || sent.isLoading} failed={sent.isError} onRetry={() => sent.refetch()} />
          </motion.aside>
        </section>

        {isOperator ? <SystemLine health={health.data} loading={health.isLoading} failed={health.isError} summary={summary.data} /> : null}
      </motion.div>
    </AppShell>
  );
}

/** La agenda: lo más urgente primero. La primera fila pesa más (tarjeta blanca y botón con relleno). */
function Agenda({
  items,
  dueById,
  loading,
  failed,
  onRetry,
}: {
  items: ActionItem[];
  dueById: Map<`firma-${string}`, string | null | undefined>;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div className="space-y-2" aria-busy>
        <Skeleton className="h-24 rounded-2xl" />
        <Skeleton className="h-20 rounded-2xl" />
        <Skeleton className="h-20 rounded-2xl" />
      </div>
    );
  }
  if (failed && items.length === 0) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-background p-5 text-sm shadow-card">
        <CircleAlert className="size-5 shrink-0 text-destructive" aria-hidden />
        <span>No pudimos cargar lo que requiere tu acción.</span>
        <Button size="sm" variant="outline" onClick={onRetry} className="rounded-full">
          Reintentar
        </Button>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<CircleCheck />}
        title="Nada requiere tu acción"
        description="Cuando algo necesite tu firma o tu revisión, aparecerá aquí con un botón para resolverlo."
        className="rounded-2xl bg-background py-10 shadow-card"
      />
    );
  }
  const shown = items.slice(0, QUEUE_LIMIT);
  return (
    <>
      <motion.ol className="flex flex-col gap-1.5" variants={stagger} initial="hidden" animate="show">
        {shown.map((item, i) => (
          <motion.li key={item.id} variants={rise}>
            <AgendaRow item={item} due={dueById.get(item.id as `firma-${string}`)} lead={i === 0} />
          </motion.li>
        ))}
      </motion.ol>
      {items.length > QUEUE_LIMIT ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Hay {items.length - QUEUE_LIMIT} más.{" "}
          <Link href={"/inbox?ver=accion" as Route} className="underline underline-offset-4">
            Verlos en la Bandeja
          </Link>
        </p>
      ) : null}
    </>
  );
}

const KIND_TEXT = { firmar: "Firma", alta: "Alta de identidad", flujo: "Flujo detenido" } as const;

function AgendaRow({ item, due, lead }: { item: ActionItem; due?: string | null; lead: boolean }) {
  const when = agendaWhen(due);
  return (
    <div
      className={cn(
        "group/row grid grid-cols-1 items-center gap-x-5 gap-y-3 rounded-2xl px-5 transition-[background-color,transform,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] sm:grid-cols-[5.75rem_minmax(0,1fr)_auto]",
        lead
          ? "bg-background py-5 shadow-[0_1px_2px_rgb(25_25_25/0.04),0_14px_30px_-24px_rgb(25_25_25/0.45)]"
          : "py-4 hover:translate-x-1 hover:bg-background hover:shadow-card",
      )}
    >
      <div>
        <p className={cn("font-semibold tabular-nums tracking-[-0.02em]", lead ? "text-[22px]" : "text-[15px]")}>{when.primary}</p>
        <p className={cn("mt-0.5 text-xs", when.tone === "overdue" || when.tone === "soon" ? "font-medium text-destructive" : "text-muted-foreground")}>
          {when.secondary}
        </p>
      </div>
      <div className="min-w-0">
        <p className={cn("font-semibold leading-snug tracking-[-0.01em]", lead ? "text-lg" : "text-base")}>{item.title}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {KIND_TEXT[item.kind]}. {item.detail}
        </p>
      </div>
      {lead ? (
        <Link
          href={item.href as never}
          className="group/cta flex h-11 w-fit items-center gap-2.5 justify-self-start rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] sm:justify-self-end"
        >
          {item.cta}
          <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/cta:translate-x-0.5 group-hover/cta:scale-105">
            <ArrowRight className="size-3.5" strokeWidth={2.25} aria-hidden />
          </span>
        </Link>
      ) : (
        <Button asChild variant="outline" className="h-10 w-fit justify-self-start rounded-full px-5 sm:justify-self-end">
          <Link href={item.href as never}>{item.cta}</Link>
        </Button>
      )}
    </div>
  );
}

/** Lo que espera a otros: una tarjeta por envío con su avance por firmante. */
function Waiting({ rows, loading, failed, onRetry }: { rows: EnvelopeRow[]; loading: boolean; failed: boolean; onRetry: () => void }) {
  if (loading) {
    return (
      <div className="space-y-1.5 rounded-3xl bg-foreground/[0.04] p-1.5" aria-busy>
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-[1.15rem] bg-background" />
        ))}
      </div>
    );
  }
  if (failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-background p-5 text-sm shadow-card">
        <span>No pudimos cargar tus envíos.</span>
        <Button size="sm" variant="outline" onClick={onRetry} className="rounded-full">
          Reintentar
        </Button>
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Send />}
        title="Nada espera a otros"
        description="Cuando envíes un documento a firma, aquí verás quién falta y cuándo vence."
        className="rounded-2xl bg-background py-10 shadow-card"
      />
    );
  }
  return (
    <ul className="flex flex-col gap-1.5 rounded-3xl bg-foreground/[0.04] p-1.5">
      {rows.map((row) => {
        const signers = row.signers ?? [];
        const due = dueLabel(row.expiresAt);
        return (
          <li key={row.signatureRequestId}>
            <Link
              href={`/documents/${row.documentId}`}
              className="block rounded-[1.15rem] bg-background px-5 py-4 shadow-[0_1px_2px_rgb(25_25_25/0.04)] outline-none transition-[transform,box-shadow] duration-[400ms] ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:shadow-[0_1px_2px_rgb(25_25_25/0.05),0_22px_40px_-22px_rgb(25_25_25/0.35)] focus-visible:ring-2 focus-visible:ring-ring"
            >
              <p className="truncate text-[15px] font-semibold">{row.caseTitle || row.documentTitle}</p>
              {signers.length > 0 ? (
                <div className="mb-2.5 mt-3 flex gap-1" aria-hidden>
                  {signers.map((s, i) => (
                    <span key={`${s.signerId}-${i}`} className="h-[3px] flex-1 overflow-hidden rounded-full bg-[#dfe2dc]">
                      {s.status === "FIRMADO" ? (
                        <motion.span
                          className="block h-full origin-left rounded-full bg-primary"
                          initial={{ scaleX: 0 }}
                          animate={{ scaleX: 1 }}
                          transition={{ duration: 1.1, ease: EASE_OUT, delay: 0.45 + i * 0.12 }}
                        />
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="h-2" />
              )}
              <p className="text-[13px] text-muted-foreground">
                {statusSentence(row)}
                {due.tone !== "none" ? `. Vence ${due.text.toLowerCase()}` : ""}.
              </p>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** El sistema en una línea: el punto late solo si todo está en orden; si algo falla, se dice en rojo. */
function SystemLine({
  health,
  loading,
  failed,
  summary,
}: {
  health: Health | undefined;
  loading: boolean;
  failed: boolean;
  summary: Summary | undefined;
}) {
  const ok = !!health && health.postgres && health.objectStorage && !failed;
  return (
    <motion.footer
      variants={rise}
      className="mt-14 flex flex-wrap items-center justify-between gap-4 border-t border-foreground/10 pt-5 text-sm text-muted-foreground"
    >
      <p>
        {summary ? (
          <>
            Llevas <strong className="font-semibold text-foreground">{summary.requests}</strong>{" "}
            {summary.requests === 1 ? "solicitud" : "solicitudes"} y{" "}
            <strong className="font-semibold text-foreground">{summary.completed}</strong>{" "}
            {summary.completed === 1 ? "completada" : "completadas"}.
          </>
        ) : (
          " "
        )}
      </p>
      <p className="flex items-center gap-2.5">
        {loading ? (
          "Revisando el sistema…"
        ) : ok ? (
          <>
            <span className="relative flex size-2" aria-hidden>
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/60 motion-reduce:hidden" />
              <span className="relative inline-flex size-2 rounded-full bg-primary" />
            </span>
            Sistema en orden
          </>
        ) : (
          <span className="flex items-center gap-2 font-medium text-destructive">
            <CircleAlert className="size-4" aria-hidden /> Hay servicios con problemas
          </span>
        )}
        <Link href="/configuracion/operacion" className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          Operación
        </Link>
      </p>
    </motion.footer>
  );
}
