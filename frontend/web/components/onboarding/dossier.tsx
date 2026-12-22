"use client";

import Link from "next/link";
import type { Route } from "next";
import { useQuery } from "@tanstack/react-query";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Ban, Check, CircleDashed, FileSignature, IdCard, MoreHorizontal, Pencil, ScanFace, Trash2, UserCheck, X } from "lucide-react";

import { ONBOARDING_KIND_TEXT, canDeleteOnboarding } from "@/components/onboarding/edit-onboarding-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PillCta, Tag } from "@/components/ui/pill-cta";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/libs/motion";
import {
  biometricOutcome,
  hasConsent,
  initials,
  isClosed,
  nextAction,
  onboardingAuditLine,
  queueTag,
  type OnboardingAuditEvent,
  type OnboardingCaseView,
} from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";
import { useSession } from "@/store/session-store";
import { apiClient } from "@/services/api-client";

const dayTime = new Intl.DateTimeFormat("es-MX", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const day = new Intl.DateTimeFormat("es-MX", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** El expediente de una persona: quién es, su evidencia, lo que pasó y qué tan seguro es que es ella. */
export function Dossier({
  row,
  onEdit,
  onDelete,
}: {
  row: OnboardingCaseView;
  onEdit: (row: OnboardingCaseView) => void;
  onDelete: (row: OnboardingCaseView) => void;
}) {
  const reduce = useReducedMotion();
  const { roles } = useSession();
  const next = nextAction(row);
  const closed = isClosed(row);
  const tag = queueTag(row);
  const href = `/onboarding/${row.id}`;
  const deletable = canDeleteOnboarding(row, roles);
  const revocable = row.status === "HABILITADO";
  const router = useRouter();

  return (
    <motion.article
      key={row.id}
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: EASE_OUT }}
      aria-label={`Expediente de ${row.fullName}`}
      className="rounded-[28px] bg-card p-6 shadow-card ring-1 ring-foreground/[0.06] sm:p-8"
    >
      <header className="flex flex-wrap items-start justify-between gap-5">
        <div className="flex min-w-0 items-center gap-4">
          <span className="grid size-14 shrink-0 place-items-center rounded-full bg-foreground text-lg font-medium text-background" aria-hidden>
            {initials(row.fullName)}
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-2xl font-medium tracking-[-0.02em]">{row.fullName}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span>{ONBOARDING_KIND_TEXT[row.kind] ?? row.kind}</span>
              <span aria-hidden>·</span>
              <span className="truncate">{row.email}</span>
              {row.username ? (
                <span className="font-mono text-xs" title="Usuario para entrar a Prestige">
                  {row.username}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {next.needsRh ? (
            <>
              <Link
                href={`${href}#decision` as Route}
                className="inline-flex h-11 items-center rounded-full px-4 text-sm font-medium text-muted-foreground outline-none ring-1 ring-foreground/10 transition-colors hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                Rechazar
              </Link>
              <PillCta href={`${href}#decision`}>{row.ineVerified ? "Habilitar para firmar" : "Verificar INE y habilitar"}</PillCta>
            </>
          ) : (
            <PillCta href={href}>{closed ? "Ver expediente completo" : hasConsent(row) ? "Continuar captura" : "Registrar consentimiento"}</PillCta>
          )}
          {!closed || deletable || revocable ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={`Más acciones del alta de ${row.fullName}`}
                className="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/[0.05]"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {!closed ? (
                  <DropdownMenuItem className="min-h-11" onSelect={() => onEdit(row)}>
                    <Pencil /> Editar datos
                  </DropdownMenuItem>
                ) : null}
                {revocable ? (
                  <DropdownMenuItem destructive className="min-h-11" onSelect={() => router.push(`${href}#decision` as Route)}>
                    <Ban /> Revocar firma
                  </DropdownMenuItem>
                ) : null}
                {deletable ? (
                  <DropdownMenuItem destructive className="min-h-11" onSelect={() => onDelete(row)}>
                    <Trash2 /> Eliminar alta
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>

      <p className="mt-5 flex items-center gap-2.5 text-sm">
        <Tag tone={tag.tone}>{tag.label}</Tag>
        <span className={cn(next.needsRh ? "font-medium" : "text-muted-foreground")}>{next.sentence}</span>
      </p>

      <Evidence row={row} />

      <div className="mt-6 grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
        <Timeline id={row.id} />
        <MatchCard row={row} />
      </div>
    </motion.article>
  );
}

function Evidence({ row }: { row: OnboardingCaseView }) {
  const reduce = useReducedMotion();
  const consent = hasConsent(row);
  const ineBoth = row.hasIneFront && row.hasIneBack;
  const cards = [
    {
      key: "consent",
      node: (
        <EvidenceCard icon={<FileSignature />} title="Consentimiento" ok={consent}>
          <div className="mt-4 space-y-1.5 rounded-xl bg-background p-3 ring-1 ring-foreground/[0.06]" aria-hidden>
            <span className="block h-1.5 w-4/5 rounded-full bg-foreground/10" />
            <span className="block h-1.5 w-3/5 rounded-full bg-foreground/10" />
            <span className="block h-1.5 w-2/3 rounded-full bg-foreground/10" />
            <span className={cn("mt-3 block h-3 w-16 rounded-sm", consent ? "bg-primary/70" : "bg-foreground/[0.06]")} />
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            {consent
              ? `Aceptado${row.biometricConsentVersion ? `, versión ${row.biometricConsentVersion}` : ""}${row.biometricConsentAt ? `, el ${day.format(new Date(row.biometricConsentAt))}` : ""}.`
              : "Falta que el titular acepte por escrito."}
          </p>
        </EvidenceCard>
      ),
    },
    {
      key: "ine",
      node: (
        <EvidenceCard icon={<IdCard />} title="INE" ok={ineBoth} badge={row.ineVerified ? "Verificada" : undefined}>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {[
              { label: "Frente", ok: row.hasIneFront },
              { label: "Reverso", ok: row.hasIneBack },
            ].map((side) => (
              <span
                key={side.label}
                className={cn(
                  "flex aspect-[1.58] flex-col justify-between rounded-lg p-2 text-[11px] font-medium",
                  side.ok
                    ? "bg-gradient-to-br from-[#e9eef2] to-[#d9e1e7] text-foreground/70"
                    : "border border-dashed border-foreground/15 text-muted-foreground",
                )}
              >
                {side.ok ? <span className="block size-4 rounded-sm bg-foreground/15" aria-hidden /> : <span />}
                <span className="flex items-center gap-1">
                  {side.ok ? <Check className="size-3" aria-hidden /> : null}
                  {side.label}
                </span>
              </span>
            ))}
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            {ineBoth
              ? row.ineVerified
                ? "Frente y reverso guardados y verificados."
                : "Frente y reverso guardados; falta verificar."
              : "Falta cargar frente y reverso."}
          </p>
        </EvidenceCard>
      ),
    },
    {
      key: "live",
      node: (
        <div className="flex h-full flex-col rounded-[22px] bg-brand-carbon p-5 text-white">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-medium">
              <ScanFace className="size-4" aria-hidden /> Prueba de vida
            </span>
            <StateDot ok={row.hasSelfie} dark />
          </div>
          <div className="relative mx-auto mt-4 grid size-24 place-items-center" aria-hidden>
            <svg viewBox="0 0 100 100" className="absolute inset-0 size-full -rotate-90">
              <circle cx="50" cy="50" r="46" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="3" />
              <motion.circle
                cx="50"
                cy="50"
                r="46"
                fill="none"
                stroke="#84bd00"
                strokeWidth="3"
                strokeLinecap="round"
                initial={reduce ? false : { pathLength: 0 }}
                animate={{ pathLength: row.hasSelfie ? 1 : 0 }}
                transition={{ duration: 1.1, ease: EASE_OUT, delay: 0.2 }}
              />
            </svg>
            <span className="grid size-[4.6rem] place-items-center rounded-full bg-white/[0.07]">
              <span className="block h-7 w-6 rounded-[45%] bg-white/25" />
            </span>
          </div>
          <p className="mt-4 text-sm text-white/65">
            {row.hasSelfie
              ? row.livenessOk
                ? "Selfie capturada; el motor confirmó que es una persona real."
                : "Selfie capturada."
              : "Falta capturar la selfie con la cámara."}
          </p>
        </div>
      ),
    },
  ];
  return (
    <ul className="mt-7 grid gap-4 md:grid-cols-3">
      {cards.map((c, i) => (
        <motion.li
          key={c.key}
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            duration: 0.55,
            ease: EASE_OUT,
            delay: 0.08 + i * 0.07,
          }}
          className="transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5"
        >
          {c.node}
        </motion.li>
      ))}
    </ul>
  );
}

function EvidenceCard({
  icon,
  title,
  ok,
  badge,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  ok: boolean;
  badge?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-full flex-col rounded-[22px] bg-foreground/[0.03] p-5 ring-1 ring-foreground/[0.05]">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium [&_svg]:size-4">
          {icon}
          {title}
        </span>
        {badge ? <Tag tone="good">{badge}</Tag> : <StateDot ok={ok} />}
      </div>
      {children}
    </div>
  );
}

function StateDot({ ok, dark = false }: { ok: boolean; dark?: boolean }) {
  return (
    <span
      className={cn(
        "grid size-6 place-items-center rounded-full",
        ok ? "bg-primary text-primary-foreground" : dark ? "ring-1 ring-white/25" : "ring-1 ring-foreground/15",
      )}
    >
      {ok ? <Check className="size-3.5" strokeWidth={2.5} aria-label="Listo" /> : <span className="sr-only">Pendiente</span>}
    </span>
  );
}

function Timeline({ id }: { id: string }) {
  const audit = useQuery({
    queryKey: ["onboarding-audit", id],
    queryFn: () => apiClient.get<OnboardingAuditEvent[]>(`/process-audit?onboardingId=${id}`),
  });
  const events = [...(audit.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6);
  return (
    <section aria-label="Lo que pasó" className="rounded-[22px] p-1">
      <h3 className="text-base font-medium">Lo que pasó</h3>
      {audit.isLoading ? (
        <div className="mt-4 space-y-3" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : audit.isError ? (
        <p className="mt-3 text-sm text-muted-foreground">No se pudo cargar la bitácora.</p>
      ) : events.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Todavía no hay eventos registrados.</p>
      ) : (
        <ol className="relative mt-4 space-y-4 before:absolute before:bottom-2 before:left-[11px] before:top-2 before:w-px before:bg-foreground/10">
          {events.map((e, i) => {
            const line = onboardingAuditLine(e);
            return (
              <motion.li
                key={`${e.action}-${e.createdAt}-${i}`}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{
                  duration: 0.4,
                  ease: EASE_OUT,
                  delay: 0.15 + i * 0.05,
                }}
                className="relative flex items-start gap-3 text-sm"
              >
                <span
                  className={cn(
                    "relative z-[1] grid size-6 shrink-0 place-items-center rounded-full",
                    line.human ? "bg-foreground text-background" : "bg-card text-muted-foreground ring-1 ring-foreground/15",
                  )}
                >
                  {line.human ? (
                    <UserCheck className="size-3" aria-label="Decisión de una persona" />
                  ) : (
                    <CircleDashed className="size-3" aria-hidden />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block", line.human && "font-medium")}>{line.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {dayTime.format(new Date(e.createdAt))} · {line.actor}
                    {line.detail ? ` · ${line.detail}` : ""}
                  </span>
                </span>
              </motion.li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Counter({ to }: { to: number }) {
  const reduce = useReducedMotion();
  const value = useMotionValue(reduce ? to : 0);
  const text = useTransform(value, (v) => `${Math.round(v)}`);
  useEffect(() => {
    if (reduce) {
      value.set(to);
      return;
    }
    const c = animate(value, to, { duration: 1.2, ease: EASE_OUT });
    return () => c.stop();
  }, [to, reduce, value]);
  return <motion.span>{text}</motion.span>;
}

function MatchCard({ row }: { row: OnboardingCaseView }) {
  const outcome = biometricOutcome(row);
  const score = typeof row.faceMatchScore === "number" ? Math.round(row.faceMatchScore * 100) : null;
  const checks = [
    { ok: hasConsent(row), text: "Consentimiento firmado" },
    { ok: row.ineVerified, text: "INE verificada" },
    { ok: row.livenessOk, text: "Prueba de vida confirmada" },
    { ok: row.faceMatchOk, text: "El rostro coincide con la INE" },
  ];
  return (
    <section aria-label="Coincidencia" className="rounded-[22px] bg-brand-carbon p-6 text-white">
      <p className="text-sm text-white/60">Coincidencia</p>
      {score !== null ? (
        <p className="mt-1 text-[3.25rem] font-medium leading-none tracking-[-0.04em] tabular-nums">
          <Counter to={score} />
          <span className="text-2xl text-white/50"> %</span>
        </p>
      ) : (
        <p className="mt-2 text-xl font-medium leading-snug">{outcome.title}</p>
      )}
      <p className="mt-2 text-sm text-white/60">{score !== null ? outcome.title : outcome.detail}</p>
      <ul className="mt-5 space-y-2.5 border-t border-white/10 pt-4">
        {checks.map((c) => (
          <li key={c.text} className={cn("flex items-center gap-2.5 text-sm", c.ok ? "text-white" : "text-white/45")}>
            <span className={cn("grid size-5 place-items-center rounded-full", c.ok ? "bg-primary text-primary-foreground" : "ring-1 ring-white/20")}>
              {c.ok ? <Check className="size-3" strokeWidth={2.5} aria-hidden /> : <X className="size-3" aria-hidden />}
            </span>
            {c.text}
            <span className="sr-only">{c.ok ? ": sí" : ": todavía no"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
