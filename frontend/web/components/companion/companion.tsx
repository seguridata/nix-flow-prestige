"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { MessageSquareText, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { ChatPanel, useAsk } from "@/components/chat/chat-panel";
import { NoticesTab } from "@/components/companion/notices-tab";
import { SearchTab } from "@/components/companion/search-tab";
import type { NavItem } from "@/components/layout/nav-config";
import { CTA, CTA_DOT, SPRING } from "@/components/new/ficha";
import { startPrestigeTour } from "@/components/tour/product-tour";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useNotifications } from "@/hooks/use-notifications";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";
import { useCompanion, type CompanionTab } from "@/store/companion-store";
import { useSession } from "@/store/session-store";

/** Desde aquí el panel cabe junto a la página sin taparla; antes se pone encima. */
const BESIDE = "(min-width: 90rem)";

const TABS: { id: CompanionTab; label: string }[] = [
  { id: "buscar", label: "Buscar" },
  { id: "preguntar", label: "Preguntar" },
  { id: "avisos", label: "Avisos" },
];

/** Ctrl K abre la búsqueda; si ya está a la vista, cierra el panel. */
function useShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      const { open, tab, show, close } = useCompanion.getState();
      if (open && tab === "buscar") close();
      else show("buscar");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * El compañero: buscar, preguntar y avisos en un panel a la derecha. En pantallas anchas la página se recorre para
 * hacerle lugar (`--companion`, ver AppShell); en las demás se pone encima.
 */
export function Companion({ places, canAsk, canDraft }: { places: NavItem[]; canAsk: boolean; canDraft: boolean }) {
  const { open, tab, wantsFocus, focused, show, setTab, close } = useCompanion();
  const { signerId } = useSession();
  const { unread } = useNotifications();
  const ask = useAsk();
  const beside = useMediaQuery(BESIDE);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const pathname = usePathname() ?? "";
  useShortcut();

  // Estas pantallas traen su propia barra abajo: en pantallas angostas el botón sube para no taparla.
  const raised = /^\/(documents\/[^/]+|inbox\/firmar|onboarding\/mesa)$/.test(pathname);
  const tabs = canAsk ? TABS : TABS.filter((t) => t.id !== "preguntar");
  const current = tabs.some((t) => t.id === tab) ? tab : "buscar";

  // Los avisos no tienen campo: el foco va al panel.
  useEffect(() => {
    if (!open || !wantsFocus || current !== "avisos") return;
    panel.current?.focus({ preventScroll: true });
    focused();
  }, [open, wantsFocus, focused, current]);

  const leave = () => {
    if (!beside) close();
  };
  const dismiss = () => {
    close();
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  };

  return (
    <>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.aside
            key="panel"
            ref={panel}
            tabIndex={-1}
            aria-label="Buscar, asistente y avisos"
            initial={{ opacity: 0, x: 80 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 60, transition: { duration: 0.2, ease: EASE_OUT } }}
            transition={{ duration: 0.6, ease: EASE_OUT }}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.defaultPrevented) return;
              e.stopPropagation();
              dismiss();
            }}
            className="fixed inset-2 z-[46] outline-none flex flex-col rounded-[28px] bg-background px-5 pb-3 pt-5 shadow-[0_0_0_1px_rgb(25_25_25/0.05),0_50px_90px_-50px_rgb(25_25_25/0.5)] sm:inset-y-4 sm:left-auto sm:right-4 sm:w-[min(27.5rem,calc(100vw-2rem))] sm:rounded-[32px] sm:px-7 sm:pt-7 min-[90rem]:w-[min(35rem,calc(100vw-65rem))]"
          >
            <div className="flex shrink-0 items-center justify-between gap-3">
              <h2 className="flex items-center gap-3 text-xl font-semibold tracking-[-0.02em]">
                <motion.span
                  aria-hidden
                  animate={{ scale: [1, 1.1, 1], rotate: [0, 40, 0] }}
                  transition={{ duration: 8, repeat: Infinity, ease: "easeInOut" }}
                  className="size-9 rounded-full bg-[radial-gradient(circle_at_32%_28%,#d6f08c,#84bd00_55%,#3f5c00)]"
                />
                {canAsk ? "Asistente" : "Prestige"}
              </h2>
              <button type="button" aria-label="Cerrar el panel" onClick={dismiss} className="-mr-2 grid size-11 place-items-center rounded-full outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-brand-green-ink">
                <X className="size-5" strokeWidth={1.6} aria-hidden />
              </button>
            </div>

            <div role="group" aria-label="Qué quieres hacer" className="mt-4 flex shrink-0 rounded-full bg-foreground/[0.07] p-1">
              {tabs.map((t) => {
                const on = t.id === current;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setTab(t.id)}
                    className={cn("relative h-11 flex-1 rounded-full text-[15px] outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-brand-green-ink", on ? "font-semibold" : "text-muted-foreground hover:text-foreground")}
                  >
                    {on ? <motion.span layoutId="companero-pestana" aria-hidden transition={SPRING} className="absolute inset-0 rounded-full bg-background shadow-[0_6px_14px_-8px_rgb(25_25_25/0.5)]" /> : null}
                    <span className="relative">
                      {t.label}
                      {t.id === "avisos" && unread > 0 ? (
                        <span className="ml-1.5 text-[13px] font-semibold tabular-nums text-brand-green-ink">
                          {unread}
                          <span className="sr-only"> sin leer</span>
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>

            <motion.div key={current} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE_OUT }} className="mt-5 flex min-h-0 flex-1 flex-col">
              {current === "buscar" ? (
                <SearchTab
                  places={places}
                  onLeave={leave}
                  onAsk={
                    canAsk
                      ? (question) => {
                          show("preguntar");
                          ask(question);
                        }
                      : undefined
                  }
                />
              ) : current === "preguntar" ? (
                <ChatPanel canDraft={canDraft} onLeave={leave} />
              ) : (
                <div className="-mx-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
                  <NoticesTab onLeave={leave} />
                </div>
              )}
            </motion.div>

            <button
              type="button"
              onClick={() => {
                leave();
                void startPrestigeTour(signerId);
              }}
              className="mt-1 min-h-10 shrink-0 self-start rounded-md text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink"
            >
              Ver el recorrido de Prestige
            </button>
          </motion.aside>
        ) : null}
      </AnimatePresence>

      {canAsk && !open ? (
        <button
          ref={opener}
          type="button"
          onClick={() => show("preguntar")}
          aria-label="Abrir el asistente de IA"
          className={cn(CTA, "fixed bottom-5 right-5 z-40 shadow-elevated", raised && "max-xl:bottom-[104px]")}
        >
          Asistente
          <span className={CTA_DOT}>
            <MessageSquareText className="size-[17px]" strokeWidth={1.8} aria-hidden />
          </span>
        </button>
      ) : null}
    </>
  );
}
