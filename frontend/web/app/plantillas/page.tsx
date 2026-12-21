"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { FileStack, Plus } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/layout/app-shell";
import { ExpedientesSubnav } from "@/components/layout/expedientes-subnav";
import { DraftBar, TemplateComparator, draftFrom, type TemplateDraftState } from "@/components/templates/template-comparator";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { draftToTemplateBody, type EnvelopeTemplate } from "@/libs/envelope-template";
import { EASE_OUT } from "@/libs/motion";
import { createEnvelopeTemplate, fetchEnvelopeTemplates } from "@/services/signature-requests-service";

/**
 * Plantillas de envío como comparador (propuesta «Plantillas 2»): una columna por plantilla y la nueva se arma en
 * la última, copiando otra o desde cero. El nombre es único y no se edita, así que «cambiar» es duplicar.
 */
export default function PlantillasPage() {
  const queryClient = useQueryClient();
  const reduce = useReducedMotion();
  const { data: templates, isLoading, isError, refetch } = useQuery({
    queryKey: ["envelope-templates"],
    queryFn: fetchEnvelopeTemplates,
  });
  const [editing, setEditing] = useState<TemplateDraftState | null>(null);

  const save = useMutation({
    mutationFn: (state: TemplateDraftState) => createEnvelopeTemplate(draftToTemplateBody(state.name, state.draft)),
    onSuccess: async (created) => {
      toast.success(`Plantilla «${created.name}» guardada.`);
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["envelope-templates"] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "No se pudo guardar la plantilla.");
    },
  });

  const list = templates ?? [];

  function start(base: EnvelopeTemplate | null) {
    setEditing(draftFrom(base));
    // La columna nueva queda a la derecha: se lleva a la vista si la tabla se desplaza.
    requestAnimationFrame(() => document.getElementById("tpl-comparador")?.scrollTo({ left: 1e5, behavior: reduce ? "auto" : "smooth" }));
  }

  function onSave() {
    if (!editing) return;
    const name = editing.name.trim();
    if (!name) {
      toast.error("Ponle un nombre a la plantilla.");
      return;
    }
    if (list.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) {
      toast.error(`Ya hay una plantilla llamada «${name}». Usa otro nombre.`);
      return;
    }
    if (editing.draft.methods.length === 0) {
      toast.error("Autoriza al menos un tipo de firma.");
      return;
    }
    save.mutate(editing);
  }

  return (
    <AppShell title="Plantillas">
      <div className="mx-auto w-full min-w-0 max-w-7xl pb-28">
        <ExpedientesSubnav />
        <motion.header
          initial={reduce ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="mb-8 mt-6 flex flex-wrap items-end justify-between gap-4"
        >
          <div className="max-w-2xl">
            <h1 className="text-[clamp(2.1rem,4vw,3rem)] font-medium leading-[1.05] tracking-[-0.03em]">Plantillas de envío</h1>
            <p className="mt-3 text-[17px] leading-relaxed text-muted-foreground">
              Todas tus plantillas lado a lado. La nueva se arma en la última columna, partiendo de una que ya tienes o desde cero. Al enviar un documento, la eliges y partes de ahí.
            </p>
          </div>
          {list.length > 0 && !editing ? (
            <button
              type="button"
              onClick={() => start(list[0] ?? null)}
              className="group/cta inline-flex h-11 items-center gap-2.5 rounded-full bg-foreground pl-5 pr-1.5 text-sm font-medium text-background outline-none transition-[background-color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-[#2a2a2a] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]"
            >
              Nueva columna
              <span className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground transition-transform duration-300 group-hover/cta:rotate-90">
                <Plus className="size-4" strokeWidth={2.25} aria-hidden />
              </span>
            </button>
          ) : null}
          {list.length > 0 && editing?.base ? (
            <Button variant="outline" className="rounded-full" onClick={() => start(null)}>
              Empezar desde cero
            </Button>
          ) : null}
        </motion.header>

        {isLoading ? (
          <Skeleton className="h-[460px] rounded-[1.75rem]" aria-busy="true" />
        ) : isError ? (
          <div role="alert" className="rounded-2xl bg-foreground/[0.04] p-5 text-sm">
            No se pudieron cargar las plantillas.{" "}
            <Button variant="link" onClick={() => refetch()}>
              Reintentar
            </Button>
          </div>
        ) : list.length === 0 && !editing ? (
          <EmptyState
            icon={<FileStack />}
            title="Todavía no hay plantillas"
            description="Una plantilla guarda el orden, los tipos de firma, la verificación de identidad y el plazo. Crea la primera y aparecerá aquí como columna, lista para usar o duplicar."
            action={
              <Button className="rounded-full" onClick={() => start(null)}>
                <Plus /> Crear la primera
              </Button>
            }
          />
        ) : (
          <div id="tpl-comparador-wrap">
            <TemplateComparator templates={list} editing={editing} onEdit={setEditing} onDuplicate={start} />
            <p className="mt-4 text-sm text-muted-foreground">El nombre de una plantilla no se cambia después de guardarla. Para ajustarla, duplícala y guárdala con otro nombre.</p>
          </div>
        )}
      </div>
      <DraftBar editing={editing} saving={save.isPending} onSave={onSave} onDiscard={() => setEditing(null)} />
    </AppShell>
  );
}
