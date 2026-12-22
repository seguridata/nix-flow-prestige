"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { motion, MotionConfig } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, LogOut, Menu, Search, Settings } from "lucide-react";

import { NotificationsBell } from "@/components/layout/notifications-bell";
import {
  filterByRoles,
  isActive,
  isGroupActive,
  PROCESS_ITEMS,
  visibleGroups,
  type NavGroup,
} from "@/components/layout/nav-config";
import { ProductTour } from "@/components/tour/product-tour";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { SeguriDataLogo } from "@/components/brand/logo";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/libs/utils";
import { fetchInbox } from "@/services/inbox-service";
import { useSession } from "@/store/session-store";
import { Companion } from "@/components/companion/companion";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useCompanion } from "@/store/companion-store";

/** Curva de la casa: sale rápido y se asienta suave (ease-out exponencial). */
import { EASE_OUT } from "@/libs/motion";
export { EASE_OUT };

type Group = NavGroup & { match?: string[] };

/** Lo que te toca firmar ahora: el mismo criterio que la Bandeja («Te toca»). */
function useActionCount(enabled: boolean) {
  const { signerId, tenantId } = useSession();
  const inbox = useQuery({
    queryKey: ["inbox", signerId, tenantId],
    queryFn: () => fetchInbox(signerId),
    enabled,
  });
  return useMemo(
    () =>
      (inbox.data ?? []).filter(
        (i) => i.myStatus === "PENDIENTE" && i.myTurn === true && !["COMPLETADA", "RECHAZADA", "CANCELADA", "EXPIRADA"].includes(i.status),
      ).length,
    [inbox.data],
  );
}

const pillBase =
  "relative inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-sm outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring";

/** La isla de navegación: cinco destinos y una píldora que se desliza al que está activo. */
function NavIsland({ groups, pathname, actionCount }: { groups: Group[]; pathname: string; actionCount: number }) {
  return (
    <nav
      aria-label="Principal"
      data-tour="nav"
      className="hidden items-center gap-0.5 rounded-full bg-background p-[5px] shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_10px_30px_-18px_rgb(25_25_25/0.35)] lg:flex"
    >
      {groups.map((group) => {
        const active = isGroupActive(pathname, group);
        const label = (
          <>
            {active ? (
              <motion.span
                layoutId="nav-pill"
                aria-hidden
                className="absolute inset-0 rounded-full bg-foreground"
                transition={{ type: "spring", stiffness: 420, damping: 36 }}
              />
            ) : null}
            <span className={cn("relative", active ? "font-medium text-background" : "text-muted-foreground group-hover:text-foreground")}>
              {group.label}
            </span>
            {group.id === "bandeja" && actionCount > 0 ? (
              <span className={cn("relative text-xs font-semibold tabular-nums", active ? "text-primary" : "text-brand-green-ink")}>
                <span className="sr-only">, </span>
                {actionCount}
                <span className="sr-only"> por firmar</span>
              </span>
            ) : null}
          </>
        );

        if (group.items.length === 1) {
          const item = group.items[0]!;
          return (
            <Link
              key={group.id}
              href={item.href}
              title={item.hint}
              aria-current={active ? "page" : undefined}
              data-tour={item.href === "/overview" ? "overview" : undefined}
              className={cn(pillBase, "group", !active && "hover:bg-foreground/[0.05]")}
            >
              {label}
            </Link>
          );
        }
        return (
          <DropdownMenu key={group.id}>
            <DropdownMenuTrigger className={cn(pillBase, "group", !active && "hover:bg-foreground/[0.05] data-[state=open]:bg-foreground/[0.05]")}>
              {label}
              <ChevronDown
                aria-hidden
                className={cn(
                  "relative size-3.5 transition-transform duration-200 group-data-[state=open]:rotate-180",
                  active ? "text-background/70" : "text-muted-foreground",
                )}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" sideOffset={10} className="w-72 rounded-2xl border-0 p-1.5 shadow-elevated ring-1 ring-foreground/[0.06]">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <DropdownMenuItem key={item.href} asChild>
                    <Link
                      href={item.href}
                      aria-current={isActive(pathname, item.href) ? "page" : undefined}
                      className="flex cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 outline-none data-[highlighted]:bg-muted"
                    >
                      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                        <Icon className="size-4" strokeWidth={1.5} aria-hidden />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{item.label}</span>
                        <span className="block text-xs leading-snug text-muted-foreground">{item.hint}</span>
                      </span>
                    </Link>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </nav>
  );
}

/** El menú del teléfono: los mismos destinos, con sus elementos a la vista. */
function MobileNav({ groups, pathname, onNavigate }: { groups: Group[]; pathname: string; onNavigate: () => void }) {
  return (
    <nav aria-label="Principal" className="flex flex-col gap-5">
      {groups.map((group) => (
        <div key={group.id} className="flex flex-col gap-0.5">
          {group.items.length > 1 ? <p className="px-3 pb-1 text-xs font-medium text-muted-foreground">{group.label}</p> : null}
          {group.items.map((item) => {
            const active = isActive(pathname, item.href) || (group.items.length === 1 && isGroupActive(pathname, group));
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "bg-foreground font-medium text-background" : "text-foreground hover:bg-muted",
                )}
              >
                <Icon className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} strokeWidth={1.5} aria-hidden />
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export function AppShell({
  children,
  title,
  actions,
  wide = false,
  tone = "canvas",
}: {
  children: React.ReactNode;
  /** Nombre de la pantalla: ya no se pinta (la isla marca dónde estás), pero queda para lectores de pantalla. */
  title?: React.ReactNode;
  actions?: React.ReactNode;
  /** En pantallas muy anchas el encabezado se alinea con las páginas que pasan de 1280 px. */
  wide?: boolean;
  /** `sage`: mesa de trabajo en verde grisáceo, para las pantallas donde la hoja es la protagonista. */
  tone?: "canvas" | "sage";
}) {
  const pathname = usePathname();
  const { name, email, roles } = useSession();
  const groups = visibleGroups(roles);
  const taller = filterByRoles([{ id: "taller", label: "Taller", items: PROCESS_ITEMS }], roles)[0]?.items ?? [];
  const companionOpen = useCompanion((s) => s.open);
  const showCompanion = useCompanion((s) => s.show);
  // En el teléfono el panel cubre toda la pantalla: lo de atrás no debe recibir foco.
  const phone = useMediaQuery("(max-width: 39.99rem)");
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const places = [...groups.flatMap((g) => g.items), ...taller];
  const canSend = roles.includes("sender") || roles.includes("admin");
  const actionCount = useActionCount(roles.length > 0);
  const initials = name
    .split(" ")
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("min-h-screen bg-canvas pr-[var(--companion)] [--companion:0px]", companionOpen && "min-[90rem]:[--companion:min(36rem,calc(100vw-64rem))]", tone === "sage" && "[--canvas:#dfe4d8]")}>
        <div inert={companionOpen && phone}>
        <a
          href="#contenido"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
        >
          Saltar al contenido
        </a>

        <header className="@container/top sticky top-0 z-30 bg-canvas/80 px-4 py-3 backdrop-blur-md supports-[backdrop-filter]:bg-canvas/70 sm:px-6 lg:px-10 lg:py-4">
          <div className={cn("mx-auto flex max-w-[1280px] items-center justify-between gap-3", wide && "min-[1700px]:max-w-[1432px]")}>
            <div className="flex min-w-0 items-center gap-2">
              <div className="lg:hidden">
                <Sheet open={menuOpen} onOpenChange={setMenuOpen} direction="left">
                  <SheetTrigger className="grid size-10 place-items-center rounded-full hover:bg-foreground/5" aria-label="Abrir menú">
                    <Menu className="size-5" strokeWidth={1.5} />
                  </SheetTrigger>
                  <SheetContent
                    title="Navegación"
                    className="inset-y-0 left-0 h-full w-[min(340px,88vw)] overflow-y-auto bg-canvas p-4"
                  >
                    <div className="px-2 pb-6 pt-2">
                      <SeguriDataLogo />
                    </div>
                    <MobileNav groups={groups} pathname={pathname} onNavigate={() => setMenuOpen(false)} />
                  </SheetContent>
                </Sheet>
              </div>
              <SeguriDataLogo />
              {title ? <span className="sr-only">{title}</span> : null}
            </div>

            <NavIsland groups={groups} pathname={pathname} actionCount={actionCount} />

            <div className="flex items-center gap-1.5 sm:gap-2.5">
              {actions}
              <button
                type="button"
                onClick={() => showCompanion("buscar")}
                data-tour="buscar"
                aria-label="Buscar o preguntar"
                title="Buscar documentos, solicitudes y personas"
                className="flex h-10 items-center gap-2.5 rounded-full px-3 text-sm text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-ring @min-[70rem]/top:bg-foreground/[0.05] @min-[70rem]/top:px-4"
              >
                <Search className="size-4" strokeWidth={1.5} aria-hidden />
                <span className="hidden @min-[70rem]/top:inline">Buscar o preguntar</span>
                <kbd className="hidden font-mono text-[10px] text-muted-foreground/80 @min-[70rem]/top:inline">Ctrl K</kbd>
              </button>
              {canSend ? (
                <Link
                  href="/new"
                  data-tour="enviar"
                  className="group flex h-10 items-center gap-2.5 rounded-full bg-foreground pl-1.5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98] sm:pl-4"
                >
                  <span className="sr-only sm:not-sr-only">Enviar a firma</span>
                  <span className="grid size-7 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-px group-hover:translate-x-0.5 group-hover:scale-105">
                    <ArrowUpRight className="size-3.5" strokeWidth={2.25} aria-hidden />
                  </span>
                </Link>
              ) : null}
              <div data-tour="notify">
                <NotificationsBell />
              </div>
              <Popover open={accountOpen} onOpenChange={setAccountOpen}>
                <PopoverTrigger
                  aria-label="Cuenta y configuración"
                  className="rounded-full outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Avatar className="size-10">
                    <AvatarFallback className="bg-foreground text-[13px] font-semibold text-background">{initials}</AvatarFallback>
                  </Avatar>
                </PopoverTrigger>
                <PopoverContent align="end" sideOffset={10} className="w-72 rounded-2xl border-0 p-1.5 shadow-elevated ring-1 ring-foreground/[0.06]">
                  <div className="px-3 pb-3 pt-2">
                    <p className="truncate text-sm font-medium">{name}</p>
                    {email ? <p className="truncate text-xs text-muted-foreground">{email}</p> : null}
                  </div>
                  <Link
                    href={"/configuracion" as Route}
                    onClick={() => setAccountOpen(false)}
                    aria-current={pathname.startsWith("/configuracion") ? "page" : undefined}
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm hover:bg-muted"
                  >
                    <Settings className="size-4" strokeWidth={1.5} aria-hidden /> Configuración
                  </Link>
                  {taller.length > 0 ? (
                    <div className="mt-1 border-t border-border/70 pt-1">
                      <p className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">Taller de procesos</p>
                      {taller.map((item) => {
                        const Icon = item.icon;
                        return (
                          <Link
                            key={item.href}
                            href={item.href}
                            onClick={() => setAccountOpen(false)}
                            aria-current={isActive(pathname, item.href) ? "page" : undefined}
                            className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm hover:bg-muted"
                          >
                            <Icon className="size-4" strokeWidth={1.5} aria-hidden /> {item.label}
                          </Link>
                        );
                      })}
                    </div>
                  ) : null}
                  <div className="mt-1 border-t border-border/70 pt-1">
                    <a href="/api/auth/logout" className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm hover:bg-muted">
                      <LogOut className="size-4" strokeWidth={1.5} aria-hidden /> Cerrar sesión
                    </a>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </header>

        <motion.main
          id="contenido"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: EASE_OUT }}
          className="px-4 pb-28 pt-6 sm:px-8 sm:pb-28 sm:pt-8 lg:px-10"
        >
          {children}
        </motion.main>
        </div>
        {/* El asistente consulta con los permisos de la sesión; solo admin puede guardar borradores. */}
        <Companion places={places} canAsk={roles.length > 0} canDraft={roles.includes("admin")} />
        <ProductTour />
      </div>
    </MotionConfig>
  );
}
