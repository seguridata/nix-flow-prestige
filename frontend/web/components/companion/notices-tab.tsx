"use client";

import type { Route } from "next";
import Link from "next/link";
import { motion } from "motion/react";

import { Skeleton } from "@/components/ui/skeleton";
import { useNotifications } from "@/hooks/use-notifications";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/** «Hace 12 min», «Hoy, 9:02 a.m.», «Ayer» o la fecha. */
export function noticeWhen(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "Ahora";
  if (minutes < 60) return `Hace ${minutes} min`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return `Hoy, ${date.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", hour12: true })}`;
  if (days === 1) return "Ayer";
  return date.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

export function NoticesTab({ onLeave }: { onLeave: () => void }) {
  const { query, unread, markRead, markAll } = useNotifications();
  const notices = query.data ?? [];

  if (query.isPending)
    return (
      <div role="status" aria-label="Cargando avisos" className="grid gap-3">
        <Skeleton className="h-16 rounded-2xl" />
        <Skeleton className="h-16 rounded-2xl" />
        <Skeleton className="h-16 rounded-2xl" />
      </div>
    );
  if (query.isError)
    return (
      <div role="alert" className="text-base">
        <p>No pudimos cargar tus avisos.</p>
        <button type="button" onClick={() => void query.refetch()} className="mt-4 h-11 rounded-full bg-foreground/[0.07] px-5 text-sm font-semibold outline-none hover:bg-foreground/[0.11] focus-visible:ring-2 focus-visible:ring-brand-green-ink">
          Reintentar
        </button>
      </div>
    );
  if (!notices.length) return <p className="text-base text-muted-foreground">No tienes avisos. Aquí verás cuándo te toca firmar y qué pasó con lo que enviaste.</p>;

  return (
    <>
      <ul className="divide-y divide-foreground/10">
        {notices.map((n, i) => (
          <motion.li key={n.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, delay: Math.min(i, 8) * 0.05, ease: EASE_OUT }}>
            <Link
              href={(n.href ?? "/overview") as Route}
              onClick={() => {
                if (!n.read) markRead.mutate(n.id);
                onLeave();
              }}
              className="-mx-3 grid min-h-[68px] grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-3.5 rounded-2xl px-3 py-2.5 outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-green-ink"
            >
              <span aria-hidden className={cn("size-2.5 rounded-full", !n.read && "bg-brand-green-ink")} />
              <span className="min-w-0">
                <span className={cn("block text-base", !n.read && "font-semibold")}>
                  {n.title}
                  {n.read ? null : <span className="sr-only"> (sin leer)</span>}
                </span>
                <span className="line-clamp-2 text-sm text-muted-foreground">{n.body}</span>
              </span>
              <span className="text-[13px] text-muted-foreground">{noticeWhen(n.createdAt)}</span>
            </Link>
          </motion.li>
        ))}
      </ul>
      {unread > 0 ? (
        <button type="button" disabled={markAll.isPending} onClick={() => markAll.mutate()} className="mt-3 min-h-11 rounded-md text-sm underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink disabled:opacity-50">
          Marcar todo como leído
        </button>
      ) : null}
    </>
  );
}
