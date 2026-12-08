import { BadgeCheck, CheckCircle2, Fingerprint, KeyRound, PenTool, ShieldCheck, Terminal, Users, Video } from "lucide-react";
import type { SignatureMethod } from "@/libs/types";

/** Ícono de cada método de firma (wizard de envío y plantillas). */
export const METHOD_ICONS: Record<SignatureMethod, typeof ShieldCheck> = {
  DIGITAL: ShieldCheck,
  AUTOGRAFA: PenTool,
  BIOMETRICA: Fingerprint,
  ACCEPT: CheckCircle2,
  PASSKEY: KeyRound,
  MULTILATERAL: Users,
  SSH: Terminal,
  CERTIFICADO_UNICO: BadgeCheck,
  VIDEOFIRMA: Video,
};
