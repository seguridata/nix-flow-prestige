"use client";

import { Check } from "lucide-react";

import { ROLE_ORDER, ROLE_TEXT, type PlatformRole } from "@/libs/platform-users";
import { cn } from "@/libs/utils";

/**
 * Roles como fichas que se marcan: nombre y qué permite, para que quien asigna sepa lo que da.
 * `locked` deja un rol fijo (p. ej. tu propio admin), con el motivo en `lockedHint`.
 */
export function RolePicker({
  value,
  onChange,
  locked = [],
  lockedHint,
  disabled,
  idPrefix,
}: {
  value: PlatformRole[];
  onChange: (next: PlatformRole[]) => void;
  locked?: PlatformRole[];
  lockedHint?: string;
  disabled?: boolean;
  idPrefix: string;
}) {
  const toggle = (role: PlatformRole) => {
    if (locked.includes(role)) return;
    const next = value.includes(role) ? value.filter((r) => r !== role) : [...value, role];
    onChange(ROLE_ORDER.filter((r) => next.includes(r)));
  };
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2" disabled={disabled}>
      <legend className="sr-only">Roles</legend>
      {ROLE_ORDER.map((role) => {
        const on = value.includes(role);
        const isLocked = locked.includes(role);
        const id = `${idPrefix}-${role}`;
        return (
          <label
            key={role}
            htmlFor={id}
            title={isLocked ? lockedHint : undefined}
            className={cn(
              "group relative flex min-h-[76px] cursor-pointer items-start gap-3 rounded-2xl p-3.5 ring-1 transition-[background-color,box-shadow,color] duration-200",
              on ? "bg-foreground text-background ring-foreground" : "bg-foreground/[0.03] ring-foreground/[0.08] hover:bg-foreground/[0.06]",
              isLocked && "cursor-not-allowed",
              role === "admin" && "sm:col-span-2",
              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
            )}
          >
            <input id={id} type="checkbox" className="sr-only" checked={on} disabled={isLocked || disabled} onChange={() => toggle(role)} />
            <span
              aria-hidden
              className={cn(
                "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ring-1 transition-colors duration-200",
                on ? "bg-primary text-foreground ring-primary" : "ring-foreground/25",
              )}
            >
              {on ? <Check className="size-3" strokeWidth={3} /> : null}
            </span>
            <span className="min-w-0">
              <span className="block text-[14.5px] font-semibold">{ROLE_TEXT[role].label}</span>
              <span className={cn("mt-0.5 block text-[13px] leading-snug", on ? "text-background/70" : "text-muted-foreground")}>
                {isLocked && lockedHint ? lockedHint : ROLE_TEXT[role].detail}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
