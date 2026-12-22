"use client";

import { Check } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/** Con más datos que estos, los segmentos serían rayitas: se muestra una sola barra. */
const MAX_SEGMENTS = 14;

export interface FolderProgress {
  /** Datos obligatorios del formato y cuántos ya están. */
  total: number;
  done: number;
  /** Lo que dice la bolsa: «Faltan 3 datos», «Todo listo»… */
  text: string;
  /** Quiénes firman, ya dibujados; recibe cuántos caben. */
  signers?: (max: number) => React.ReactNode;
  /** El formato ya se envió: las hojas se guardan. */
  sent: boolean;
  /** Quién sigue, para la confirmación. */
  sentNote?: string;
}

/**
 * La carpeta de despacho donde vive la hoja del formato: pestaña con el nombre, las hojas dentro y, en la bolsa de
 * enfrente, cuánto falta y quién firma. Al enviar, las hojas bajan y quedan guardadas.
 */
export function DispatchFolder({ name, width, pad, progress, children }: { name: string; width: number; pad: number; progress: FolderProgress; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  const { total, done, text, signers, sent, sentNote } = progress;
  return (
    <div data-sent={sent || undefined} className="relative drop-shadow-[0_28px_28px_rgb(25_25_25/0.24)]" style={{ width }}>
      <div className="relative flex h-11 w-[58%] items-center rounded-t-[20px] bg-[#262a27] text-[15px] font-medium text-white" style={{ paddingInline: pad }}>
        <span className="truncate">{name}</span>
        <span aria-hidden className="absolute -right-[27px] bottom-0 size-7 bg-[radial-gradient(circle_at_100%_0,transparent_27.5px,#262a27_28px)]" />
      </div>

      {/* El recorte de abajo es la boca de la bolsa: por arriba y a los lados las hojas sí pueden salir. */}
      <div className="relative rounded-tr-[26px] bg-gradient-to-b from-[#262a27] to-[#1b1e1c] [clip-path:inset(-80px_-60px_0_-60px)]" style={{ padding: `${pad * 0.85}px ${pad}px 0` }}>
        <AnimatePresence>
          {sent ? (
            <motion.div
              key="enviado"
              className="absolute inset-x-6 top-[16%] grid justify-items-center gap-3.5 text-center text-lg font-medium leading-snug tracking-[-0.015em] text-white"
              initial={reduce ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, ease: EASE_OUT, delay: 0.35 }}
            >
              <span aria-hidden className="grid size-16 place-items-center rounded-full bg-primary text-foreground">
                <Check className="size-8" strokeWidth={2.25} />
              </span>
              {sentNote}
            </motion.div>
          ) : null}
        </AnimatePresence>
        <motion.div className="relative" initial={false} animate={{ y: sent ? "72%" : "0%" }} transition={reduce ? { duration: 0 } : { duration: 0.95, ease: [0.5, 0, 0.1, 1] }}>
          {children}
        </motion.div>
      </div>

      {/* El formulario ya anuncia el avance; aquí es la misma información a la vista. */}
      <div aria-hidden className="relative z-10 -mt-3 rounded-b-[26px] bg-[#1b1e1c]">
        <div
          className="rounded-[22px_22px_26px_26px] bg-gradient-to-b from-[#323733] to-[#262a27] pb-5 pt-[18px] text-white shadow-[0_-10px_20px_-12px_rgb(0_0_0/0.55),inset_0_1px_0_rgb(255_255_255/0.13)]"
          style={{ paddingInline: pad }}
        >
          <div className="flex min-h-9 items-center justify-between gap-4">
            <span className="min-w-0 truncate text-lg font-medium tracking-[-0.015em]">{text}</span>
            {signers?.(width < 360 ? 3 : 5)}
          </div>
          {total > MAX_SEGMENTS ? (
            <Segment className="mt-3" fill={done / total} />
          ) : total > 0 ? (
            <div className="mt-3 flex gap-[5px]">
              {Array.from({ length: total }, (_, i) => (
                <Segment key={i} className="flex-1" fill={i < done ? 1 : 0} />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Segment({ fill, className }: { fill: number; className?: string }) {
  return (
    <span className={cn("block h-[5px] overflow-hidden rounded-full bg-white/20", className)}>
      <span className="block h-full origin-left rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-700 motion-safe:ease-[cubic-bezier(0.16,1,0.3,1)]" style={{ transform: `scaleX(${fill})` }} />
    </span>
  );
}
