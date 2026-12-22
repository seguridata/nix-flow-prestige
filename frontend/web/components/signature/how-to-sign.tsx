"use client";

import type { ComponentType } from "react";
import { Check, IdCard, ListChecks, Mail, ScanFace, ShieldCheck, Smartphone } from "lucide-react";
import { motion } from "motion/react";

import { SIGNING_METHOD_TEXT } from "@/components/signature/signing-parts";
import { METHOD_ICONS } from "@/libs/method-icons";
import { EASE_OUT } from "@/libs/motion";
import type { SigningPlan } from "@/libs/signing-plan";
import type { SignatureMethod } from "@/libs/types";
import type { PublicLinkContext } from "@/services/public-sign-service";

/** Qué va a hacer la persona con cada tipo de firma y qué debe tener a la mano, dicho para quien nunca lo ha usado. */
const HOW: Record<SignatureMethod, string> = {
  ACCEPT: "Marcas que estás de acuerdo y confirmas con un toque.",
  AUTOGRAFA: "Dibujas tu firma en la pantalla con el dedo o el mouse.",
  PASSKEY: "Confirmas con tu huella, tu rostro o el PIN de tu dispositivo.",
  DIGITAL: "Confirmas y tu firma se agrega al PDF. No necesitas un certificado propio.",
  BIOMETRICA: "Ten a la mano tu INE. Le tomas fotos por ambos lados y te tomas una selfie.",
  CERTIFICADO_UNICO: "Primero confirmamos que eres tú y luego tu firma se agrega al PDF.",
  VIDEOFIRMA: "Lees una frase en voz alta frente a la cámara. Necesitas permitir cámara y micrófono.",
  SSH: "Firmas con tu llave SSH desde la terminal y pegas aquí el resultado.",
  MULTILATERAL: "Ten a la mano tu e.firma: el certificado (.cer), la llave (.key) y su contraseña.",
};

const BUBBLE = "grid size-12 shrink-0 place-items-center rounded-full bg-background shadow-[0_0_0_1px_rgb(25_25_25/0.06),0_14px_26px_-18px_rgb(25_25_25/0.5)]";

interface Item {
  key: string;
  icon?: ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>;
  title: string;
  text: string;
}

/** Verificaciones que pide la solicitud antes de firmar. */
function checks(ctx: PublicLinkContext): Item[] {
  const out: Item[] = [];
  if (ctx.requireIdScan) out.push({ key: "scan", icon: IdCard, title: "Foto de tu INE", text: "Le tomas foto por ambos lados." });
  if (ctx.requireIneValidation) out.push({ key: "ine", icon: IdCard, title: "Validación de tu INE", text: "Le tomas fotos por ambos lados y te tomas una selfie." });
  if (ctx.requireLiveness) out.push({ key: "live", icon: ScanFace, title: "Prueba de vida", text: "Miras a la cámara unos segundos." });
  if (ctx.requirePasskey) out.push({ key: "passkey", icon: ShieldCheck, title: "Passkey", text: HOW.PASSKEY });
  if (ctx.otpChannel === "EMAIL") out.push({ key: "otp", icon: Mail, title: "Código por correo", text: "Te enviamos un código al correo donde recibiste este enlace y lo escribes aquí." });
  if (ctx.otpChannel === "TOTP") out.push({ key: "otp", icon: Smartphone, title: "Código de tu app", text: "Escribes el código de tu app autenticadora." });
  return out;
}

/** «Cómo vas a firmar»: cada verificación y cada firma que falta, en orden, antes de que la persona empiece. */
export function HowToSign({ plan, ctx }: { plan: SigningPlan; ctx: PublicLinkContext }) {
  const steps = plan.steps.filter((s) => s.state === "current" || s.state === "upcoming");
  if (!steps.length) return null;
  const items: (Item | Item[])[] = [
    ...checks(ctx),
    ...steps.map((s) => s.methods.map((m): Item => ({ key: m, icon: METHOD_ICONS[m], title: SIGNING_METHOD_TEXT[m].label, text: HOW[m] }))),
  ];
  return (
    <section aria-labelledby="como-firmar">
      <h2 id="como-firmar" className="sr-only">
        Cómo vas a firmar
      </h2>
      <ol className="space-y-[22px]">
        {items.map((item, i) => {
          const options = Array.isArray(item) ? item : [item];
          const choose = options.length > 1;
          const Icon = choose ? ListChecks : options[0]?.icon;
          return (
            <motion.li key={options.map((o) => o.key).join("-")} className="flex gap-[18px]" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.2 + i * 0.08, ease: EASE_OUT }}>
              <span aria-hidden className={BUBBLE}>
                {Icon ? <Icon className="size-5" strokeWidth={1.6} /> : null}
              </span>
              <div className="min-w-0 flex-1 space-y-3">
                {choose ? <p className="text-lg font-semibold leading-snug tracking-[-0.01em]">Elige una de estas formas:</p> : null}
                {options.map(({ key, title, text }) => (
                  <div key={key}>
                    <p className={choose ? "text-[15px] font-semibold leading-snug" : "text-lg font-semibold leading-snug tracking-[-0.01em]"}>{title}</p>
                    <p className="mt-0.5 text-[15px] leading-snug text-muted-foreground">{text}</p>
                  </div>
                ))}
              </div>
            </motion.li>
          );
        })}
      </ol>
      <div className="mt-[22px] flex gap-[18px]">
        <span aria-hidden className={BUBBLE}>
          <Check className="size-5" strokeWidth={1.8} />
        </span>
        <div className="min-w-0">
          <p className="text-lg font-semibold leading-snug tracking-[-0.01em]">Listo</p>
          <p className="mt-0.5 text-[15px] leading-snug text-muted-foreground">Tu firma queda con fecha y hora, y este enlace se cierra.</p>
        </div>
      </div>
    </section>
  );
}
