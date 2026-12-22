"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { CTA, CTA_DOT } from "@/components/new/ficha";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh content-center justify-items-start gap-5 bg-canvas px-6 py-16 sm:justify-items-center sm:text-center">
      <h1 className="max-w-[16ch] text-balance text-[clamp(2.375rem,5vw,4.5rem)] font-medium leading-[1.04] tracking-[-0.045em]">No encontramos esta página</h1>
      <p className="max-w-[44ch] text-pretty text-lg text-muted-foreground">Puede que el enlace esté incompleto o que la página ya no exista.</p>
      <Link href="/overview" className={`${CTA} mt-4`}>
        Ir al inicio
        <span className={CTA_DOT}>
          <ArrowRight className="size-4" aria-hidden />
        </span>
      </Link>
    </main>
  );
}
