import type { ComponentType } from "react";
import { IdCard, Mail, ScanFace, ShieldCheck, Smartphone } from "lucide-react";

import { SIGNING_METHOD_TEXT } from "@/components/signature/signing-parts";
import { METHOD_ICONS } from "@/libs/method-icons";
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
    <section aria-labelledby="como-firmar" className="rounded-lg border border-border p-4">
      <h2 id="como-firmar" className="text-base font-semibold">
        Cómo vas a firmar
      </h2>
      <ol className="mt-4 space-y-4">
        {items.map((item, i) => {
          const options = Array.isArray(item) ? item : [item];
          return (
            <li key={options.map((o) => o.key).join("-")} className="flex gap-3">
              {items.length > 1 ? (
                <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-medium text-background">
                  {i + 1}
                </span>
              ) : null}
              <div className="min-w-0 flex-1 space-y-3">
                {options.length > 1 ? <p className="text-sm font-medium">Elige una de estas formas:</p> : null}
                {options.map(({ key, icon: Icon, title, text }) => (
                  <div key={key}>
                    <p className="flex items-center gap-2 text-base font-medium leading-6">
                      {Icon ? <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden /> : null}
                      {title}
                    </p>
                    <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{text}</p>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
