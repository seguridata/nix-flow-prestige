"use client";

import Link from "next/link";
import type { Route } from "next";
import { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Inbox, Search } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { EASE_OUT } from "@/libs/motion";
import { EvidencePanel } from "@/components/inbox/evidence-panel";
import { OutOfOfficeCard } from "@/components/inbox/out-of-office-card";
import { SignerBars } from "@/components/inbox/signer-bars";
import { StatusFilter, type FilterOption } from "@/components/inbox/status-filter";
import { usePagedInbox } from "@/components/inbox/use-paged-inbox";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { PillCta, Tag } from "@/components/ui/pill-cta";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ENVELOPE_CATEGORIES,
  envelopeKind,
  groupEnvelopes,
  isClosedStatus,
  statusSentence,
  type EnvelopeCategory,
  type EnvelopeRow,
} from "@/libs/envelope-status";
import { agendaWhen, pendingPhrase } from "@/libs/overview-copy";
import { cn } from "@/libs/utils";
import { filterInboxItems, mergeInboxPages } from "@/services/inbox-service";
import { cancelRequest } from "@/services/signature-requests-service";
import { useSession } from "@/store/session-store";

type View = "all" | EnvelopeCategory;

/** La categoría vive en la URL (`/inbox?ver=enviados`) para poder enlazarla y para que /sent y /tasks lleguen filtrados. */
const VIEW_PARAM: Record<View, string> = {
  all: "todo",
  action: "accion",
  waiting: "espera",
  sent: "enviados",
  closed: "terminados",
};
const viewFromParam = (value: string | null): View =>
  (Object.entries(VIEW_PARAM).find(([, v]) => v === value)?.[0] as View | undefined) ?? "all";

/** Encabezado de cada sección de la Bandeja (en segunda persona, como el resto de la página). */
const SECTION_TITLE: Record<EnvelopeCategory, string> = {
  action: "Requieren tu acción",
  waiting: "En espera de otros",
  sent: "Enviados por ti",
  closed: "Terminados",
};

/** Lo que vence antes va primero; lo que no vence, al final. */
const byDue = (a: EnvelopeRow, b: EnvelopeRow) => {
  const ta = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY;
  const tb = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY;
  return ta - tb;
};

const closedDate = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });

/**
 * Una fila de la Bandeja: a la izquierda cuándo (la hora o el día y cuánto falta), al centro qué y en qué punto va, a
 * la derecha qué es (o la barra de firmas si espera a otros). La seleccionada se eleva y se le dibuja el filo verde,
 * que se desliza de una fila a otra. El clic la abre en el lector; en pantallas chicas, la acción va en la propia fila.
 */
function InboxRow({ row, index, selected, onSelect }: { row: EnvelopeRow; index: number; selected: boolean; onSelect: () => void }) {
  const reduce = useReducedMotion();
  const open = !isClosedStatus(row.status);
  const when = open ? agendaWhen(row.expiresAt) : null;
  const kind = envelopeKind(row);
  const signers = row.signers ?? [];
  const waitingOthers = open && !row.actionable && signers.length > 0;
  return (
    <motion.li
      initial={reduce ? false : { opacity: 0, y: 10, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.6, ease: EASE_OUT, delay: Math.min(index, 10) * 0.04 }}
      className="relative"
    >
      {selected ? (
        <motion.span
          layoutId="inbox-selected"
          aria-hidden
          transition={reduce ? { duration: 0 } : { type: "spring", bounce: 0.12, duration: 0.45 }}
          className="absolute inset-0 rounded-2xl bg-background shadow-[inset_3px_0_0_var(--color-primary),0_1px_2px_rgb(25_25_25/0.04),0_14px_30px_-24px_rgb(25_25_25/0.4)]"
        />
      ) : null}
      <div className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 sm:grid-cols-[76px_minmax(0,1fr)_auto]">
        <button
          type="button"
          onClick={onSelect}
          aria-current={selected ? "true" : undefined}
          data-inbox-row={row.signatureRequestId}
          className={cn(
            "col-span-2 grid grid-cols-subgrid items-center gap-x-4 rounded-2xl px-4 py-4 text-left outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:ring-2 focus-visible:ring-ring sm:col-span-3 sm:px-5",
            !selected && "hover:translate-x-1 hover:bg-background/70",
          )}
        >
          <span className="hidden sm:block">
            {when ? (
              <>
                <span className={cn("block font-semibold tabular-nums tracking-[-0.01em]", selected ? "text-[17px]" : "text-[15px]")}>{when.primary}</span>
                <span className={cn("mt-0.5 block text-xs font-medium", when.tone === "overdue" || (when.tone === "soon" && row.actionable) ? "text-[#a33b1f]" : "text-muted-foreground")}>
                  {when.secondary}
                </span>
              </>
            ) : (
              <span className="block text-[13px] tabular-nums text-muted-foreground">{closedDate.format(new Date(row.createdAt)).replace(".", "")}</span>
            )}
          </span>
          <span className="min-w-0">
            <span className={cn("block truncate text-[15px] tracking-[-0.005em]", open ? "font-semibold" : "font-medium")}>{row.caseTitle || row.documentTitle}</span>
            <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
              {row.folio ? <span className="font-mono text-xs tracking-[0.06em]">{row.folio} · </span> : null}
              {statusSentence(row)}
            </span>
          </span>
          <span className="flex items-center justify-end gap-3">
            {waitingOthers ? (
              <span className="hidden w-28 sm:block">
                <SignerBars signers={signers} delay={Math.min(index, 10) * 0.04} />
              </span>
            ) : (
              <Tag tone={selected && row.actionable ? "dark" : kind.tone === "dark" ? "neutral" : kind.tone}>{kind.label}</Tag>
            )}
          </span>
        </button>
        {row.actionable ? (
          <div className="relative col-span-2 -mt-2 px-4 pb-4 sm:col-span-3 sm:pl-[116px] lg:hidden">
            <PillCta href={`/documents/${row.documentId}/firmar`}>Firmar</PillCta>
          </div>
        ) : null}
      </div>
    </motion.li>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Cargando sobres">
      <div className="rounded-lg border-2 border-border p-5">
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="mt-3 h-4 w-3/4" />
        <Skeleton className="mt-4 h-6 w-32 rounded-full" />
      </div>
      <div className="divide-y divide-border rounded-lg border border-border">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center justify-between gap-4 px-4 py-4">
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense>
      <Bandeja />
    </Suspense>
  );
}

function Bandeja() {
  const { signerId, name, tenantId } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view = viewFromParam(params.get("ver"));
  const setView = (next: View) => {
    const q = new URLSearchParams(params.toString());
    if (next === "all") q.delete("ver");
    else q.set("ver", VIEW_PARAM[next]);
    const qs = q.toString();
    router.replace((qs ? `${pathname}?${qs}` : pathname) as Route, { scroll: false });
  };
  const [criterion, setCriterion] = useState("");
  const [toCancel, setToCancel] = useState<EnvelopeRow | null>(null);
  const queryClient = useQueryClient();
  const inbox = usePagedInbox("inbox", tenantId, signerId, criterion);
  const sent = usePagedInbox("sent", tenantId, signerId, criterion);
  const scope = `${tenantId}:${signerId}:${criterion}`;
  const [picked, setPicked] = useState<{ scope: string; id: string } | null>(null);
  const pickedId = picked?.scope === scope ? picked.id : null;

  const groups = useMemo(() => {
    const g = groupEnvelopes(
      filterInboxItems(mergeInboxPages(inbox.data?.pages), criterion),
      filterInboxItems(mergeInboxPages(sent.data?.pages), criterion),
    );
    return { action: [...g.action].sort(byDue), waiting: [...g.waiting].sort(byDue), sent: [...g.sent].sort(byDue), closed: g.closed };
  }, [inbox.data, sent.data, criterion]);

  const sections = ENVELOPE_CATEGORIES.map((c) => c.id).filter((id) => view === "all" || view === id);
  const shown = sections.flatMap((id) => groups[id]);
  const total = ENVELOPE_CATEGORIES.reduce((n, c) => n + groups[c.id].length, 0);

  // El seleccionado es el que el usuario eligió (si sigue visible), o el primero de la vista.
  const selected = shown.find((r) => r.signatureRequestId === pickedId) ?? shown[0] ?? null;
  const isLoading = inbox.isLoading || sent.isLoading;
  const firstName = name.split(" ")[0];

  // En pantallas angostas no hay lector al lado: tocar el sobre abre su documento.
  const select = (r: EnvelopeRow) => () => {
    if (typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 1024px)").matches) {
      router.push(`/documents/${r.documentId}` as Route);
      return;
    }
    setPicked({ scope, id: r.signatureRequestId });
  };
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["inbox", signerId, tenantId] });
    void queryClient.invalidateQueries({ queryKey: ["sent", signerId, tenantId] });
  };

  const cancelMutation = useMutation({
    mutationFn: (requestId: string) => cancelRequest(requestId, signerId),
    onSuccess: () => {
      toast.success("Envío cancelado.");
      setToCancel(null);
      refresh();
    },
    onError: (error) => {
      setToCancel(null);
      toast.error(error instanceof Error ? error.message : "No se pudo cancelar.");
    },
  });

  const options: FilterOption<View>[] = [
    { id: "all", label: "Todo", count: total },
    ...ENVELOPE_CATEGORIES.map((c) => ({ id: c.id as View, label: c.label, count: groups[c.id].length })),
  ];

  const urgent = groups.action[0];
  const urgentWhen = urgent ? agendaWhen(urgent.expiresAt) : null;
  const phrase = pendingPhrase(groups.action.length);
  const description = isLoading
    ? "Cargando tu bandeja…"
    : groups.action.length > 0
      ? `${firstName}, ${phrase.lead.toLowerCase()} ${phrase.rest}${urgentWhen && urgentWhen.tone !== "none" ? ` Lo más urgente: ${urgent!.caseTitle || urgent!.documentTitle}, ${urgentWhen.secondary.toLowerCase()}${urgentWhen.secondary === "Vence hoy" ? ` a las ${urgentWhen.primary}` : ""}.` : ""}`
      : `${firstName}, no hay nada que requiera tu acción ahora.`;

  const loadError = (inbox.isError && !inbox.data) || (sent.isError && !sent.data);
  const canCancel = (r: EnvelopeRow) => r.mine && !isClosedStatus(r.status);

  // Teclado, como en un lector de correo: J y K recorren, Enter abre el expediente y F firma si te toca.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (!shown.length) return;
      const i = selected ? shown.findIndex((r) => r.signatureRequestId === selected.signatureRequestId) : -1;
      const move = (n: number) => {
        const next = shown[Math.max(0, Math.min(shown.length - 1, i + n))];
        if (!next) return;
        e.preventDefault();
        setPicked({ scope, id: next.signatureRequestId });
        document.querySelector<HTMLElement>(`[data-inbox-row="${next.signatureRequestId}"]`)?.focus({ preventScroll: false });
      };
      if (e.key === "j" || e.key === "J") move(1);
      else if (e.key === "k" || e.key === "K") move(-1);
      else if ((e.key === "f" || e.key === "F") && selected?.actionable) {
        e.preventDefault();
        router.push(`/documents/${selected.documentId}/firmar` as Route);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, selected, scope, router]);

  return (
    <AppShell title="Bandeja">
      <div className="mx-auto max-w-[1280px]">
        <motion.header
          initial={{ opacity: 0, y: 14, filter: "blur(6px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ duration: 0.8, ease: EASE_OUT }}
          className="flex flex-wrap items-end justify-between gap-6 pb-7 pt-4 sm:pt-8"
        >
          <div className="min-w-0">
            <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">Bandeja</h1>
            <p className="mt-3 max-w-[60ch] text-pretty text-[17px] leading-relaxed text-muted-foreground">{description}</p>
          </div>
          <label className="relative block w-full sm:w-80">
            <span className="sr-only">Buscar en los sobres cargados</span>
            <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              id="inbox-search"
              type="search"
              value={criterion}
              onChange={(event) => setCriterion(event.target.value)}
              placeholder="Buscar en la Bandeja"
              className="h-11 w-full rounded-full bg-background pl-11 pr-4 text-sm shadow-[0_0_0_1px_rgb(25_25_25/0.08)] outline-none transition-shadow placeholder:text-muted-foreground focus-visible:shadow-[0_0_0_2px_var(--color-foreground)]"
            />
          </label>
        </motion.header>

        <div className="mb-7">
          <StatusFilter label="Filtrar por categoría" options={options} value={view} onChange={setView} />
        </div>

        {isLoading ? (
          <ListSkeleton />
        ) : loadError ? (
          <div role="alert" className="rounded-2xl bg-background p-6 shadow-card">
            <p className="font-medium">No pudimos cargar tu bandeja.</p>
            <p className="mt-1 text-sm text-muted-foreground">Revisa tu conexión e inténtalo de nuevo.</p>
            <Button
              className="mt-4 rounded-full"
              variant="secondary"
              onClick={() => {
                void inbox.refetch();
                void sent.refetch();
              }}
            >
              Reintentar
            </Button>
          </div>
        ) : total === 0 ? (
          <EmptyState
            icon={<Inbox />}
            title={criterion ? "Sin coincidencias en los sobres cargados" : "Todavía no hay sobres"}
            description={
              criterion
                ? "Prueba otra búsqueda o carga más sobres para revisar registros anteriores."
                : "Envía un documento a firma o espera a que alguien te envíe uno; aparecerá aquí con su estado y su evidencia."
            }
            action={
              criterion ? (
                <Button variant="outline" className="rounded-full" onClick={() => setCriterion("")}>
                  Limpiar búsqueda
                </Button>
              ) : (
                <PillCta href="/new">Enviar un documento a firma</PillCta>
              )
            }
          />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<Inbox />}
            title={view === "action" ? "Nada requiere tu acción" : "No hay sobres en esta categoría"}
            description={view === "action" ? "Cuando te toque firmar algo, aparecerá aquí primero." : "Cambia la categoría para ver el resto de tus sobres."}
            action={
              <Button variant="outline" className="rounded-full" onClick={() => setView("all")}>
                Ver todo
              </Button>
            }
          />
        ) : (
          <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_440px]">
            <div className="space-y-8">
              {sections.map((id) =>
                groups[id].length === 0 ? null : (
                  <section key={id} aria-labelledby={`g-${id}`}>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5">
                      <h2 id={`g-${id}`} className="text-[13px] font-semibold text-muted-foreground">
                        {SECTION_TITLE[id]} <span className="font-normal tabular-nums">({groups[id].length})</span>
                      </h2>
                      {id === "action" && groups.action.length > 1 ? (
                        <Link
                          href="/inbox/firmar"
                          className="rounded text-[13px] font-medium underline decoration-primary decoration-2 underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Firmar varios juntos
                        </Link>
                      ) : null}
                    </div>
                    <ul className="flex flex-col gap-1">
                      {groups[id].map((r, i) => (
                        <InboxRow key={r.signatureRequestId} row={r} index={i} selected={selected?.signatureRequestId === r.signatureRequestId} onSelect={select(r)} />
                      ))}
                    </ul>
                  </section>
                ),
              )}
            </div>

            {selected ? (
              <aside aria-label="Detalle del sobre seleccionado" className="hidden lg:sticky lg:block lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={selected.signatureRequestId}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.28, ease: EASE_OUT }}
                  >
                    <EvidencePanel
                      row={selected}
                      onDelegated={refresh}
                      onCancel={canCancel(selected) ? () => setToCancel(selected) : undefined}
                    />
                  </motion.div>
                </AnimatePresence>
                <p className="mt-3 hidden px-2 text-xs text-muted-foreground lg:block">
                  Atajos: <kbd className="font-mono">J</kbd> y <kbd className="font-mono">K</kbd> para moverte, <kbd className="font-mono">F</kbd> para firmar.
                </p>
              </aside>
            ) : null}
          </div>
        )}
        {!isLoading && (inbox.hasNextPage || sent.hasNextPage) ? (
          <div className="mt-8 flex flex-col items-center gap-3" aria-live="polite">
            {inbox.isFetchNextPageError || sent.isFetchNextPageError ? (
              <p role="alert" className="text-sm text-destructive">
                No se pudieron cargar más sobres. Los anteriores siguen disponibles.
              </p>
            ) : null}
            <Button
              variant="outline"
              className="rounded-full px-5"
              disabled={inbox.isFetching || sent.isFetching}
              onClick={() => {
                if (inbox.hasNextPage) void inbox.fetchNextPage();
                if (sent.hasNextPage) void sent.fetchNextPage();
              }}
            >
              {inbox.isFetchingNextPage || sent.isFetchingNextPage ? "Cargando…" : "Cargar más sobres"}
            </Button>
          </div>
        ) : null}

        <OutOfOfficeCard />
      </div>

      <ConfirmDialog
        open={!!toCancel}
        onOpenChange={(o) => !o && !cancelMutation.isPending && setToCancel(null)}
        title={`¿Cancelar «${toCancel ? toCancel.caseTitle || toCancel.documentTitle : ""}»?`}
        description="Los firmantes que aún no firmaron ya no podrán hacerlo. Esta acción no se puede deshacer."
        confirmLabel="Cancelar envío"
        cancelLabel="Mantener envío"
        destructive
        pending={cancelMutation.isPending}
        onConfirm={() => toCancel && cancelMutation.mutate(toCancel.signatureRequestId)}
      />
    </AppShell>
  );
}
