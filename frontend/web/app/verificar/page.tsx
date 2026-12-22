"use client";

import { motion } from "motion/react";

import { CodeForm, PublicVerifyShell } from "@/components/evidence/public-verify";
import { EASE_OUT } from "@/libs/motion";

/**
 * Entrada del verificador: se escribe el código que trae el expediente (o su QR) y se abre `/verificar/[code]`.
 * Es pública, como la página del código: quien recibe un documento firmado no necesita cuenta para comprobarlo.
 */
export default function VerificarPage() {
  return (
    <PublicVerifyShell>
      <motion.section className="max-w-[760px] pt-[10vh]" initial={{ opacity: 0, y: 26 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, ease: EASE_OUT }}>
        <h1 className="text-balance text-[clamp(38px,4vw,68px)] font-medium leading-[1.04] tracking-[-0.045em]">Comprueba un documento firmado</h1>
        <p className="mb-9 mt-5 max-w-[52ch] text-pretty text-lg leading-relaxed text-muted-foreground">
          Escribe el código que aparece en el documento o en su constancia. Verás quién firmó, cuándo y si el archivo sigue íntegro.
        </p>
        <div className="max-w-[560px]">
          <CodeForm id="codigo" large />
        </div>
      </motion.section>
    </PublicVerifyShell>
  );
}
