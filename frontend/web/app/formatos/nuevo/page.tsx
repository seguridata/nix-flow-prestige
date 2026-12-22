"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { ArrowRight, FileText, FileUp } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { pillButton } from "@/components/formats/edit-row";
import { FormatHeader } from "@/components/formats/format-header";
import { FormatEditor } from "@/components/formats/format-editor";
import { EASE_OUT } from "@/libs/motion";
import { useSession } from "@/store/session-store";
import { fetchFlowDefinitions, type FormatKind } from "@/services/formats-service";

const CHOICES: { kind: FormatKind; title: string; text: string; icon: typeof FileUp }[] = [
  {
    kind: "PDF",
    title: "Subir un PDF",
    text: "Ya tienes el documento. Subes el PDF y marcas dónde va cada dato.",
    icon: FileUp,
  },
  {
    kind: "FORM",
    title: "Formato digital",
    text: "Sin PDF. Defines los datos y quién firma, y el sistema genera la hoja.",
    icon: FileText,
  },
];

function NuevoFormatoContent() {
  const { roles, tenantId } = useSession();
  const flowKey = useSearchParams().get("flow");
  const selectedFlow = useQuery({ queryKey: ["flows", "published"], queryFn: () => fetchFlowDefinitions(true), enabled: !!flowKey && roles.includes("admin") });
  const candidates = (selectedFlow.data ?? []).filter(d => d.key === flowKey && d.flow);
  const seed = candidates.filter(d => d.tenantId === tenantId).sort((a, b) => b.version - a.version)[0] ?? candidates.sort((a, b) => b.version - a.version)[0];
  const [mode, setMode] = useState<FormatKind | null>(null);
  return (
    <AppShell title="Nuevo formato" wide>
      <div className="mx-auto max-w-[1280px] min-[106.25rem]:max-w-[1432px]">
      {!roles.includes("admin") ? (
        <FormatHeader title="Nuevo formato" lead="Solo el administrador puede crear formatos." />
      ) : flowKey && selectedFlow.isLoading ? (
        <FormatHeader title="Nuevo formato" lead={<p role="status">Preparando el flujo publicado…</p>} />
      ) : flowKey && !seed ? (
        <FormatHeader
          title="Nuevo formato"
          lead={<p role="alert">Este flujo no está publicado o ya no está disponible. Revísalo antes de conectarlo a un formato.</p>}
          actions={
            <Link href={`/process?process=${encodeURIComponent(flowKey)}` as never} className={pillButton}>
              Revisar proceso
            </Link>
          }
        />
      ) : mode ? (
        <FormatEditor mode={mode} proposal={seed?.flow ? { name: seed.name, description: seed.description, flow: seed.flow, flowKey: seed.key, flowVersion: seed.version } : undefined} />
      ) : (
        <>
          <FormatHeader
            title="Nuevo formato"
            lead={seed ? `Usarás «${seed.name}» con sus ${seed.flow!.steps.length} pasos. Elige de dónde sale la hoja.` : "Cualquier persona lo llena y lo envía a firma. Elige de dónde sale la hoja."}
          />
          <ul className="grid gap-5 md:grid-cols-2">
            {CHOICES.map((c, i) => (
              <motion.li key={c.kind} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.08 + i * 0.08 }}>
                <button
                  type="button"
                  onClick={() => setMode(c.kind)}
                  className="group flex h-full min-h-[300px] w-full flex-col items-start justify-between gap-10 rounded-[28px] bg-background p-8 text-left shadow-[0_0_0_1px_rgb(25_25_25/0.04),0_32px_64px_-44px_rgb(25_25_25/0.35)] outline-none transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-4 sm:p-10"
                >
                  <c.icon className="size-10" strokeWidth={1.3} aria-hidden />
                  <span className="flex w-full items-end justify-between gap-6">
                    <span>
                      <span className="block text-[28px] font-medium leading-tight tracking-[-0.03em]">{c.title}</span>
                      <span className="mt-2 block max-w-[42ch] text-pretty text-base leading-snug text-muted-foreground">{c.text}</span>
                    </span>
                    <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-full bg-foreground/[0.06] transition-colors duration-300 group-hover:bg-primary">
                      <ArrowRight className="size-5" strokeWidth={1.8} />
                    </span>
                  </span>
                </button>
              </motion.li>
            ))}
          </ul>
        </>
      )}
      </div>
    </AppShell>
  );
}

export default function NuevoFormatoPage() {
  return (
    <Suspense fallback={<div className="p-8">Preparando formato…</div>}>
      <NuevoFormatoContent />
    </Suspense>
  );
}
