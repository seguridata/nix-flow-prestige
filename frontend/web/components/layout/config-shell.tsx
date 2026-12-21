"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Search } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { CONFIG_SECTIONS, filterByRoles, isActive, type NavGroup } from "@/components/layout/nav-config";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { apiClient } from "@/services/api-client";
import { useSession } from "@/store/session-store";

/** Rutas del índice que viven fuera de `/configuracion` (el Taller): se abren en su propia pantalla. */
const isOutside = (href: string) => !href.startsWith("/configuracion");

/** Problemas que Operación enseña primero: servicios caídos y flujos detenidos. Mismas consultas, misma caché. */
function useOperationAlerts(enabled: boolean): number {
  const health = useQuery({
    queryKey: ["ops-health"],
    queryFn: () => apiClient.get<{ postgres: boolean; objectStorage: boolean }>("/operations/health"),
    enabled,
  });
  const runs = useQuery({
    queryKey: ["workflow-runs"],
    queryFn: () => apiClient.get<{ status: string; lastError?: string | null }[]>("/workflows"),
    enabled,
  });
  const down = health.data ? Number(!health.data.postgres) + Number(!health.data.objectStorage) : 0;
  const broken = (runs.data ?? []).filter((r) => Boolean(r.lastError) || /FALL|ERROR/i.test(r.status)).length;
  return down + broken;
}

/** Filtra el índice por nombre o descripción, sin acentos ni mayúsculas. */
export function filterConfigSections(groups: NavGroup[], query: string): NavGroup[] {
  const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const q = norm(query.trim());
  if (!q) return groups;
  return groups
    .map((g) => ({ ...g, items: g.items.filter((i) => norm(`${i.label} ${i.hint}`).includes(q)) }))
    .filter((g) => g.items.length > 0);
}

function ConfigIndex({ groups, pathname, alerts }: { groups: NavGroup[]; pathname: string; alerts: number }) {
  return (
    <nav aria-label="Configuración" className="flex flex-col gap-5">
      {groups.map((group) => (
        <div key={group.id}>
          <p className="mb-1.5 px-3.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">{group.label}</p>
          <ul className="flex flex-col gap-0.5">
            {group.items.map((item) => {
              const active = isActive(pathname, item.href);
              const Icon = item.icon;
              const outside = isOutside(item.href);
              const showAlert = item.href === "/configuracion/operacion" && alerts > 0;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    title={item.hint}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex min-h-11 items-center gap-3 rounded-2xl px-3.5 text-[14.5px] outline-none transition-[color,padding] duration-300 focus-visible:ring-2 focus-visible:ring-ring",
                      active ? "font-semibold text-foreground" : "text-muted-foreground hover:pl-[18px] hover:text-foreground",
                    )}
                  >
                    {active ? (
                      <motion.span
                        layoutId="config-active"
                        aria-hidden
                        className="absolute inset-0 rounded-2xl bg-background shadow-[0_1px_2px_rgb(25_25_25/0.06),0_10px_24px_-16px_rgb(25_25_25/0.4)]"
                        transition={{ type: "spring", stiffness: 420, damping: 36 }}
                      >
                        <span className="absolute inset-y-2.5 left-0 w-[3px] rounded-full bg-primary" />
                      </motion.span>
                    ) : (
                      <span aria-hidden className="absolute inset-0 rounded-2xl bg-foreground/[0.045] opacity-0 transition-opacity duration-200 group-hover:opacity-100" />
                    )}
                    <Icon className="relative size-[17px] shrink-0" strokeWidth={1.6} aria-hidden />
                    <span className="relative flex-1 truncate">{item.label}</span>
                    {showAlert ? (
                      <span className="relative inline-grid h-5 min-w-5 place-items-center rounded-full bg-destructive/10 px-1.5 text-[11.5px] font-semibold tabular-nums text-destructive">
                        {alerts}
                        <span className="sr-only">{alerts === 1 ? " aviso" : " avisos"}</span>
                      </span>
                    ) : null}
                    {outside ? (
                      <ArrowUpRight
                        aria-hidden
                        className="relative size-3.5 shrink-0 text-muted-foreground opacity-0 transition-[opacity,transform] duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                      />
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * Configuración como índice y detalle: el índice queda fijo a la izquierda y la sección abierta a la derecha,
 * así se cambia de ajuste sin volver atrás. En el teléfono el índice se vuelve una fila de píldoras.
 * Las secciones del Taller (Procesos, Flujos, Tablas) abren su propia pantalla.
 */
export function ConfigShell({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { name, email, roles } = useSession();
  const groups = useMemo(() => filterByRoles(CONFIG_SECTIONS, roles), [roles]);
  const [query, setQuery] = useState("");
  const shown = filterConfigSections(groups, query);
  const searchRef = useRef<HTMLInputElement>(null);
  const alerts = useOperationAlerts(["sender", "rh", "admin"].some((r) => roles.includes(r)));
  const current = groups.flatMap((g) => g.items.map((i) => ({ group: g.label, item: i }))).find(({ item }) => isActive(pathname, item.href));
  const initials = name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  // «/» lleva al buscador del índice, como en el resto de la casa; no interfiere si ya estás escribiendo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <AppShell title={title}>
      <div className="mx-auto grid max-w-[1280px] grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-9">
        <aside className="min-w-0 lg:sticky lg:top-28 lg:self-start">
          <div className="hidden items-center gap-3 rounded-[20px] bg-foreground p-4 text-background lg:flex">
            <span className="grid size-[42px] shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-foreground">
              {initials || "·"}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-semibold">{name}</span>
              {email ? <span className="block truncate text-[12.5px] text-background/60">{email}</span> : null}
            </span>
          </div>

          <label className="relative mt-3 hidden lg:block">
            <span className="sr-only">Buscar un ajuste</span>
            <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-[15px] -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
              placeholder="Buscar un ajuste"
              className="h-[42px] w-full rounded-2xl bg-foreground/[0.05] pl-10 pr-9 text-sm outline-none transition-[background,box-shadow] duration-200 placeholder:text-muted-foreground focus:bg-background focus:shadow-[0_0_0_1.5px_var(--color-foreground)] [&::-webkit-search-cancel-button]:hidden"
            />
            <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-muted-foreground">/</kbd>
          </label>

          {/* Teléfono: el índice como fila de píldoras que se desliza. */}
          <nav aria-label="Configuración" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 lg:hidden">
            {groups.flatMap((g) => g.items).map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex h-10 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active ? "bg-foreground font-medium text-background" : "bg-foreground/[0.05] text-muted-foreground",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="mt-2 hidden lg:block">
            {shown.length ? (
              <ConfigIndex groups={shown} pathname={pathname} alerts={alerts} />
            ) : (
              <p className="px-3.5 py-6 text-sm text-muted-foreground">Ningún ajuste se llama así.</p>
            )}
          </div>
        </aside>

        <AnimatePresence mode="wait" initial={false}>
          <motion.section
            key={pathname}
            aria-labelledby="config-title"
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -12 }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
            className="min-w-0 rounded-[28px] bg-background p-5 shadow-card sm:p-8 lg:p-10"
          >
            {current ? (
              <p className="text-[13px] text-muted-foreground">
                {current.group}
                <span aria-hidden className="mx-1.5">/</span>
                <span className="text-foreground">{current.item.label}</span>
              </p>
            ) : null}
            <header className="mt-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-border/70 pb-7">
              <div className="min-w-0 max-w-[62ch]">
                <h1 id="config-title" className="text-balance text-3xl font-medium leading-[1.05] tracking-[-0.03em] sm:text-[40px]">
                  {title}
                </h1>
                {description ? <p className="mt-3 text-pretty text-base leading-relaxed text-muted-foreground">{description}</p> : null}
              </div>
              {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
            </header>
            <div className="pt-7">{children}</div>
          </motion.section>
        </AnimatePresence>
      </div>
    </AppShell>
  );
}
