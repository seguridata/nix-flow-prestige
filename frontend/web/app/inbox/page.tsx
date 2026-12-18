"use client";

import Link from "next/link";
import type { Route } from "next";
import { Suspense, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, Inbox, Plus, Search } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/layout/page-header";
import { DelegateBox } from "@/components/inbox/delegate-box";
import { DueLabel } from "@/components/inbox/due-label";
import { EnvelopeState } from "@/components/inbox/envelope-state";
import { EvidencePanel } from "@/components/inbox/evidence-panel";
import { OutOfOfficeCard } from "@/components/inbox/out-of-office-card";
import { SignerRail } from "@/components/inbox/signer-rail";
import { StatusFilter, type FilterOption } from "@/components/inbox/status-filter";
import { usePagedInbox } from "@/components/inbox/use-paged-inbox";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ENVELOPE_CATEGORIES,
  groupEnvelopes,
  isClosedStatus,
  statusSentence,
  type EnvelopeCategory,
  type EnvelopeRow,
} from "@/libs/envelope-status";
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

/**
 * Fila que requiere acción: pesa más que el resto (filo verde, elevación y botón con relleno).
 * La selección se marca con un anillo carbón, no solo con color de fondo.
 */
function ActionRow({ row, selected, onSelect }: { row: EnvelopeRow; selected: boolean; onSelect: () => void }) {
  return (
    <li>
      <div
        className={cn(
          "relative overflow-hidden rounded-xl border border-foreground/25 bg-background p-4 pl-5 shadow-lift transition-[box-shadow,transform] duration-200 ease-[var(--ease-out-quart)] hover:-translate-y-px hover:shadow-elevated sm:p-5 sm:pl-6",
          selected && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
        )}
      >
        <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-primary" />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <button
            type="button"
            onClick={onSelect}
            aria-current={selected ? "true" : undefined}
            className="min-w-0 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {row.folio ? <span className="mb-1 block font-mono text-xs tracking-[0.14em] text-muted-foreground">{row.folio}</span> : null}
            <span className="block text-lg font-semibold leading-snug">{row.caseTitle || row.documentTitle}</span>
            <span className="mt-1 block text-sm text-muted-foreground">{statusSentence(row)}</span>
            <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              <EnvelopeState status={row.status} actionable />
              <DueLabel expiresAt={row.expiresAt} />
            </span>
          </button>
          <Button asChild size="lg" className="w-full shrink-0 sm:w-auto">
            <Link href={`/documents/${row.documentId}/firmar`}>Firmar</Link>
          </Button>
        </div>
        {row.signers && row.signers.length > 0 ? (
          <div className="mt-4 border-t border-border pt-4">
            <SignerRail signers={row.signers} currentSignerId={row.currentSignerId} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** Fila de lista (en curso o terminada): ligera, sin borde propio, para que la acción destaque. */
function ListRow({ row, selected, onSelect }: { row: EnvelopeRow; selected: boolean; onSelect: () => void }) {
  const finished = row.status !== "PENDIENTE" && row.status !== "EN_FIRMA";
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "grid min-h-14 w-full gap-x-4 gap-y-2 px-4 py-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center",
          selected ? "bg-muted" : "hover:bg-muted/50",
        )}
      >
        <span className="min-w-0">
          <span className={cn("block truncate text-base", finished ? "font-normal" : "font-medium")}>
            {row.caseTitle || row.documentTitle}
          </span>
          <span className="mt-0.5 block text-sm text-muted-foreground">
            {row.folio ? <span className="font-mono text-xs tracking-[0.08em]">{row.folio} · </span> : null}
            {statusSentence(row)}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:justify-end">
          <EnvelopeState status={row.status} />
          {finished ? null : <DueLabel expiresAt={row.expiresAt} />}
        </span>
      </button>
    </li>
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

  const select = (r: EnvelopeRow) => () => setPicked({ scope, id: r.signatureRequestId });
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

  const description = isLoading
    ? "Cargando tu bandeja…"
    : groups.action.length > 0
      ? `${firstName}, ${groups.action.length === 1 ? "tienes 1 sobre que requiere" : `tienes ${groups.action.length} sobres que requieren`} tu acción. Van primero, los más urgentes arriba.`
      : `${firstName}, no hay nada que requiera tu acción ahora.`;

  const loadError = (inbox.isError && !inbox.data) || (sent.isError && !sent.data);
  const canCancel = (r: EnvelopeRow) => r.mine && !isClosedStatus(r.status);

  return (
    <AppShell title="Bandeja">
      <div className="mx-auto max-w-6xl">
        <PageHeader
          title="Bandeja"
          description={description}
          actions={
            <Button asChild variant="outline">
              <Link href="/new">
                <Plus /> Nuevo envío
              </Link>
            </Button>
          }
        />

        <div className="mb-6 flex flex-col gap-4">
          <StatusFilter label="Filtrar por categoría" options={options} value={view} onChange={setView} />
          <Field
            label="Buscar en los sobres cargados"
            htmlFor="inbox-search"
            hint="Los resultados se amplían al cargar más sobres."
            className="max-w-xl"
          >
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="inbox-search"
                type="search"
                value={criterion}
                onChange={(event) => setCriterion(event.target.value)}
                placeholder="Documento, expediente, persona o estado"
                className="pl-9"
              />
            </div>
          </Field>
        </div>

        {isLoading ? (
          <ListSkeleton />
        ) : loadError ? (
          <div role="alert" className="rounded-lg border border-border p-6">
            <p className="font-medium">No pudimos cargar tu bandeja.</p>
            <p className="mt-1 text-sm text-muted-foreground">Revisa tu conexión e inténtalo de nuevo.</p>
            <Button
              className="mt-4"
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
                <Button variant="outline" onClick={() => setCriterion("")}>
                  Limpiar búsqueda
                </Button>
              ) : (
                <Button asChild>
                  <Link href="/new">Enviar un documento a firma</Link>
                </Button>
              )
            }
          />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<Inbox />}
            title={view === "action" ? "Nada requiere tu acción" : "No hay sobres en esta categoría"}
            description={
              view === "action"
                ? "Cuando te toque firmar algo, aparecerá aquí primero."
                : "Cambia la categoría para ver el resto de tus sobres."
            }
            action={
              <Button variant="outline" onClick={() => setView("all")}>
                Ver todo
              </Button>
            }
          />
        ) : (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="space-y-8">
              {sections.map((id) =>
                groups[id].length === 0 ? null : (
                  <section key={id} aria-labelledby={`g-${id}`}>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h2 id={`g-${id}`} className="text-base font-semibold">
                        {SECTION_TITLE[id]} <span className="font-normal tabular-nums text-muted-foreground">({groups[id].length})</span>
                      </h2>
                      {id === "action" && groups.action.length > 1 ? (
                        <Button asChild variant="outline" size="sm">
                          <Link href="/inbox/firmar">Firmar varios juntos</Link>
                        </Button>
                      ) : null}
                    </div>
                    {id === "action" ? (
                      <ul className="space-y-3">
                        {groups.action.map((r) => (
                          <ActionRow key={r.signatureRequestId} row={r} selected={selected?.signatureRequestId === r.signatureRequestId} onSelect={select(r)} />
                        ))}
                      </ul>
                    ) : (
                      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border/80 bg-background shadow-card">
                        {groups[id].map((r) => (
                          <ListRow key={r.signatureRequestId} row={r} selected={selected?.signatureRequestId === r.signatureRequestId} onSelect={select(r)} />
                        ))}
                      </ul>
                    )}
                  </section>
                ),
              )}
            </div>

            {selected ? (
              <aside aria-label="Detalle del sobre seleccionado" className="flex flex-col gap-4 rounded-2xl bg-secondary p-6 text-secondary-foreground lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:self-start lg:overflow-y-auto">
                <EvidencePanel key={selected.signatureRequestId} row={selected} />
                {selected.actionable ? (
                  <DelegateBox key={`d-${selected.signatureRequestId}`} signatureRequestId={selected.signatureRequestId} onDone={refresh} />
                ) : null}
                {canCancel(selected) ? (
                  <Button variant="outline" className="border-white/30 bg-transparent text-inherit hover:bg-white/10" onClick={() => setToCancel(selected)}>
                    <Ban /> Cancelar envío
                  </Button>
                ) : null}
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
