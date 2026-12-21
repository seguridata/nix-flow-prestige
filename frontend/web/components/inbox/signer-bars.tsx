"use client";

import { motion } from "motion/react";

import { EASE_OUT } from "@/libs/motion";
import type { InboxItem } from "@/services/inbox-service";

type Signer = NonNullable<InboxItem["signers"]>[number];

/** Un segmento por firmante; los que ya firmaron se llenan de verde de izquierda a derecha. Decorativo: el texto vecino dice la cuenta. */
export function SignerBars({ signers, delay = 0 }: { signers: Signer[]; delay?: number }) {
  if (signers.length === 0) return null;
  return (
    <span className="flex w-full gap-1" aria-hidden>
      {signers.map((s, i) => (
        <span key={`${s.signerId}-${i}`} className="h-[3px] flex-1 overflow-hidden rounded-full bg-[#dfe2dc]">
          {s.status === "FIRMADO" ? (
            <motion.span
              className="block h-full origin-left rounded-full bg-primary"
              initial={{ scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 1.1, ease: EASE_OUT, delay: 0.35 + delay + i * 0.12 }}
            />
          ) : null}
        </span>
      ))}
    </span>
  );
}
