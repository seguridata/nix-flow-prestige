import Link from "next/link";
import { ArrowLeft } from "lucide-react";

/** Encabezado de crear y editar un formato: volver, nombre en grande, en qué va y sus acciones. */
export function FormatHeader({ title, lead, actions }: { title: string; lead: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="mb-8">
      <Link
        href="/formatos"
        className="-ml-1 inline-flex min-h-11 items-center gap-2 rounded-md px-1 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
      >
        <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden /> Formatos
      </Link>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div className="min-w-0 max-w-[860px]">
          <h1 className="text-balance break-words text-[34px] font-medium leading-[1.06] tracking-[-0.045em] sm:text-[52px]">{title}</h1>
          <div className="mt-3 max-w-[64ch] text-pretty text-lg leading-snug text-muted-foreground">{lead}</div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
      </div>
    </header>
  );
}
