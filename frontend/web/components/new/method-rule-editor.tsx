"use client";

import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/libs/utils";
import { METHOD_LABELS, describeRule, ruleProblem, type MethodRule } from "@/libs/method-rule";
import type { SignatureMethod } from "@/libs/types";

interface Props {
  /** Etiqueta accesible (p. ej. el nombre del firmante). */
  label: string;
  authorized: SignatureMethod[];
  value: MethodRule | null;
  onChange: (rule: MethodRule | null) => void;
}

/**
 * Editor de una regla Y/O (ADR-009): «Cualquiera» o pasos personalizados. Cada paso es una fila de métodos de los
 * que basta uno; las filas se unen con «y».
 */
export function MethodRuleEditor({ label, authorized, value, onChange }: Props) {
  const custom = value !== null;
  const problem = ruleProblem(value);

  const toggle = (stepIndex: number, method: SignatureMethod) => {
    if (!value) return;
    onChange(
      value.map((step, i) =>
        i !== stepIndex ? step : step.includes(method) ? step.filter((m) => m !== method) : [...step, method],
      ),
    );
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant={custom ? "outline" : "default"} aria-pressed={!custom} onClick={() => onChange(null)}>
          Cualquiera
        </Button>
        <Button
          type="button"
          size="sm"
          variant={custom ? "default" : "outline"}
          aria-pressed={custom}
          onClick={() => onChange(value ?? [[]])}
        >
          Pasos específicos
        </Button>
        <span className="text-sm text-muted-foreground">{describeRule(value?.filter((s) => s.length))}</span>
      </div>

      {custom ? (
        <ol className="space-y-2" aria-label={`Pasos de ${label}`}>
          {value!.map((step, stepIndex) => (
            <li key={stepIndex} className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background p-2">
              <span className="w-10 text-xs font-medium text-muted-foreground">{stepIndex === 0 ? "Firma" : "y"}</span>
              {authorized.map((method, i) => {
                const active = step.includes(method);
                return (
                  <span key={method} className="flex items-center gap-1">
                    {i > 0 ? <span className="text-xs text-muted-foreground">o</span> : null}
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggle(stepIndex, method)}
                      className={cn(
                        "rounded-full border px-3 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active ? "border-foreground bg-accent font-medium" : "border-border text-muted-foreground hover:bg-muted",
                      )}
                    >
                      {METHOD_LABELS[method]}
                    </button>
                  </span>
                );
              })}
              {value!.length > 1 ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="ml-auto size-7"
                  aria-label={`Quitar paso ${stepIndex + 1}`}
                  onClick={() => onChange(value!.filter((_, i) => i !== stepIndex))}
                >
                  <X className="size-4" />
                </Button>
              ) : null}
            </li>
          ))}
          <li>
            <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...value!, []])}>
              <Plus /> Agregar paso (y)
            </Button>
          </li>
        </ol>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
