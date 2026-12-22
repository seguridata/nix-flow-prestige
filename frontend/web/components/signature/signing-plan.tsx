"use client";

import { Check, Fingerprint, ScanFace } from "lucide-react";

import { cn } from "@/libs/utils";
import { METHOD_ICONS } from "@/libs/method-icons";
import type { PlanStep, SigningPlan } from "@/libs/signing-plan";
import type { SignatureMethod } from "@/libs/types";
import type { CeremonyApi, CeremonyStatus } from "@/services/ceremony-service";
import { IdentityCheckStep } from "@/components/signature/identity-steps";
import { SIGNING_METHOD_TEXT } from "@/components/signature/signing-parts";

const stepName = (step: PlanStep) => step.methods.map((m) => SIGNING_METHOD_TEXT[m].label).join(" o ");

/**
 * Recorrido de la firma cuando lleva varios pasos: qué ya hiciste, cuál toca ahora y qué sigue. Solo se firma el paso
 * actual; los siguientes se ven en gris para que sepas lo que viene, sin poder mezclarlos.
 */
export function PlanTracker({ plan, className }: { plan: SigningPlan; className?: string }) {
  const visible = plan.steps.filter((s) => s.state !== "unavailable");
  if (visible.length < 2) return null;
  const position = plan.current === null ? visible.length : visible.indexOf(plan.steps[plan.current]!) + 1;
  return (
    <section aria-label="Partes de tu firma" className={cn("rounded-[20px] bg-background p-5 shadow-[inset_0_0_0_1px_#dfe3da]", className)}>
      <p className="text-sm font-medium">
        Tu firma tiene {visible.length} partes
        <span className="font-normal text-muted-foreground">
          {" "}
          · {plan.current === null ? "todas listas" : `vas en la ${position}.ª`}
        </span>
      </p>
      <ol className="mt-3 space-y-0">
        {visible.map((step, i) => {
          const Icon = METHOD_ICONS[step.methods[0] as SignatureMethod];
          const done = step.state === "done";
          const current = step.state === "current";
          return (
            <li key={i} aria-current={current ? "step" : undefined} className="relative flex gap-3 pb-3 last:pb-0">
              {i < visible.length - 1 ? (
                <span
                  aria-hidden
                  className={cn("absolute left-[13px] top-7 h-[calc(100%-1.5rem)] w-px", done ? "bg-[var(--brand-green-deep)]" : "bg-border")}
                />
              ) : null}
              <span
                aria-hidden
                className={cn(
                  "relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors",
                  done && "border-primary bg-primary text-primary-foreground",
                  current && "border-foreground bg-foreground text-background",
                  !done && !current && "border-border bg-background text-muted-foreground",
                )}
              >
                {done ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
              </span>
              <span className="min-w-0 pt-0.5">
                <span className={cn("flex items-center gap-1.5 text-sm", current ? "font-semibold" : done ? "font-medium" : "text-muted-foreground")}>
                  {Icon ? <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden /> : null}
                  {stepName(step)}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {done ? "Hecho" : current ? (step.methods.length > 1 ? "Ahora · elige una" : "Ahora") : "Después"}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** ¿La firma biométrica ya tiene todo lo que pide? (INE con selfie aprobada y, si aplica, prueba de vida). */
export function biometricReady(status: CeremonyStatus | undefined): boolean {
  const bio = status?.biometric;
  if (!bio) return false;
  return bio.ineValidation?.status === "APPROVED" && (!bio.liveness || bio.liveness.status === "APPROVED");
}

/** Lo que falta de la firma biométrica, en una frase (o null si está lista). */
export function biometricMissing(status: CeremonyStatus | undefined): string | null {
  const bio = status?.biometric;
  if (!bio) return "Cargando la firma biométrica…";
  if (bio.ineValidation?.status !== "APPROVED") return "Valida tu INE con tu selfie para continuar.";
  if (bio.liveness && bio.liveness.status !== "APPROVED") return "Haz la prueba de vida para continuar.";
  return null;
}

/**
 * Firma biométrica: es la firma, no un paso previo. Dos tramos en orden (INE con selfie → prueba de vida); el segundo
 * se abre cuando el primero queda aprobado. Al firmar se adjuntan la lectura de la INE, cada revisión del proveedor,
 * las fotos y el certificado del proveedor.
 */
export function BiometricSignature({
  status,
  api,
  onChange,
}: {
  status: CeremonyStatus | undefined;
  api: CeremonyApi;
  onChange: () => void;
}) {
  const bio = status?.biometric;
  if (!bio) {
    return (
      <p className="mt-3 text-sm text-muted-foreground" role="status">
        Preparando la firma biométrica…
      </p>
    );
  }
  const ineOk = bio.ineValidation?.status === "APPROVED";
  const parts = [
    { key: "ine", icon: Fingerprint, title: "INE y selfie", done: ineOk },
    ...(bio.liveness ? [{ key: "liveness", icon: ScanFace, title: "Prueba de vida", done: bio.liveness.status === "APPROVED" }] : []),
  ];
  return (
    <div className="mt-4 space-y-3">
      {parts.length > 1 ? (
        <ol className="flex items-center gap-2 text-xs" aria-label="Partes de la firma biométrica">
          {parts.map((p, i) => (
            <li key={p.key} className="flex items-center gap-2">
              <span
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-2.5 py-1",
                  p.done ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground",
                )}
              >
                {p.done ? <Check className="size-3" strokeWidth={3} aria-hidden /> : <p.icon className="size-3" aria-hidden />}
                {p.title}
              </span>
              {i < parts.length - 1 ? <span aria-hidden className="h-px w-4 bg-border" /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      <IdentityCheckStep check="ine" view={bio.ineValidation} api={api} onChange={onChange} />
      {bio.liveness && ineOk ? <IdentityCheckStep check="liveness" view={bio.liveness} api={api} onChange={onChange} /> : null}
      <p className="text-xs leading-relaxed text-muted-foreground">
        Tu firma se une a la huella del documento y lleva adjunta la constancia: lectura de la INE, comparación facial,
        Lista Nominal, RENAPO{bio.liveness ? ", prueba de vida" : ""} y el certificado del proveedor.
      </p>
    </div>
  );
}
