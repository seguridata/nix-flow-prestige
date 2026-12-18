"use client";

import { useState } from "react";
import { ArrowDown, Check, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { MultilateralWarningDialog } from "@/components/signature/multilateral-warning-dialog";
import { cn } from "@/libs/utils";
import { METHOD_ICONS } from "@/libs/method-icons";
import { METHOD_LABELS, type MethodRule } from "@/libs/method-rule";
import { MULTILATERAL_INCOMPATIBLE } from "@/libs/multilateral-methods";
import type { SignatureMethod } from "@/libs/types";

/** Lo que verá quien envía: qué hace el firmante con cada tipo de firma. */
export const METHOD_PITCH: Record<SignatureMethod, string> = {
  ACCEPT: "Confirma con un clic sobre el documento congelado.",
  AUTOGRAFA: "Dibuja su firma; queda estampada en el PDF.",
  PASSKEY: "Huella, rostro o PIN de su propio dispositivo.",
  BIOMETRICA: "INE validada con selfie: comparación facial, Lista Nominal y RENAPO. Se adjunta la constancia.",
  VIDEOFIRMA: "Lee una frase en cámara; se transcribe y se sella.",
  DIGITAL: "Certificado de la CA interna, firma PAdES dentro del PDF.",
  CERTIFICADO_UNICO: "Certificado emitido solo para esta firma; la llave se destruye.",
  MULTILATERAL: "Su e.firma propia (.cer y .key) en el servicio de firma avanzada.",
  SSH: "Firma con su llave SSH (ssh-keygen).",
};

const GROUPS: { title: string; methods: SignatureMethod[] }[] = [
  { title: "Sencillas", methods: ["ACCEPT", "AUTOGRAFA", "PASSKEY"] },
  { title: "Con identidad comprobada", methods: ["BIOMETRICA", "VIDEOFIRMA"] },
  { title: "Con certificado", methods: ["DIGITAL", "CERTIFICADO_UNICO", "MULTILATERAL", "SSH"] },
];

const PADES: readonly SignatureMethod[] = MULTILATERAL_INCOMPATIBLE;

/** Por qué un método no se puede elegir en este paso (o null si sí). */
function blockedReason(
  method: SignatureMethod,
  steps: MethodRule,
  stepIndex: number,
  everywhere: SignatureMethod[],
  elsewhere: SignatureMethod[],
): string | null {
  const otherStep = steps.findIndex((s, i) => i !== stepIndex && s.includes(method));
  if (otherStep >= 0) return `Ya está en la firma ${otherStep + 1}`;
  if (PADES.includes(method) && everywhere.includes("MULTILATERAL")) return "No se combina con la firma avanzada";
  // En su propia receta se acepta con aviso (quita la digital); con otro firmante usando digital, no.
  if (method === "MULTILATERAL" && elsewhere.some((m) => PADES.includes(m))) return "Otro firmante usa firma digital";
  return null;
}

/**
 * Receta de firma de un firmante (ADR-009): firmas que hace en orden, una tras otra. Cada firma es un tipo; si eliges
 * varios en la misma, el firmante escoge uno. Solo se ofrecen los tipos disponibles, y lo que se cruza (el mismo tipo
 * en dos firmas, firma avanzada con digital) se explica y no se puede elegir.
 */
export function SignatureRecipe({
  label,
  available,
  value,
  onChange,
  usedElsewhere = [],
}: {
  /** Nombre accesible (p. ej. «todos los firmantes» o el nombre de la persona). */
  label: string;
  /** Tipos con proveedor configurado y permitidos por la política. */
  available: SignatureMethod[];
  value: MethodRule;
  onChange: (rule: MethodRule) => void;
  /** Métodos usados en las recetas de otros firmantes (la firma avanzada no convive con la digital en una solicitud). */
  usedElsewhere?: SignatureMethod[];
}) {
  const steps = value.length ? value : [[]];
  const [editing, setEditing] = useState<number | null>(steps.findIndex((s) => s.length === 0) >= 0 ? steps.findIndex((s) => s.length === 0) : null);
  const [askMultilateral, setAskMultilateral] = useState<number | null>(null);
  const everywhere = [...new Set([...steps.flat(), ...usedElsewhere])];

  const setStep = (index: number, methods: SignatureMethod[]) => onChange(steps.map((s, i) => (i === index ? methods : s)));
  const toggle = (index: number, method: SignatureMethod, confirmed = false) => {
    const step = steps[index] ?? [];
    if (step.includes(method)) return setStep(index, step.filter((m) => m !== method));
    if (method === "MULTILATERAL" && !confirmed) return setAskMultilateral(index);
    setStep(index, [...step, method]);
  };
  const addStep = () => {
    onChange([...steps, []]);
    setEditing(steps.length);
  };
  const removeStep = (index: number) => {
    onChange(steps.filter((_, i) => i !== index));
    setEditing(null);
  };

  const autographLate = steps.some((s, i) => i > 0 && s.length === 1 && s[0] === "AUTOGRAFA" && steps.slice(0, i).some((p) => p.some((m) => PADES.includes(m))));

  return (
    <div className="space-y-0">
      <ol aria-label={`Firmas de ${label}`} className="space-y-0">
        {steps.map((step, index) => {
          const open = editing === index || step.length === 0;
          return (
            <li key={index}>
              {index > 0 ? (
                <div className="flex items-center gap-2 py-1.5 pl-[15px] text-xs font-medium text-muted-foreground" aria-hidden>
                  <ArrowDown className="size-3.5" /> y después
                </div>
              ) : null}
              <div
                className={cn(
                  "rounded-xl border bg-background transition-[border-color,box-shadow] duration-200",
                  open ? "border-foreground/70 shadow-[0_1px_2px_rgba(25,25,25,0.05),0_12px_32px_-18px_rgba(25,25,25,0.25)]" : "border-border",
                )}
              >
                <div className="flex items-center gap-3 px-4 py-3">
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                      step.length ? "bg-foreground text-background" : "border border-dashed border-input text-muted-foreground",
                    )}
                  >
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">
                      {steps.length > 1 ? `Firma ${index + 1}` : "Firma"}
                      {step.length > 1 ? <span className="font-normal text-muted-foreground"> · el firmante elige una</span> : null}
                    </p>
                    {step.length ? (
                      <ul className="mt-1.5 flex flex-wrap gap-1.5">
                        {step.map((m) => {
                          const Icon = METHOD_ICONS[m];
                          return (
                            <li key={m} className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-1 text-xs font-medium">
                              <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
                              {METHOD_LABELS[m]}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted-foreground">Elige el tipo de firma.</p>
                    )}
                  </div>
                  {!open ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(index)} aria-label={`Cambiar la firma ${index + 1}`}>
                      <Pencil /> Cambiar
                    </Button>
                  ) : null}
                  {steps.length > 1 ? (
                    <Button type="button" variant="ghost" size="icon" className="size-9" onClick={() => removeStep(index)} aria-label={`Quitar la firma ${index + 1}`}>
                      <Trash2 />
                    </Button>
                  ) : null}
                </div>

                {open ? (
                  <div className="space-y-4 border-t border-border px-4 pb-4 pt-4">
                    {GROUPS.map((group) => {
                      const methods = group.methods.filter((m) => available.includes(m));
                      if (!methods.length) return null;
                      return (
                        <fieldset key={group.title}>
                          <legend className="mb-2 text-xs font-medium text-muted-foreground">{group.title}</legend>
                          <div className="grid gap-2 sm:grid-cols-2">
                            {methods.map((m) => {
                              const Icon = METHOD_ICONS[m];
                              const active = step.includes(m);
                              const reason = active ? null : blockedReason(m, steps, index, everywhere, usedElsewhere);
                              return (
                                <button
                                  key={m}
                                  type="button"
                                  aria-pressed={active}
                                  disabled={Boolean(reason)}
                                  onClick={() => toggle(index, m)}
                                  className={cn(
                                    "group relative flex items-start gap-3 rounded-lg border p-3 text-left outline-none transition-[background-color,border-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                                    active && "border-foreground bg-accent",
                                    !active && !reason && "border-border hover:border-foreground/40 hover:bg-muted/50",
                                    reason && "cursor-not-allowed border-dashed border-border opacity-60",
                                  )}
                                >
                                  <span
                                    className={cn(
                                      "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md",
                                      active ? "bg-foreground text-background" : "bg-muted text-foreground",
                                    )}
                                  >
                                    <Icon className="size-4" strokeWidth={1.75} aria-hidden />
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-medium">{METHOD_LABELS[m]}</span>
                                    <span className="block text-xs leading-snug text-muted-foreground">{reason ?? METHOD_PITCH[m]}</span>
                                  </span>
                                  {active ? <Check className="absolute right-2.5 top-2.5 size-4" strokeWidth={2.5} aria-hidden /> : null}
                                  <span className="sr-only">{active ? "(elegida)" : reason ? "(no disponible)" : ""}</span>
                                </button>
                              );
                            })}
                          </div>
                        </fieldset>
                      );
                    })}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-muted-foreground">
                        {step.length > 1 ? "Con varios tipos, el firmante elige uno." : "Elige uno. Si eliges varios, el firmante escoge."}
                      </p>
                      {step.length ? (
                        <Button type="button" size="sm" onClick={() => setEditing(null)}>
                          <Check /> Listo
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      {autographLate ? (
        <p className="mt-3 text-xs text-muted-foreground">
          La autógrafa se le pedirá antes que la firma digital: después de una firma digital ya no se puede estampar.
        </p>
      ) : null}

      {steps.every((s) => s.length) && steps.length < Math.min(available.length, 4) ? (
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={addStep}>
          <Plus /> Agregar otra firma después
        </Button>
      ) : null}

      <MultilateralWarningDialog
        open={askMultilateral !== null}
        onConfirm={() => {
          const index = askMultilateral!;
          setAskMultilateral(null);
          // Quita la firma digital de todas sus firmas: no conviven con la firma avanzada.
          onChange(
            steps
              .map((s, i) => (i === index ? [...s.filter((m) => !PADES.includes(m)), "MULTILATERAL" as SignatureMethod] : s.filter((m) => !PADES.includes(m))))
              .filter((s, i) => s.length || i === index),
          );
        }}
        onCancel={() => setAskMultilateral(null)}
      />
    </div>
  );
}
