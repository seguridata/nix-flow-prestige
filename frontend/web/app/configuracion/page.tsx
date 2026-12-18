"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { CONFIG_SECTIONS, filterByRoles } from "@/components/layout/nav-config";
import { PageHeader } from "@/components/layout/page-header";
import { useSession } from "@/store/session-store";

/**
 * Configuración: se entra desde el menú del avatar. Agrupa lo de tu cuenta, el diseño de procesos y el sistema;
 * cada persona ve solo las secciones que su rol permite.
 */
export default function ConfiguracionPage() {
  const { roles } = useSession();
  const sections = filterByRoles(CONFIG_SECTIONS, roles);

  return (
    <AppShell title="Configuración">
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Configuración" description="Tu cuenta y las herramientas que administras, en un solo lugar." />
        <div className="flex flex-col gap-8">
          {sections.map((section) => (
            <section key={section.id} aria-labelledby={`cfg-${section.id}`}>
              <h2 id={`cfg-${section.id}`} className="mb-3 text-sm font-medium text-muted-foreground">
                {section.label}
              </h2>
              <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border/80 bg-background shadow-card">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className="group flex items-center gap-4 px-5 py-4 outline-none transition-colors duration-150 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground shadow-subtle transition-colors duration-200 group-hover:border-primary/50 group-hover:bg-accent">
                          <Icon className="size-4" strokeWidth={1.75} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-foreground">{item.label}</span>
                          <span className="block truncate text-sm text-muted-foreground">{item.hint}</span>
                        </span>
                        <ChevronRight
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
