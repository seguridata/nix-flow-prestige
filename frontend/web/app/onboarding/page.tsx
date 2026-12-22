"use client";

import { useEffect, useMemo, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { Search, UserPlus, UserRoundCheck } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { Dossier } from "@/components/onboarding/dossier";
import { DeleteOnboardingDialog, EditOnboardingDialog, ONBOARDING_KIND_TEXT } from "@/components/onboarding/edit-onboarding-dialog";
import { NewCasePalette } from "@/components/onboarding/new-case-palette";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Tag } from "@/components/ui/pill-cta";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/libs/motion";
import { groupOnboarding, inReview, initials, queueTag, type OnboardingCaseView } from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";

const fold = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Búsqueda local por nombre, correo, usuario, CURP o RFC, sin distinguir mayúsculas ni acentos. */
function filterOnboarding(rows: OnboardingCaseView[], q: string): OnboardingCaseView[] {
  const needle = fold(q.trim());
  if (!needle) return rows;
  return rows.filter((r) => [r.fullName, r.email, r.username, r.curp, r.rfc].some((v) => v && fold(v).includes(needle)));
}

export default function OnboardingListPage() {
  const router = useRouter();
  const reduce = useReducedMotion();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<OnboardingCaseView | null>(null);
  const [deleting, setDeleting] = useState<OnboardingCaseView | null>(null);
  const list = useQuery({
    queryKey: ["onboarding"],
    queryFn: () => apiClient.get<OnboardingCaseView[]>("/onboarding"),
  });

  const groups = useMemo(() => groupOnboarding(filterOnboarding(list.data ?? [], search)), [list.data, search]);
  const sections = [
    { id: "action", title: "Esperan tu revisión", rows: groups.action },
    { id: "fix", title: "Por corregir", rows: groups.capture.filter((r) => r.correctionItems?.length) },
    { id: "other", title: "Las revisa otra persona", rows: groups.capture.filter(inReview) },
    { id: "capture", title: "En captura", rows: groups.capture.filter((r) => !r.correctionItems?.length && !inReview(r)) },
    { id: "closed", title: "Cerradas", rows: groups.closed },
  ].filter((s) => s.rows.length > 0);
  const ordered = sections.flatMap((s) => s.rows);
  const selected = ordered.find((r) => r.id === pickedId) ?? ordered[0] ?? null;
  const empty = list.isSuccess && (list.data?.length ?? 0) === 0;
  const pending = groups.action.length;

  // En pantallas angostas no hay expediente al lado: tocar a la persona abre su alta completa.
  const pick = (row: OnboardingCaseView) => {
    if (typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 1024px)").matches) {
      router.push(`/onboarding/${row.id}` as Route);
      return;
    }
    setPickedId(row.id);
  };

  // N abre la nueva alta (Ctrl K ya es la búsqueda general); J y K recorren la fila de quién sigue.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (!ordered.length || (e.key !== "j" && e.key !== "J" && e.key !== "k" && e.key !== "K")) return;
      const i = selected ? ordered.findIndex((r) => r.id === selected.id) : -1;
      const next = ordered[Math.max(0, Math.min(ordered.length - 1, i + (e.key.toLowerCase() === "j" ? 1 : -1)))];
      if (!next) return;
      e.preventDefault();
      setPickedId(next.id);
      document.querySelector<HTMLElement>(`[data-queue-row="${next.id}"]`)?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selected]);

  const description = list.isLoading
    ? "Cargando las altas…"
    : pending > 0
      ? `${pending === 1 ? "Una persona espera" : `${pending} personas esperan`} tu revisión en la mesa de control.`
      : "Antes de firmar, cada persona deja su consentimiento, su INE y una prueba de vida. RH revisa y decide.";

  return (
    <AppShell title="Altas de identidad">
      <div className="mx-auto max-w-[1280px]">
        <motion.header
          initial={reduce ? false : { opacity: 0, y: 14, filter: "blur(6px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ duration: 0.8, ease: EASE_OUT }}
          className="flex flex-wrap items-end justify-between gap-6 pb-7 pt-4 sm:pt-8"
        >
          <div className="min-w-0">
            <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">Altas de identidad</h1>
            <p className="mt-3 max-w-[60ch] text-pretty text-[17px] leading-relaxed text-muted-foreground">{description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
          <Link
            href={"/onboarding/mesa" as Route}
            className="inline-flex h-12 items-center gap-2.5 rounded-full bg-foreground/[0.06] px-5 text-sm font-medium outline-none transition-[background-color,transform] duration-300 hover:bg-foreground/[0.11] focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]"
          >
            <UserRoundCheck className="size-4" aria-hidden />
            Mesa de control
            {pending > 0 ? <span className="grid h-6 min-w-6 place-items-center rounded-full bg-primary px-1.5 text-xs font-semibold tabular-nums text-primary-foreground">{pending}</span> : null}
          </Link>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="group/new inline-flex h-12 items-center gap-3 rounded-full bg-foreground pl-5 pr-2 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]"
          >
            <UserPlus className="size-4" aria-hidden />
            Nueva alta
            <kbd className="hidden size-7 place-items-center rounded-full bg-white/10 font-sans text-xs text-white/70 transition-colors group-hover/new:bg-primary group-hover/new:text-primary-foreground sm:grid">
              N
            </kbd>
          </button>
          </div>
        </motion.header>

        {list.isLoading ? (
          <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)]" aria-busy aria-label="Cargando altas">
            <div className="space-y-2">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full rounded-2xl" />
              ))}
            </div>
            <Skeleton className="hidden h-[520px] rounded-[28px] lg:block" />
          </div>
        ) : list.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[22px] bg-foreground/[0.03] p-5 text-sm">
            <span>No se pudieron cargar las altas.</span>
            <Button size="sm" variant="outline" onClick={() => list.refetch()}>
              Reintentar
            </Button>
          </div>
        ) : empty ? (
          <EmptyState
            icon={<UserRoundCheck />}
            title="Todavía no hay altas"
            description="Inicia una para que una persona pueda firmar con identidad verificada. Te guiaremos con el consentimiento, la INE y la prueba de vida."
            action={
              <Button onClick={() => setPaletteOpen(true)}>
                <UserPlus /> Nueva alta
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
            <aside aria-label="Fila de altas" className="min-w-0 lg:sticky lg:top-24">
              <label className="relative mb-4 block">
                <span className="sr-only">Buscar altas</span>
                <Search aria-hidden className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  className="h-11 w-full rounded-full bg-foreground/[0.04] pl-10 pr-4 text-sm outline-none ring-1 ring-transparent transition-shadow placeholder:text-muted-foreground focus:bg-card focus:ring-foreground/15"
                  placeholder="Nombre, correo, CURP o RFC"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              {sections.length === 0 ? (
                <p className="px-2 py-6 text-sm text-muted-foreground">Ninguna alta coincide con «{search}».</p>
              ) : (
                <div className="space-y-6">
                  {sections.map((s, si) => (
                    <section key={s.id} aria-label={s.title}>
                      <h2 className="mb-2 flex items-baseline gap-2 px-2 text-sm font-medium text-muted-foreground">
                        {s.title}
                        <span className="tabular-nums">{s.rows.length}</span>
                      </h2>
                      <ul className="space-y-1">
                        {s.rows.map((row, i) => (
                          <QueueRow
                            key={row.id}
                            row={row}
                            active={selected?.id === row.id}
                            onPick={pick}
                            delay={reduce ? 0 : 0.1 + (si * 3 + i) * 0.035}
                          />
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </aside>

            <div className="hidden min-w-0 lg:block">
              {selected ? (
                <Dossier key={selected.id} row={selected} onEdit={setEditing} onDelete={setDeleting} />
              ) : (
                <p className="rounded-[28px] bg-foreground/[0.03] p-10 text-sm text-muted-foreground">Elige a una persona para ver su expediente.</p>
              )}
            </div>
          </div>
        )}
      </div>

      <NewCasePalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        existing={list.data ?? []}
        onPick={(row) => {
          setSearch("");
          pick(row);
        }}
      />
      {editing ? <EditOnboardingDialog key={editing.id} row={editing} open onOpenChange={(o) => !o && setEditing(null)} /> : null}
      {deleting ? <DeleteOnboardingDialog key={deleting.id} row={deleting} open onOpenChange={(o) => !o && setDeleting(null)} /> : null}
    </AppShell>
  );
}

function QueueRow({
  row,
  active,
  onPick,
  delay,
}: {
  row: OnboardingCaseView;
  active: boolean;
  onPick: (row: OnboardingCaseView) => void;
  delay: number;
}) {
  const tag = queueTag(row);
  return (
    <motion.li initial={delay ? { opacity: 0, y: 8 } : false} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: EASE_OUT, delay }}>
      <button
        type="button"
        data-queue-row={row.id}
        aria-current={active ? "true" : undefined}
        onClick={() => onPick(row)}
        className={cn(
          "group relative flex min-h-16 w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
          active ? "lg:text-background" : "hover:bg-foreground/[0.04]",
        )}
      >
        {active ? (
          <motion.span
            layoutId="onboarding-queue-active"
            transition={{ duration: 0.35, ease: EASE_OUT }}
            className="absolute inset-0 hidden rounded-2xl bg-foreground shadow-card lg:block"
            aria-hidden
          />
        ) : null}
        <span
          className={cn(
            "relative grid size-10 shrink-0 place-items-center rounded-full text-sm font-medium transition-colors",
            active ? "bg-foreground/[0.07] lg:bg-white/12 lg:text-white" : "bg-foreground/[0.07]",
          )}
          aria-hidden
        >
          {initials(row.fullName)}
        </span>
        <span className="relative min-w-0 flex-1">
          <span className="block truncate text-[15px] font-medium">{row.fullName}</span>
          <span className={cn("block truncate text-xs", active ? "text-muted-foreground lg:text-white/55" : "text-muted-foreground")}>
            {ONBOARDING_KIND_TEXT[row.kind] ?? row.kind}
          </span>
        </span>
        <Tag
          tone={tag.tone}
          className={cn(
            "relative",
            active && tag.tone === "dark" && "lg:bg-primary lg:text-primary-foreground",
            active && tag.tone === "neutral" && "lg:bg-white/10 lg:text-white/70",
          )}
        >
          {tag.label}
        </Tag>
      </button>
    </motion.li>
  );
}
