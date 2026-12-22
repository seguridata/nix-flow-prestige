"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { BadgeCheck, CheckCircle2, Fingerprint, KeyRound, PenTool, ShieldCheck, Terminal, Users, Video } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AutographPad } from "@/components/signature/autograph-pad";
import { MultilateralFields } from "@/components/signature/multilateral-fields";
import { EMPTY_MATERIAL, type MultilateralMaterial, isMaterialReady } from "@/libs/multilateral-material";
import { cn } from "@/libs/utils";
import { HIDDEN_VISUAL_METHODS_NOTICE, resolveAllowedMethods } from "@/libs/allowed-methods";
import type { SignatureMethod } from "@/libs/types";

const METHOD_INFO: Record<
  SignatureMethod,
  { label: string; description: string; icon: typeof Fingerprint }
> = {
  BIOMETRICA: {
    label: "Firma biométrica",
    description: "Validas tu INE con una selfie y, si aplica, una prueba de vida. Se hace en la pantalla de firma.",
    icon: Fingerprint,
  },
  AUTOGRAFA: {
    label: "Autógrafa",
    description: "Dibuja tu firma. El trazo se incrusta en el PDF y en el manifiesto.",
    icon: PenTool,
  },
  DIGITAL: {
    label: "Digital",
    description: "Certificado PAdES emitido por la CA interna, hasta conectar el HSM.",
    icon: ShieldCheck,
  },
  PASSKEY: {
    label: "Passkey",
    description: "Verificas tu identidad con la passkey de tu dispositivo.",
    icon: KeyRound,
  },
  ACCEPT: {
    label: "Acepto",
    description: "Confirmas sobre el hash congelado. Sin trazo ni certificado.",
    icon: CheckCircle2,
  },
  MULTILATERAL: {
    label: "Firma avanzada",
    description: "Firmas con tu e.firma: certificado (.cer) y llave (.key). Todos los firmantes de la solicitud firman así.",
    icon: Users,
  },
  CERTIFICADO_UNICO: {
    label: "Certificado de un solo uso",
    description: "Tras validarte, se emite un certificado solo para esta firma y la llave se descarta.",
    icon: BadgeCheck,
  },
  SSH: {
    label: "Llave SSH",
    description: "Firmas el documento con tu llave SSH registrada (ssh-keygen).",
    icon: Terminal,
  },
  VIDEOFIRMA: {
    label: "Videofirma",
    description: "Lees en cámara una frase aleatoria; se graba, se transcribe y se sella.",
    icon: Video,
  },
};

/** Métodos que necesitan pasos de pantalla completa (terminal, cámara, validación previa). */
const FULLSCREEN_METHODS: readonly SignatureMethod[] = ["SSH", "VIDEOFIRMA", "CERTIFICADO_UNICO", "BIOMETRICA"];

interface SignMethodDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  allowedMethods: SignatureMethod[];
  /** Métodos usables hoy según el estado del PDF; si viene, oculta el resto. */
  allowedMethodsNow?: SignatureMethod[];
  consentText?: { version: string; text: string };
  biometricReady?: boolean;
  /** El sobre exige passkey para cualquier método. */
  requirePasskey?: boolean;
  /** Ejecuta la ceremonia passkey interna y devuelve el assertionId verificado. */
  onVerifyPasskey?: () => Promise<string>;
  onConfirm: (payload: {
    method: SignatureMethod;
    autograph?: Blob;
    consentAccepted: boolean;
    passkeyAssertionId?: string;
    /** MULTILATERAL: certificado, llave y contraseña. Se entrega una vez y el diálogo lo borra de inmediato. */
    multilateral?: MultilateralMaterial;
  }) => void;
  isSubmitting?: boolean;
  /** La solicitud pide código o INE: esos pasos viven en la pantalla de firma. */
  needsCeremony?: boolean;
  /** Pantalla de firma completa de este documento. */
  ceremonyHref?: string;
}

export function SignMethodDialog({
  open,
  onOpenChange,
  allowedMethods: allowedMethodsProp,
  allowedMethodsNow,
  consentText,
  biometricReady = false,
  requirePasskey = false,
  onVerifyPasskey,
  onConfirm,
  isSubmitting,
  needsCeremony = false,
  ceremonyHref,
}: SignMethodDialogProps) {
  const { methods: allowedMethods, hiddenSome } = useMemo(
    () => resolveAllowedMethods(allowedMethodsProp, allowedMethodsNow),
    [allowedMethodsProp, allowedMethodsNow],
  );
  const [selected, setSelected] = useState<SignatureMethod | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [stroke, setStroke] = useState<Blob | null>(null);
  const [assertionId, setAssertionId] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [material, setMaterial] = useState<MultilateralMaterial>(EMPTY_MATERIAL);

  // Reinicia la ceremonia al abrir (o si cambian los métodos permitidos) derivando
  // durante el render en lugar de setState dentro de un efecto.
  const [prevKey, setPrevKey] = useState<{ open: boolean; methods: SignatureMethod[] | null }>({
    open: false,
    methods: null,
  });
  if (prevKey.open !== open || prevKey.methods !== allowedMethods) {
    setPrevKey({ open, methods: allowedMethods });
    if (open) {
      setStroke(null);
      setAccepted(false);
      setAssertionId(null);
      setPasskeyError(null);
      setMaterial(EMPTY_MATERIAL);
      setSelected(allowedMethods.includes("AUTOGRAFA") ? "AUTOGRAFA" : (allowedMethods[0] ?? null));
    }
  }

  const fullscreen = needsCeremony || (selected !== null && FULLSCREEN_METHODS.includes(selected));
  const blocked = (selected === "BIOMETRICA" && !biometricReady) || fullscreen;
  const needsStroke = selected === "AUTOGRAFA";
  const needsPasskey = requirePasskey || selected === "PASSKEY";
  const passkeyBlocked = needsPasskey && !assertionId;
  const needsMaterial = selected === "MULTILATERAL";
  const materialBlocked = needsMaterial && !isMaterialReady(material);

  async function verifyPasskey() {
    if (!onVerifyPasskey) return;
    setVerifying(true);
    setPasskeyError(null);
    try {
      setAssertionId(await onVerifyPasskey());
    } catch (e) {
      setPasskeyError(e instanceof Error ? e.message : "No se pudo verificar la passkey.");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ceremonia de firma</DialogTitle>
          <DialogDescription>
            Elige cómo firmar, acepta el consentimiento y confirma. Tu firma queda registrada con fecha y hora.
          </DialogDescription>
        </DialogHeader>

        {hiddenSome ? (
          <p className="rounded-[14px] border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            {HIDDEN_VISUAL_METHODS_NOTICE}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {allowedMethods.map((method) => {
            const info = METHOD_INFO[method];
            const Icon = info.icon;
            const isSelected = selected === method;
            return (
              <button
                key={method}
                type="button"
                onClick={() => {
                  // El material no sobrevive a un cambio de método.
                  if (method !== "MULTILATERAL") setMaterial(EMPTY_MATERIAL);
                  setSelected(method);
                }}
                className={cn(
                  "flex flex-col items-center gap-2 rounded-[14px] border p-5 text-center transition-transform duration-150 active:scale-[0.97]",
                  isSelected ? "border-primary bg-accent" : "border-border hover:bg-muted",
                )}
              >
                <span className="flex items-center justify-center">
                  <Icon className="size-8 text-primary" strokeWidth={1.5} />
                </span>
                <span className="text-sm font-semibold text-foreground">{info.label}</span>
                <span className="text-xs leading-snug text-muted-foreground">{info.description}</span>
              </button>
            );
          })}
        </div>

        {needsStroke ? <AutographPad onChange={setStroke} /> : null}

        {needsMaterial ? <MultilateralFields value={material} onChange={setMaterial} disabled={isSubmitting} /> : null}

        {consentText ? (
          <label className="flex items-start gap-3 rounded-[14px] border border-border bg-muted/40 p-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-6 shrink-0 accent-[var(--brand-carbon)]"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            <span>
              <span className="font-medium">Acepto el consentimiento v{consentText.version}.</span>
              <span className="mt-1 block whitespace-pre-line text-xs text-muted-foreground">
                {consentText.text}
              </span>
            </span>
          </label>
        ) : null}

        {needsPasskey ? (
          <div className="rounded-[14px] border border-border bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              {requirePasskey ? "Esta firma exige verificación con passkey" : "Verifica con tu passkey"}
            </p>
            {onVerifyPasskey ? (
              <Button
                type="button"
                className="mt-2 h-12 w-full"
                variant={assertionId ? "outline" : "default"}
                disabled={verifying || Boolean(assertionId)}
                onClick={verifyPasskey}
              >
                {assertionId ? "Passkey verificada" : verifying ? "Verificando…" : "Verificar con passkey"}
              </Button>
            ) : (
              <p className="mt-1 text-xs text-warning">
                La verificación con passkey no está disponible en este entorno. Contacta a quien envió el
                documento.
              </p>
            )}
            {passkeyError ? <p className="mt-1 text-xs text-destructive">{passkeyError}</p> : null}
          </div>
        ) : null}

        {fullscreen ? (
          <div className="rounded-[14px] border border-border bg-muted/40 p-3 text-sm">
            <p>
              {needsCeremony
                ? "Esta firma pide verificar tu identidad (passkey, código o INE) antes de firmar; se verifica una sola vez para tus documentos pendientes."
                : `${selected ? METHOD_INFO[selected].label : "Este tipo de firma"} se firma en la pantalla de firma completa.`}
            </p>
            {ceremonyHref ? (
              <Button asChild className="mt-2 h-12 w-full">
                <Link href={ceremonyHref as Route}>Continuar en la pantalla de firma</Link>
              </Button>
            ) : null}
          </div>
        ) : null}

        {blocked && !fullscreen ? (
          <p className="text-xs text-warning">
            El entorno biométrico está listo. Falta BIOMETRIC_PROVIDER_URL del proveedor.
          </p>
        ) : null}

        <Button
          size="lg"
          disabled={!selected || !accepted || isSubmitting || blocked || passkeyBlocked || (needsStroke && !stroke) || materialBlocked}
          onClick={() => {
            if (!selected) return;
            // La llave y la contraseña se entregan una sola vez y se borran del estado del diálogo.
            const multilateral = needsMaterial ? { ...material } : undefined;
            if (needsMaterial) setMaterial(EMPTY_MATERIAL);
            onConfirm({
              method: selected,
              autograph: stroke ?? undefined,
              consentAccepted: accepted,
              passkeyAssertionId: assertionId ?? undefined,
              multilateral,
            });
          }}
        >
          {isSubmitting ? "Firmando…" : "Confirmar y firmar"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
