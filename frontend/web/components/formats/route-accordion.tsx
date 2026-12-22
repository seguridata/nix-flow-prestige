"use client";

import { PersonPicker, type Person } from "@/components/formats/person-picker";
import { Accordion, FichaRow, PersonDot } from "@/components/new/ficha";
import { describeWho } from "@/libs/flow";
import { awaitingText, groupSteps, isAwaiting, needsPerson, type NumberedStep } from "@/libs/format-steps";
import type { ResolvedStep } from "@/services/formats-service";

const MAX_DOTS = 5;

/** Persona de un paso, si ya se sabe quién es. */
function personOf(step: ResolvedStep, asked: Record<string, Person>): string | null {
  if (needsPerson(step)) {
    const p = asked[step.stepId];
    return p ? p.name || p.email || p.signerId : null;
  }
  if (step.who.type === "lookup") return step.resolved ? step.resolved.name || step.resolved.email || step.resolved.signerId : null;
  return describeWho(step.who);
}

function routeSummary(applicable: readonly NumberedStep[], asked: Record<string, Person>): string {
  const total = applicable.length;
  if (total === 0) return "Con estos datos no hay pasos por firmar";
  const first = personOf(applicable[0]!.step, asked);
  const waiting = applicable.filter(({ step }) => isAwaiting(step)).length;
  return [
    total === 1 ? "1 paso" : `${total} pasos en orden`,
    first ? `empieza ${first === "Quien solicita" ? "quien solicita" : first}` : null,
    waiting > 0 ? `${waiting} se ${waiting === 1 ? "asigna" : "asignan"} al llenar` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Los pasos en que quien llena el formato elige a la persona: siempre a la vista, porque sin eso no se puede enviar. */
export function AskedPeople({ steps, asked, onAsk }: { steps: readonly ResolvedStep[]; asked: Record<string, Person>; onAsk: (stepId: string, person: Person | null) => void }) {
  return steps
    .filter((s) => s.active)
    .map((s) =>
      needsPerson(s) && (s.who.type === "ask" || s.who.type === "lookup") ? (
        <div key={s.stepId} data-target={`persona:${s.stepId}`} className="border-t border-[#e3e6e0]">
          <FichaRow label={s.label} hint={s.who.type === "lookup" ? "Con estos datos no se asignó a nadie. Elige a la persona." : s.who.prompt || "Elige a la persona"}>
            <PersonPicker ficha label={s.who.prompt || s.label} value={asked[s.stepId] ?? null} onChange={(p) => onAsk(s.stepId, p)} />
          </FichaRow>
        </div>
      ) : null,
    );
}

/**
 * «Quién firma»: cerrado dice cuántos pasos son y quién empieza; abierto muestra a cada persona en su orden y qué pasos
 * no participan. Se recalcula con lo que se va llenando.
 */
export function RouteAccordion({ steps, asked, error }: { steps: readonly ResolvedStep[]; asked: Record<string, Person>; error?: string }) {
  const { applicable, skipped } = groupSteps(steps);
  const dots = applicable.slice(0, MAX_DOTS);
  return (
    <>
      <Accordion
        title="Quién firma"
        summary={routeSummary(applicable, asked)}
        aside={
          <span aria-hidden className="hidden shrink-0 items-center @lg:flex">
            {dots.map(({ step, number }, i) => (
              <span key={step.stepId} className="-ml-1.5 rounded-full ring-2 ring-background">
                <PersonDot index={i} name={personOf(step, asked) ?? ""} fallback={number} />
              </span>
            ))}
            {applicable.length > MAX_DOTS ? <span className="ml-2 text-[13px] text-muted-foreground">+{applicable.length - MAX_DOTS}</span> : null}
          </span>
        }
      >
        <ol className="grid gap-x-7 py-3 @xl:grid-cols-2">
          {applicable.map(({ step, number }, i) => {
            const person = personOf(step, asked);
            return (
              <li key={step.stepId} className="flex min-h-14 items-center gap-3 py-2">
                <PersonDot index={i} name={person ?? ""} fallback={number} />
                <span className="min-w-0">
                  <span className="block break-words text-[15px] font-semibold leading-snug">{person ?? (isAwaiting(step) ? awaitingText(step) : "Falta elegir a la persona")}</span>
                  <span className="block break-words text-[13px] leading-snug text-muted-foreground">
                    {number}. {step.label}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        {skipped.length > 0 ? (
          <p className="py-4 text-[13px] leading-normal text-muted-foreground">No participan con estos datos: {skipped.map((s) => s.label).join(", ")}.</p>
        ) : null}
      </Accordion>
      {error ? (
        <p role="alert" className="pb-4 text-sm text-destructive">
          No se pudo calcular quién firma con estos datos. {error}
        </p>
      ) : null}
    </>
  );
}
