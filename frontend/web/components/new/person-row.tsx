"use client";

import { useSortable } from "@dnd-kit/sortable";
import { ChevronDown, GripVertical, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import type { UseFormReturn } from "react-hook-form";

import { control, ControlSelect, PersonDot, rowClass } from "@/components/new/ficha";
import { SignerAutocomplete } from "@/components/new/signer-autocomplete";
import type { EnvioValues } from "@/components/new/envio-form";
import { Field } from "@/components/ui/field";
import { EASE_OUT } from "@/libs/motion";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/libs/utils";
import type { Colleague } from "@/libs/types";

/** Una persona en la ficha: quién es, qué hace y su lugar en el orden (se arrastra desde la etiqueta). */
export function PersonRow({
  id,
  index,
  count,
  when,
  form,
  colleagues,
  open,
  onOpenChange,
  onRemove,
}: {
  id: string;
  index: number;
  count: number;
  /** «Primero», «Después», «Al final» o «Al mismo tiempo». */
  when: string;
  form: UseFormReturn<EnvioValues>;
  colleagues: Colleague[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: count < 2 });
  const name = form.watch(`signers.${index}.name`)?.trim() ?? "";
  const email = form.watch(`signers.${index}.email`)?.trim() ?? "";
  const errors = form.formState.errors.signers?.[index];
  const message = [errors?.name?.message, errors?.email?.message].filter(Boolean).join(" · ");

  function pick(c: Colleague) {
    form.setValue(`signers.${index}.name`, c.name ?? "", { shouldValidate: true, shouldDirty: true });
    form.setValue(`signers.${index}.email`, c.email ?? "", { shouldValidate: true, shouldDirty: true });
    if (c.name && c.email) onOpenChange(false);
  }
  const closeOnEnter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.defaultPrevented) return;
    e.preventDefault();
    onOpenChange(false);
  };

  const label = (
    <span className="min-w-0">
      <span className="block text-sm font-semibold">{when}</span>
      <span className="block text-[13px] text-muted-foreground">Persona {n}</span>
    </span>
  );

  return (
    // Entra abriendo su espacio. La posición la mueve dnd-kit, así que aquí solo se animan alto y opacidad.
    <motion.li
      ref={setNodeRef}
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      transition={{ duration: 0.38, ease: EASE_OUT, delay: 0.04 * index }}
      style={{ translate: transform ? `0 ${Math.round(transform.y)}px` : undefined, transition: transition?.replace("transform", "translate") }}
      className={cn(rowClass, "relative bg-background", isDragging && "z-10 rounded-[14px] shadow-elevated")}
    >
      {count > 1 ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Mover a la persona ${n}. Espacio para tomarla, flechas para moverla y Espacio para soltarla.`}
          className="flex w-fit touch-none cursor-grab items-center gap-2 rounded-[10px] text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink active:cursor-grabbing"
        >
          <GripVertical aria-hidden className="-ml-1 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          {label}
        </button>
      ) : (
        label
      )}

      <div className="min-w-0">
        <div className="grid grid-cols-[minmax(0,1fr)_44px] items-center gap-2 @md:grid-cols-[minmax(0,1fr)_124px_44px]">
          <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger
              type="button"
              aria-label={name || email ? `Cambiar a ${name || email}` : `Elegir a la persona ${n}`}
              aria-invalid={Boolean(message)}
              className={cn(control, "col-span-2 cursor-pointer gap-3 pl-2.5 pr-4 @md:col-span-1")}
            >
              <PersonDot index={index} name={name || email} />
              <span className="min-w-0 flex-1">
                {name || email ? (
                  <>
                    <span className="block truncate text-[15px] font-semibold leading-tight">{name || "Falta el nombre"}</span>
                    <span className="block truncate text-[13px] leading-snug text-muted-foreground">{email || "Falta el correo"}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">Elige a la persona</span>
                )}
              </span>
              <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[max(var(--radix-popover-trigger-width),18rem)] space-y-4 rounded-[18px] p-4" onKeyDown={closeOnEnter}>
              <Field label="Nombre" htmlFor={`signer-name-${index}`} error={errors?.name?.message}>
                <SignerAutocomplete
                  id={`signer-name-${index}`}
                  register={form.register(`signers.${index}.name`, { onChange: () => form.clearErrors(`signers.${index}.name`) })}
                  value={form.watch(`signers.${index}.name`) ?? ""}
                  colleagues={colleagues}
                  onPick={pick}
                  placeholder="María González"
                  aria-invalid={Boolean(errors?.name)}
                />
              </Field>
              <Field label="Correo" htmlFor={`signer-email-${index}`} error={errors?.email?.message}>
                <SignerAutocomplete
                  id={`signer-email-${index}`}
                  register={form.register(`signers.${index}.email`, { onChange: () => form.clearErrors(`signers.${index}.email`) })}
                  value={form.watch(`signers.${index}.email`) ?? ""}
                  colleagues={colleagues}
                  onPick={pick}
                  placeholder="maria@empresa.com"
                  aria-invalid={Boolean(errors?.email)}
                />
              </Field>
              <button type="button" onClick={() => onOpenChange(false)} className={cn(control, "justify-center font-semibold")}>
                Listo
              </button>
            </PopoverContent>
          </Popover>
          <ControlSelect aria-label={`Papel de la persona ${n}`} {...form.register(`signers.${index}.role`)}>
            <option value="FIRMANTE">Firma</option>
            <option value="REVISOR">Revisa</option>
          </ControlSelect>
          <button
            type="button"
            onClick={onRemove}
            disabled={count === 1}
            aria-label={`Quitar a la persona ${n}`}
            className="grid size-11 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-green-ink active:scale-95 disabled:pointer-events-none disabled:opacity-30"
          >
            <Trash2 className="size-[17px]" strokeWidth={1.75} aria-hidden />
          </button>
        </div>
        {message && !open ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {message}
          </p>
        ) : null}
      </div>
    </motion.li>
  );
}
