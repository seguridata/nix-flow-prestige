"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";

import { control } from "@/components/new/ficha";
import { cn } from "@/libs/utils";

/** Marco de las páginas públicas del verificador: quien recibe un documento firmado no necesita cuenta. */
export function PublicVerifyShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-canvas px-4 pb-16 sm:px-6">
      <header className="mx-auto flex max-w-[1280px] items-center justify-between gap-5 py-6 min-[106.25rem]:max-w-[1432px]">
        <Link href="/verificar" className="flex items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/seguridata-logo.png" alt="" className="size-8 object-contain" width={32} height={32} />
          <span className="text-[17px] font-semibold tracking-[-0.01em]">
            Prestige <span className="font-normal text-muted-foreground">por SeguriData</span>
          </span>
        </Link>
        <Link href={"/overview" as Route} className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink">
          Ir a Prestige
        </Link>
      </header>
      <main className="mx-auto max-w-[1280px] pt-5 min-[106.25rem]:max-w-[1432px]">{children}</main>
    </div>
  );
}

/** Campo del código con su flecha dentro. */
export function CodeForm({ id, large = false, autoFocus = false }: { id: string; large?: boolean; autoFocus?: boolean }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const clean = code.trim();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (clean) router.push(`/verificar/${encodeURIComponent(clean)}` as Route);
      }}
      className={cn(control, "pl-5 pr-1.5 focus-within:shadow-[inset_0_0_0_2px_var(--brand-green-ink)]", large && "h-[68px] rounded-[18px] pr-3")}
    >
      <input
        id={id}
        aria-label="Código de verificación"
        placeholder="Código de verificación"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        autoFocus={autoFocus}
        className={cn("h-full min-w-0 flex-1 bg-transparent font-mono tracking-[0.03em] outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-muted-foreground", large && "text-lg")}
      />
      <button
        type="submit"
        aria-label="Verificar"
        disabled={!clean}
        className="group/go grid size-11 shrink-0 place-items-center rounded-full bg-foreground text-background outline-none transition-[opacity,transform] duration-200 focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 active:scale-95 disabled:opacity-35"
      >
        <ArrowRight className="size-[17px] transition-transform duration-300 group-enabled/go:group-hover/go:translate-x-0.5" strokeWidth={2} aria-hidden />
      </button>
    </form>
  );
}
