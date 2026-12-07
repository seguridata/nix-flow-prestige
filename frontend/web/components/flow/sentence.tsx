"use client";

import * as React from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type Modifier,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronDown, GripVertical } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/libs/utils";

/**
 * Una regla escrita como oración: «Cuando alguien envíe la solicitud, [Quien solicita ▾] [firma ▾]».
 * Cada valor con línea fina debajo es editable (abre un popover con el control). Las oraciones se leen
 * de corrido, así que cualquier persona entiende el proceso sin saber qué es un flujo o una condición.
 *
 * Con `sortableId` (dentro de `SortableSentenceList`) el número se vuelve el asa para arrastrar la oración y
 * cambiar el orden; con teclado: foco en el número, Espacio, flechas y Espacio para soltar.
 */
export function SentenceRow(props: SentenceRowProps) {
  return props.sortableId ? <SortableRow {...props} sortableId={props.sortableId} /> : <RowShell {...props} />;
}

interface SentenceRowProps {
  n: number;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** Id estable de la fila dentro de `SortableSentenceList`. */
  sortableId?: UniqueIdentifier;
  /** Cómo se nombra la fila para el asa y los anuncios del lector de pantalla («el paso», «al participante»…). */
  dragLabel?: string;
}

function SortableRow(props: SentenceRowProps & { sortableId: UniqueIdentifier }) {
  const { disabled } = React.useContext(SortableListContext);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: props.sortableId,
    disabled,
  });
  return (
    <RowShell
      {...props}
      rowRef={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        // dnd-kit da la transición del desplazamiento; se suma la de la sombra para que levantar la tarjeta no sea brusco.
        transition: transition ? `${transition}, box-shadow 300ms cubic-bezier(0.16,1,0.3,1), background-color 300ms` : undefined,
      }}
      dragging={isDragging}
      handle={
        disabled ? undefined : (
          <button
            ref={setActivatorNodeRef}
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`Mover ${props.dragLabel ?? "el paso"} ${props.n}. Espacio para tomarlo, flechas para moverlo y Espacio para soltarlo.`}
            className={cn(
              "group/handle relative mt-0.5 flex size-7 shrink-0 touch-none cursor-grab items-center justify-center rounded-full bg-foreground font-mono text-xs text-background outline-none transition-[box-shadow,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
              "focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_rgb(132_189_0/0.7)] active:cursor-grabbing",
              isDragging && "cursor-grabbing bg-primary text-primary-foreground",
            )}
          >
            <span aria-hidden className="transition-opacity duration-200 group-hover/row:opacity-0 group-focus-visible/handle:opacity-0">
              {props.n}
            </span>
            <GripVertical
              aria-hidden
              className="absolute size-3.5 opacity-0 transition-opacity duration-200 group-hover/row:opacity-100 group-focus-visible/handle:opacity-100"
            />
          </button>
        )
      }
    />
  );
}

function RowShell({
  n,
  actions,
  children,
  className,
  rowRef,
  style,
  dragging,
  handle,
}: SentenceRowProps & {
  rowRef?: (node: HTMLLIElement | null) => void;
  style?: React.CSSProperties;
  dragging?: boolean;
  handle?: React.ReactNode;
}) {
  return (
    <li
      ref={rowRef}
      style={style}
      className={cn(
        "group/row relative flex flex-wrap items-start gap-x-4 gap-y-2 rounded-2xl border border-border bg-muted/60 p-3.5 sm:flex-nowrap sm:p-4",
        "transition-[box-shadow,background-color,border-color] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
        dragging && "z-10 border-foreground/15 bg-background shadow-[0_24px_48px_-20px_rgb(0_0_0/0.30),0_2px_6px_-2px_rgb(0_0_0/0.08)]",
        className,
      )}
    >
      {handle ?? (
        <span
          aria-hidden
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground font-mono text-xs text-background"
        >
          {n}
        </span>
      )}
      <div className="min-w-0 flex-1 basis-[calc(100%-3rem)] text-sm leading-[2.3] text-foreground sm:basis-auto sm:text-[15px]">{children}</div>
      {actions ? <div className="flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto">{actions}</div> : null}
    </li>
  );
}

const SortableListContext = React.createContext<{ disabled: boolean }>({ disabled: true });

/** Solo se arrastra en vertical: las oraciones nunca cambian de columna. */
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * Lista de oraciones que se reordena arrastrando el número de cada una (o con teclado). Quien la usa recalcula
 * lo que dependa de la posición («Primero», «Después», «Por último») a partir del nuevo orden.
 */
export function SortableSentenceList({
  ids,
  onReorder,
  itemLabel = "Paso",
  className,
  children,
}: {
  /** Ids estables en el orden actual; los mismos que recibe cada `SentenceRow` en `sortableId`. */
  ids: UniqueIdentifier[];
  onReorder: (from: number, to: number) => void;
  /** Cómo se anuncia cada elemento: «Paso», «Participante»… */
  itemLabel?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const pos = (id: UniqueIdentifier | undefined) => (id === undefined ? 0 : ids.indexOf(id) + 1);
  const announcements: Announcements = {
    onDragStart: ({ active }) => `${itemLabel} ${pos(active.id)} tomado.`,
    onDragOver: ({ active, over }) => (over ? `${itemLabel} ${pos(active.id)} sobre la posición ${pos(over.id)}.` : undefined),
    onDragEnd: ({ active, over }) =>
      over ? `${itemLabel} ${pos(active.id)} soltado en la posición ${pos(over.id)}.` : `${itemLabel} ${pos(active.id)} soltado sin cambios.`,
    onDragCancel: ({ active }) => `Movimiento cancelado. ${itemLabel} ${pos(active.id)} sigue en su lugar.`,
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(active.id);
    const to = ids.indexOf(over.id);
    if (from >= 0 && to >= 0) onReorder(from, to);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[verticalOnly]}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: "Para mover, pulsa Espacio, usa las flechas arriba y abajo, y pulsa Espacio otra vez para soltar o Escape para cancelar.",
        },
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <SortableListContext.Provider value={{ disabled: ids.length < 2 }}>
          <ol className={cn("flex flex-col gap-3", className)}>{children}</ol>
        </SortableListContext.Provider>
      </SortableContext>
    </DndContext>
  );
}

// Opción A «línea editorial»: sin caja; una línea fina dice «esto se cambia». Al pasar el cursor una segunda línea
// carbón se dibuja de izquierda a derecha y, abierto, queda en verde de marca. El foco con teclado lleva anillo verde.
const chipClass = cn(
  "group relative mx-1 inline-flex min-h-7 items-center gap-1.5 px-px pt-1 pb-1.5 align-baseline text-sm font-medium tracking-[-0.005em] text-foreground outline-none",
  "after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-[#c4c4c4]",
  "before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:z-[1] before:h-[1.5px] before:origin-left before:scale-x-0 before:bg-foreground before:transition-[transform,background-color] before:duration-[450ms] before:ease-[cubic-bezier(0.16,1,0.3,1)]",
  "hover:before:scale-x-100 data-[state=open]:before:h-0.5 data-[state=open]:before:scale-x-100 data-[state=open]:before:bg-primary",
  "focus-visible:rounded-[3px] focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_rgb(132_189_0/0.7)]",
  "motion-reduce:before:transition-none",
);

/** Recuadro editable. Sin `children` o con `readOnly` es solo texto con el mismo aspecto, sin caret. */
export function SentenceChip({
  label,
  title,
  ariaLabel,
  hideTitle,
  readOnly,
  children,
}: {
  label: React.ReactNode;
  /** Encabezado del popover; también el nombre accesible del recuadro. */
  title: string;
  /** Nombre accesible cuando `label` no es texto plano (por ejemplo lleva un icono). */
  ariaLabel?: string;
  /** Oculta el encabezado del popover cuando el campo de adentro ya dice lo mismo (sigue disponible para lectores de pantalla). */
  hideTitle?: boolean;
  readOnly?: boolean;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  if (readOnly || !children) {
    return (
      <span className="mx-1 inline-flex min-h-7 items-center px-px align-baseline text-sm font-medium text-foreground">
        {label}
      </span>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={chipClass} aria-label={ariaLabel ?? `${title}: ${typeof label === "string" ? label : "cambiar"}`}>
        {label}
        <ChevronDown aria-hidden className="size-3 shrink-0 text-muted-foreground transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 space-y-3"
        onKeyDown={(e) => {
          // El contenido va en un portal fuera del <form>: Enter en un campo de una línea confirma y cierra.
          const t = e.target as HTMLElement;
          if (e.key === "Enter" && t.tagName === "INPUT" && (t as HTMLInputElement).type !== "checkbox") {
            e.preventDefault();
            setOpen(false);
          }
        }}
      >
        <p className={cn("text-sm font-semibold", hideTitle && "sr-only")}>{title}</p>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export interface RouteStop {
  title: string;
  sub?: string;
}

/** Panel carbón con el recorrido: se ve de un vistazo por dónde viaja la solicitud y hay un único botón con relleno. */
export function RoutePanel({
  title = "Así viajará la solicitud",
  stops,
  children,
  footer,
  className,
}: {
  title?: string;
  stops: RouteStop[];
  children?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <aside
      aria-label={title}
      className={cn("flex min-w-0 flex-col gap-6 rounded-2xl bg-secondary p-6 text-secondary-foreground", className)}
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <ol>
        {stops.map((s, i) => (
          <li key={`${i}-${s.title}`} className="flex items-stretch gap-3.5">
            <div className="flex w-4 flex-col items-center">
              <span aria-hidden className="mt-1 size-3.5 shrink-0 rounded-full bg-primary" />
              {i < stops.length - 1 ? <span aria-hidden className="min-h-6 w-0.5 flex-1 bg-white/25" /> : null}
            </div>
            <div className="pb-4">
              <p className="text-[15px] font-semibold">{s.title}</p>
              {s.sub ? <p className="text-[13px] text-white/70">{s.sub}</p> : null}
            </div>
          </li>
        ))}
      </ol>
      {children ? <div className="space-y-2 border-t border-white/20 pt-5">{children}</div> : null}
      {footer ? <div className="mt-auto space-y-3">{footer}</div> : null}
    </aside>
  );
}
