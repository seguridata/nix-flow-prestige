"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";

import { PROCESS_ITEMS } from "@/components/layout/nav-config";
import { EASE_OUT } from "@/libs/motion";
import { useSession } from "@/store/session-store";

/** Sub-navegación del Taller (Procesos, Flujos, Tablas de consulta): misma píldora que Expedientes. */
export function TallerSubnav() {
  const pathname = usePathname();
  const { roles } = useSession();
  const items = PROCESS_ITEMS.filter(
    (i) => !i.roles || i.roles.some((r) => roles.includes(r)),
  );
  if (items.length < 2) return null;
  return (
    <nav
      aria-label="Taller de procesos"
      className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-foreground/[0.05] p-1"
    >
      {items.map((item) => {
        const href = String(item.href);
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className="relative whitespace-nowrap rounded-full px-4 py-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
          >
            {active ? (
              <motion.span
                layoutId="taller-subnav"
                transition={{ duration: 0.45, ease: EASE_OUT }}
                className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_6px_16px_-10px_rgb(25_25_25/0.4)]"
              />
            ) : null}
            <span
              className={
                active
                  ? "relative font-medium"
                  : "relative text-muted-foreground hover:text-foreground"
              }
            >
              {item.label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
