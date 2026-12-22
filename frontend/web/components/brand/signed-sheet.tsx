"use client";

import { Check } from "lucide-react";
import { motion, MotionConfig } from "motion/react";

import { EASE_OUT } from "@/libs/motion";

const SIGNATURE =
  "M22 78C44 20 66 12 62 46c-3 26-22 40-26 30-5-14 46-44 62-34 12 8-16 32-6 34 12 2 22-34 32-32 8 2-8 30 2 30 14 0 20-34 34-30 10 4-14 28-2 30 16 2 26-60 40-58 12 2-22 62-6 62 22 0 34-44 58-40 14 3 6 24 48 14";

function Line({ name, role }: { name: string; role: string }) {
  return (
    <span className="block border-t border-foreground pt-[2%] text-center">
      {name}
      <br />
      {role}
    </span>
  );
}

/** Una hoja de muestra que llega, se firma sola y recibe su palomita. Es decoración: nada de esto es un documento real. */
export function SignedSheet() {
  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        aria-hidden
        initial={{ opacity: 0, y: 160, rotate: 5 }}
        animate={{ opacity: 1, y: 0, rotate: -4 }}
        transition={{ duration: 1.2, ease: EASE_OUT }}
        className="@container relative aspect-[612/792] w-[min(620px,74%)] select-none bg-white shadow-[0_70px_120px_-40px_rgb(25_45_0/0.6)]"
      >
        <div className="absolute inset-x-[11%] top-[9%] space-y-[0.7em] text-justify font-serif text-[2.35cqw] leading-[1.5] hyphens-auto" lang="es">
          <p>
            <b>Décima tercera. Medios electrónicos.</b> Las partes acuerdan que este contrato se firme por medios electrónicos y reconocen su plena
            validez.
          </p>
          <p>
            <b>Décima cuarta. Jurisdicción.</b> Para la interpretación y cumplimiento del contrato, las partes se someten a los tribunales competentes
            de la Ciudad de México.
          </p>
          <p>Leído que fue el presente contrato, las partes lo firman de conformidad.</p>
        </div>
        <div className="absolute inset-x-[11%] top-[46%] grid grid-cols-2 gap-x-[9%] font-serif text-[2.35cqw] leading-[1.5]">
          <Line name="Laura Méndez" role="Jurídico" />
          <Line name="Jorge Salinas" role="Por el Cliente" />
        </div>
        <div className="absolute left-[11%] top-[76%] w-[46%] font-serif text-[2.35cqw] leading-[1.5]">
          <Line name="Sofía Ortega" role="Por el Prestador" />
          <svg viewBox="0 0 320 110" fill="none" className="absolute bottom-[calc(100%-1.6cqw)] left-[4%] w-[92%]">
            <motion.path
              d={SIGNATURE}
              stroke="#191919"
              strokeWidth={2.8}
              strokeLinecap="round"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={{ pathLength: { duration: 1.7, delay: 1, ease: [0.45, 0, 0.3, 1] }, opacity: { duration: 0.01, delay: 1 } }}
            />
          </svg>
        </div>
        <motion.span
          initial={{ opacity: 0, scale: 2.2, rotate: -40 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 17, delay: 2.5 }}
          className="absolute -right-[6%] bottom-[11%] grid size-[18cqw] place-items-center rounded-full bg-foreground text-primary"
        >
          <Check className="size-[7cqw]" strokeWidth={2.4} />
        </motion.span>
      </motion.div>
    </MotionConfig>
  );
}
