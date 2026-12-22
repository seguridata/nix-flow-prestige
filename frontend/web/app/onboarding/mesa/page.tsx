"use client";

import { Suspense, useState, type ComponentProps } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, Eye, UserRoundCheck } from "lucide-react";
import { motion } from "motion/react";

import { AppShell } from "@/components/layout/app-shell";
import { DecisionDock } from "@/components/onboarding/decision-dock";
import { EvidenceThumb, InePortrait, Missing, useEvidence, type EvidenceSource } from "@/components/onboarding/evidence-image";
import { Skeleton } from "@/components/ui/skeleton";
import { EASE_OUT } from "@/libs/motion";
import { compareWithIne, faceVerdict, reviewQueue, waitingSince, type CompareRow, type IneOcr } from "@/libs/onboarding-compare";
import { inReview, initials, type OnboardingCaseView } from "@/libs/onboarding-flow";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";

type ReviewCase = OnboardingCaseView & { ineOcr?: IneOcr | null };

const WRAP = "mx-auto max-w-[1280px] pb-28 min-[106.25rem]:max-w-[1432px]";
const card = "min-w-0 rounded-[32px] bg-background shadow-[0_0_0_1px_rgb(25_25_25/0.04),0_32px_64px_-44px_rgb(25_25_25/0.35)]";
const link = "group/l inline-flex min-h-11 items-center gap-2 rounded-md text-[15px] font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-brand-green-ink";
const day = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
const COLORS = ["bg-[#2f7f86] text-white", "bg-[#b84d17] text-white", "bg-[#d9c24a] text-foreground", "bg-[#6657bf] text-white", "bg-[#4f6b2a] text-white"];
const colorOf = (id: string) => COLORS[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % COLORS.length];

export default function ReviewDeskPage() {
  return (
    <AppShell title="Mesa de control" wide tone="sage">
      <Suspense fallback={<Loading />}>
        <ReviewDesk />
      </Suspense>
    </AppShell>
  );
}

function ReviewDesk() {
  const router = useRouter();
  const wanted = useSearchParams().get("alta");
  // Lo recién decidido sale de la fila, pero sigue a la vista hasta pasar a la siguiente persona.
  const [decided, setDecided] = useState<ReviewCase | null>(null);
  const list = useQuery({ queryKey: ["onboarding"], queryFn: () => apiClient.get<ReviewCase[]>("/onboarding") });

  const queue: ReviewCase[] = reviewQueue(list.data, inReview);
  const asked = wanted ? list.data?.find((r) => r.id === wanted) : undefined;
  const row = decided ?? queue.find((r) => r.id === wanted) ?? (asked ? null : (queue[0] ?? null));
  const upcoming = queue.filter((r) => r.id !== row?.id && !r.reviewBlock);

  const open = (id: string | undefined) => {
    setDecided(null);
    router.replace((id ? `/onboarding/mesa?alta=${id}` : "/onboarding/mesa") as Route, { scroll: true });
  };

  if (list.isError) {
    return (
      <div className={WRAP}>
        <div role="alert" className={cn(card, "mt-8 p-8")}>
          <h1 className="text-2xl font-medium tracking-[-0.02em]">No pudimos cargar las altas.</h1>
          <button type="button" className={cn(link, "mt-3")} onClick={() => void list.refetch()}>
            Reintentar
          </button>
        </div>
      </div>
    );
  }
  if (!list.data) return <Loading />;
  if (!row) return <Empty asked={asked} onNext={queue.length ? () => open(undefined) : undefined} />;

  return (
    <div className={WRAP}>
      <motion.header initial={{ opacity: 0, y: 22 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT }} className="mb-8 mt-4 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div className="min-w-0 flex-1 basis-[420px]">
          <h1 className="text-balance break-words text-[clamp(32px,2.8vw,52px)] font-medium leading-[1.06] tracking-[-0.045em]">¿Es {row.fullName}?</h1>
          <p className="mt-2 text-lg text-muted-foreground">{row.reviewBlock ? "Puedes ver sus pruebas. La decisión es de otra persona." : "Compara su rostro y sus datos. Tú decides si entra."}</p>
        </div>
        <QueueStrip queue={queue} current={row} onPick={(id) => open(id)} />
      </motion.header>
      {/* `key`: cada persona empieza sin nada escrito ni imágenes de la anterior. */}
      <Review key={row.id} row={row} nextName={upcoming[0]?.fullName.split(" ")[0] ?? null} onNext={() => open(upcoming[0]?.id)} onDecided={(updated) => setDecided({ ...row, ...updated })} />
    </div>
  );
}

function QueueStrip({ queue, current, onPick }: { queue: ReviewCase[]; current: ReviewCase; onPick: (id: string) => void }) {
  const rows = queue.some((r) => r.id === current.id) ? queue : [current, ...queue];
  if (rows.length < 2) return null;
  return (
    <nav aria-label="Altas por revisar" className="max-w-full">
      <ul className="flex max-w-full gap-1.5 overflow-x-auto rounded-full bg-white/55 p-1.5 [scrollbar-width:none]">
        {rows.map((r) => {
          const on = r.id === current.id;
          return (
            <li key={r.id} className="shrink-0">
              <button
                type="button"
                aria-current={on ? "true" : undefined}
                aria-label={on ? undefined : `Revisar a ${r.fullName}${r.reviewBlock ? ", la decide otra persona" : ""}`}
                title={on ? undefined : r.fullName}
                onClick={() => onPick(r.id)}
                className={cn("flex h-14 items-center gap-2.5 rounded-full px-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-green-ink", on ? "bg-background pr-6 shadow-card" : "hover:bg-white/70")}
              >
                <span aria-hidden className={cn("grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold", colorOf(r.id), r.reviewBlock && !on && "opacity-50")}>
                  {initials(r.fullName)}
                </span>
                {on ? (
                  <span className="min-w-0">
                    <span className="block max-w-[200px] truncate text-[15px] font-semibold leading-tight">{r.fullName}</span>
                    <span className="block whitespace-nowrap text-[13px] text-muted-foreground">{r.status === "EN_REVISION" ? waitingSince(r.submittedAt ?? r.updatedAt ?? r.createdAt) : "Ya decidida"}</span>
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Review({ row, ...dock }: { row: ReviewCase } & Omit<ComponentProps<typeof DecisionDock>, "row" | "seen">) {
  const selfie = useEvidence(row.id, "selfie", row.livenessHash);
  const front = useEvidence(row.id, "ine-front", row.ineHash);
  const back = useEvidence(row.id, "ine-back", row.ineHash);
  return (
    <>
      <Comparison row={row} selfie={selfie} front={front} back={back} />
      <DecisionDock row={row} seen={Boolean(selfie.url && front.url && back.url)} {...dock} />
    </>
  );
}

function Comparison({ row, selfie, front, back }: { row: ReviewCase; selfie: EvidenceSource; front: EvidenceSource; back: EvidenceSource }) {
  const face = faceVerdict(row);
  return (
    <motion.section aria-label={`Pruebas de ${row.fullName}`} initial={{ opacity: 0, y: 26 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.65, delay: 0.08, ease: EASE_OUT }} className={cn(card, "p-3.5 sm:p-7")}>
      {row.reviewReason && row.reviewedAt && row.status === "EN_REVISION" ? (
        <p className="mb-5 rounded-[20px] bg-[#eef3e2] px-5 py-4 text-[15px] leading-snug">
          <span className="font-semibold">
            Ya se corrigió. {row.reviewedByName ?? "RH"} pidió el {day.format(new Date(row.reviewedAt))}:
          </span>{" "}
          {row.reviewReason}
        </p>
      ) : null}
      <div className="grid grid-cols-2 items-center gap-3 md:grid-cols-[minmax(0,1fr)_clamp(160px,17vw,250px)_minmax(0,1fr)] md:gap-7">
        <figure className="min-w-0">
          <div className="h-[clamp(200px,31vw,440px)]">
            {selfie.url ? (
              // eslint-disable-next-line @next/next/no-img-element -- imagen privada en memoria
              <img src={selfie.url} alt={`Selfie de ${row.fullName}`} className="size-full rounded-[22px] bg-[#e8ebe6] object-cover" />
            ) : (
              <Missing source={selfie} className="size-full" />
            )}
          </div>
          <figcaption className="pt-2.5 text-sm font-medium">Su selfie</figcaption>
        </figure>
        <div className="text-center max-md:order-last max-md:col-span-2 max-md:py-4">
          {face.score !== null ? (
            <p className={cn("mb-3 flex items-baseline justify-center font-medium tabular-nums tracking-[-0.07em]", !face.ok && "text-[#a33b1f]")}>
              <span className="text-[clamp(64px,6vw,112px)] leading-[0.9]">{face.score}</span>
              <span className="ml-2 text-[clamp(24px,2vw,34px)] tracking-normal">%</span>
            </p>
          ) : (
            <Eye className="mx-auto mb-3 size-10" strokeWidth={1.3} aria-hidden />
          )}
          <p className={cn("text-pretty text-[15px] leading-normal", face.ok ? "text-muted-foreground" : "font-semibold text-[#a33b1f]")}>{face.text}</p>
        </div>
        <figure className="min-w-0">
          <div className="h-[clamp(200px,31vw,440px)]">
            <InePortrait source={front} name={row.fullName} />
          </div>
          <figcaption className="pt-2.5 text-sm font-medium">Su INE</figcaption>
        </figure>
      </div>

      <div className="mt-8 grid items-center gap-8 md:mt-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:gap-11">
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          <EvidenceThumb source={front} label="INE, frente" alt={`Frente de la INE de ${row.fullName}`} />
          <EvidenceThumb source={back} label="INE, reverso" alt={`Reverso de la INE de ${row.fullName}`} />
        </div>
        <CompareTable rows={compareWithIne(row, row.ineOcr)} />
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-x-8 gap-y-1 border-t border-[#e3e6e0] pt-4 text-[15px]">
        <p>
          <span className="text-muted-foreground">Pidió el alta: </span>
          {row.requestedByName ?? "sin nombre registrado"}, {day.format(new Date(row.createdAt))}. <span className="text-muted-foreground">Correo: </span>
          <span className="[overflow-wrap:anywhere]">{row.email}</span>
        </p>
        <Link href={`/onboarding/${row.id}` as Route} className={link}>
          Ver su historia <ArrowRight className="size-4 transition-transform group-hover/l:translate-x-0.5" aria-hidden />
        </Link>
      </div>
    </motion.section>
  );
}

// En el teléfono: dato y resultado en la primera línea; lo declarado y lo leído debajo. El orden del HTML no cambia.
const cols = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 sm:grid-cols-[88px_minmax(0,1fr)_minmax(0,1fr)_minmax(164px,auto)]";

function CompareTable({ rows }: { rows: CompareRow[] }) {
  return (
    <table className="block w-full text-left text-[15px]">
      <thead className="block max-sm:sr-only">
        <tr className={cn("pb-3 text-sm", cols)}>
          <th scope="col">
            <span className="sr-only">Dato</span>
          </th>
          <th scope="col">Lo que declaró</th>
          <th scope="col">Lo que se leyó de su INE</th>
          <th scope="col">
            <span className="sr-only">Resultado</span>
          </th>
        </tr>
      </thead>
      <tbody className="block divide-y divide-[#e3e6e0] border-t border-[#e3e6e0]">
        {rows.map((r) => (
          <tr key={r.label} className={cn("items-center py-3.5 sm:min-h-[56px]", cols)}>
            <th scope="row" className="font-normal text-muted-foreground">
              {r.label}
            </th>
            <td className="min-w-0 [overflow-wrap:anywhere] max-sm:order-2 max-sm:col-span-2">
              <span className="text-muted-foreground sm:sr-only">Declaró: </span>
              {r.declared ?? <span className="text-muted-foreground">{r.label === "Vigencia" ? "No se pide" : "Sin declarar"}</span>}
            </td>
            <td className="min-w-0 [overflow-wrap:anywhere] max-sm:order-3 max-sm:col-span-2">
              <span className="text-muted-foreground sm:hidden">Su INE: </span>
              {r.read ?? <span className="text-muted-foreground">No se pudo leer</span>}
            </td>
            <td className="max-sm:order-1">
              <Verdict row={r} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Verdict({ row }: { row: CompareRow }) {
  const Icon = row.state === "match" ? Check : row.state === "differs" ? AlertTriangle : Eye;
  return (
    <span className={cn("inline-flex items-center gap-2 text-sm font-semibold", row.state === "match" ? "text-brand-green-ink" : row.state === "differs" ? "text-[#a33b1f]" : "font-medium text-foreground")}>
      <Icon className="size-[18px] shrink-0" strokeWidth={row.state === "match" ? 2.5 : 1.8} aria-hidden />
      {row.verdict}
    </span>
  );
}

function Empty({ asked, onNext }: { asked?: ReviewCase; onNext?: () => void }) {
  return (
    <div className={WRAP}>
      <motion.div initial={{ opacity: 0, y: 22 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT }} className="mx-auto max-w-[620px] py-[12vh] text-center">
        <span aria-hidden className="mx-auto mb-6 grid size-20 place-items-center rounded-full bg-primary text-foreground">
          <UserRoundCheck className="size-8" strokeWidth={1.6} />
        </span>
        <h1 className="text-balance text-[clamp(32px,2.8vw,48px)] font-medium leading-[1.08] tracking-[-0.04em]">{asked ? `El alta de ${asked.fullName} no espera revisión` : "Nadie espera tu revisión"}</h1>
        <p className="mt-3 text-pretty text-lg text-muted-foreground">{asked ? "Ya se decidió o todavía le falta alguna prueba." : "Cuando una persona complete su INE y su prueba de vida, aparecerá aquí."}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-x-8">
          {onNext ? (
            <button type="button" className={link} onClick={onNext}>
              Ver las que sí esperan
            </button>
          ) : null}
          <Link href={(asked ? `/onboarding/${asked.id}` : "/onboarding") as Route} className={link}>
            {asked ? "Ver su alta" : "Ver todas las altas"} <ArrowRight className="size-4" aria-hidden />
          </Link>
        </div>
      </motion.div>
    </div>
  );
}

function Loading() {
  return (
    <div className={WRAP} aria-busy aria-label="Cargando la mesa de control">
      <Skeleton className="mb-8 mt-4 h-[88px] w-[480px] max-w-full rounded-[24px]" />
      <Skeleton className="h-[720px] rounded-[32px]" />
    </div>
  );
}
