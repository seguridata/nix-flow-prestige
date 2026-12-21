"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { ArrowRight, ShieldCheck } from "lucide-react";

/**
 * Entrada del verificador: se escribe el código que trae el expediente (o su QR) y se abre `/verificar/[code]`.
 * Es pública, como la página del código: quien recibe un documento firmado no necesita cuenta para comprobarlo.
 */
export default function VerificarPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const clean = code.trim();

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col px-4 pb-12 pt-6">
      <header className="mb-14 flex items-center justify-between gap-4 border-b border-border pb-4">
        <span className="flex items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/seguridata-logo.png" alt="" className="size-8 rounded-md object-contain" width={32} height={32} />
          <span className="flex flex-col leading-none">
            <span className="text-[17px] font-semibold tracking-tight">Prestige</span>
            <span className="mt-0.5 text-xs text-muted-foreground">Verificación de documento</span>
          </span>
        </span>
        <Link href={"/overview" as Route} className="rounded-sm text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
          Ir a Prestige
        </Link>
      </header>

      <ShieldCheck className="size-10 stroke-[1.5] text-brand-green-ink" aria-hidden />
      <h1 className="mt-4 text-balance text-3xl font-semibold tracking-[-0.025em] sm:text-4xl">Comprueba un documento firmado</h1>
      <p className="mt-3 max-w-[56ch] text-pretty text-base leading-relaxed text-muted-foreground">
        Escribe el código de verificación que aparece en el documento o en su constancia. Verás quién firmó, cuándo y si el archivo sigue íntegro.
      </p>

      <form
        className="mt-8"
        onSubmit={(e) => {
          e.preventDefault();
          if (clean) router.push(`/verificar/${encodeURIComponent(clean)}` as Route);
        }}
      >
        <label htmlFor="codigo" className="mb-2 block text-sm font-medium">
          Código de verificación
        </label>
        <div className="flex gap-2 rounded-2xl bg-muted p-1.5">
          <input
            id="codigo"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="h-11 min-w-0 flex-1 rounded-xl bg-background px-4 font-mono text-[15px] tracking-[0.04em] outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <button
            type="submit"
            disabled={!clean}
            className="group flex h-11 items-center gap-2 rounded-xl bg-foreground px-5 text-sm font-medium text-background outline-none transition-[opacity,transform] duration-200 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] disabled:opacity-40"
          >
            Verificar
            <ArrowRight className="size-4 transition-transform duration-300 group-enabled:group-hover:translate-x-0.5" aria-hidden />
          </button>
        </div>
      </form>
    </main>
  );
}
