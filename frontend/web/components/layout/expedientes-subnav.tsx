"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";

import { EASE_OUT } from "@/libs/motion";
import { useSession } from "@/store/session-store";

const ITEMS: { href: Route; label: string; roles?: string[] }[] = [
  { href: "/documentos" as Route, label: "Mis documentos" },
  { href: "/formatos" as Route, label: "Formatos" },
  { href: "/plantillas" as Route, label: "Plantillas de envío", roles: ["sender", "admin"] },
];

/** Sub-navegación de Expedientes: las tres vistas del material comparten esta píldora sobre el título. */
export function ExpedientesSubnav() {
  const pathname = usePathname();
  const { roles } = useSession();
  const items = ITEMS.filter((i) => !i.roles || i.roles.some((r) => roles.includes(r)));
  return (
    <nav aria-label="Expedientes" className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-foreground/[0.05] p-1">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className="relative whitespace-nowrap rounded-full px-4 py-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
          >
            {active ? (
              <motion.span
                layoutId="expedientes-subnav"
                transition={{ duration: 0.45, ease: EASE_OUT }}
                className="absolute inset-0 rounded-full bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_6px_16px_-10px_rgb(25_25_25/0.4)]"
              />
            ) : null}
            <span className={active ? "relative font-medium" : "relative text-muted-foreground hover:text-foreground"}>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
