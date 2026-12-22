"use client";

import { use, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FileSearch, X } from "lucide-react";
import { motion } from "motion/react";

import { Certificate } from "@/components/evidence/certificate";
import { HashChip } from "@/components/evidence/hash-chip";
import { CodeForm, PublicVerifyShell } from "@/components/evidence/public-verify";
import { documentName } from "@/libs/document-desk";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

interface Verification {
  code: string;
  folio?: string | null;
  documentTitle: string;
  status: string;
  createdAt: string;
  requestedByName: string | null;
  signers: { name: string | null; role: string; status: string; method: string | null; signedAt: string | null }[];
  hashes: { original: string; current: string };
  evidence: {
    manifestId: string;
    sealedAt: string;
    timestampProvider: string | null;
    timestampIssuedAt: string | null;
    valid: boolean;
    mismatches: string[];
  } | null;
}

/** Qué se puede afirmar cuando todavía no hay expediente sellado. */
const STATUS: Record<string, string> = {
  PENDIENTE: "Este documento está en proceso de firma. Todavía nadie firma.",
  EN_FIRMA: "Este documento está en proceso de firma. Faltan personas por firmar.",
  COMPLETADA: "Todos firmaron. El expediente todavía no se sella.",
  RECHAZADA: "Este documento fue rechazado. No tiene validez como documento firmado.",
  EXPIRADA: "La solicitud venció antes de que todos firmaran.",
  CANCELADA: "El remitente canceló la solicitud antes de que todos firmaran.",
};

const long = new Intl.DateTimeFormat("es-MX", { dateStyle: "long", timeStyle: "short" });
const hour = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" });

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Verificador público del QR del PDF. Muestra el estado de la solicitud y sus firmantes y deja comparar, EN EL
 * NAVEGADOR, el SHA-256 del PDF que uno tiene con el que registró Prestige (el archivo no se sube).
 */
export default function VerificarPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const [fileCheck, setFileCheck] = useState<{ name: string; hash: string } | null>(null);
  const [hashing, setHashing] = useState(false);
  const query = useQuery({
    queryKey: ["public-verify", code],
    retry: false,
    queryFn: async () => {
      const res = await fetch(`/api/public-verify/${encodeURIComponent(code)}`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 404 ? "No encontramos un documento con este código." : body.message ?? `Error ${res.status}`);
      return body as Verification;
    },
  });
  const v = query.data;
  const matches = fileCheck && v ? [v.hashes.current, v.hashes.original].includes(fileCheck.hash) : null;

  return (
    <PublicVerifyShell>
      {query.isLoading ? (
        <p role="status" className="pt-[10vh] text-2xl tracking-[-0.02em] text-muted-foreground">
          Verificando el documento…
        </p>
      ) : query.isError ? (
        <section role="alert" className="max-w-[760px] pt-[10vh]">
          <h1 className="text-balance text-[clamp(34px,3.4vw,56px)] font-medium leading-[1.06] tracking-[-0.045em]">No se pudo verificar</h1>
          <p className="mb-9 mt-4 text-lg leading-relaxed text-muted-foreground">{(query.error as Error).message} Revisa que esté completo e inténtalo de nuevo.</p>
          <div className="max-w-[560px]">
            <CodeForm id="otro-codigo" large />
          </div>
        </section>
      ) : v ? (
        <div className="grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_420px]">
          <Certificate
            eyebrow={v.evidence ? "Constancia de firma" : "Estado de firma"}
            title={documentName(v.documentTitle)}
            sealed={Boolean(v.evidence?.valid)}
            lead={
              !v.evidence
                ? (STATUS[v.status] ?? v.status)
                : v.evidence.valid
                  ? `El documento y ${v.signers.length === 1 ? "su firma" : `sus ${v.signers.length} firmas`} no han cambiado desde que se selló el expediente. Se comprobó hoy a las ${hour.format(new Date(query.dataUpdatedAt)).replace(/\.$/, "")}.`
                  : "La evidencia de firma no cuadra. No confíes en este documento sin aclararlo con quien te lo envió."
            }
            signers={v.signers.map((s) => ({ ...s, name: s.name ?? (s.role === "REVISOR" ? "Revisor" : "Firmante") }))}
            footer={
              <>
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1">
                  <span className="text-[15px] text-muted-foreground">Código</span>
                  <span className="break-all font-mono text-lg font-medium tracking-[0.04em]">{v.code}</span>
                </span>
                <HashChip value={v.hashes.current} label="la huella SHA-256 del documento vigente" />
              </>
            }
          >
            {v.evidence && !v.evidence.valid && v.evidence.mismatches.length > 0 ? (
              <ul className="mt-6 list-disc space-y-1 rounded-[18px] bg-destructive/[0.07] py-5 pl-10 pr-5 text-[15px]">
                {v.evidence.mismatches.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            ) : null}
          </Certificate>

          <motion.aside className="min-w-0 space-y-9" initial={{ opacity: 0, y: 26 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.15, ease: EASE_OUT }}>
            <section aria-labelledby="comparar">
              <h2 id="comparar" className="text-[22px] font-semibold tracking-[-0.02em]">
                ¿Es el mismo archivo?
              </h2>
              <p className="mb-4 mt-1.5 text-[15px] text-muted-foreground">Compara el PDF que tienes con el que se firmó.</p>
              <label
                className={cn(
                  "flex min-h-[190px] w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-[22px] border-[1.5px] border-dashed p-6 text-center transition-colors duration-300 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-green-ink has-[:focus-visible]:ring-offset-2",
                  matches === null ? "border-[#858d87] hover:border-foreground" : matches ? "border-solid border-primary bg-[#eaf5d0]" : "border-solid border-destructive bg-destructive/[0.06]",
                )}
              >
                <input
                  type="file"
                  accept="application/pdf"
                  className="sr-only"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    setHashing(true);
                    try {
                      setFileCheck({ name: file.name, hash: await sha256Hex(file) });
                    } finally {
                      setHashing(false);
                    }
                  }}
                />
                {matches === null ? <FileSearch className="size-7" strokeWidth={1.4} aria-hidden /> : matches ? <Check className="size-7" strokeWidth={2.2} aria-hidden /> : <X className="size-7 text-destructive" strokeWidth={2.2} aria-hidden />}
                <span className="text-lg font-semibold">{hashing ? "Comparando…" : matches === null ? "Elige el PDF que tienes" : matches ? "Es el mismo archivo" : "No es el mismo archivo"}</span>
                <span role="status" className="max-w-full break-words text-sm leading-snug text-muted-foreground">
                  {matches === null
                    ? "Se compara en tu navegador. No se sube a ningún lado."
                    : matches
                      ? `«${fileCheck!.name}» es idéntico al documento registrado.`
                      : `«${fileCheck!.name}» es otro archivo, fue modificado o es una copia anterior. Pide la copia vigente a quien te lo envió.`}
                </span>
              </label>
            </section>

            <dl className="divide-y divide-[#dde1d8] text-[15px]">
              {[
                v.folio ? ["Folio", v.folio] : null,
                ["Se envió", long.format(new Date(v.createdAt))],
                v.requestedByName ? ["Lo envió", v.requestedByName] : null,
                v.evidence ? ["Se selló", long.format(new Date(v.evidence.sealedAt))] : null,
                v.evidence?.timestampProvider && v.evidence.timestampProvider !== "sin-tsa" && v.evidence.timestampIssuedAt ? ["Sello de tiempo", long.format(new Date(v.evidence.timestampIssuedAt))] : null,
              ]
                .filter((r): r is string[] => r !== null)
                .map(([k, val]) => (
                  <div key={k} className="flex flex-wrap justify-between gap-x-5 gap-y-0.5 py-3">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="break-words">{val}</dd>
                  </div>
                ))}
              <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 py-2.5">
                <dt className="text-muted-foreground">Huella del original</dt>
                <dd>
                  <HashChip value={v.hashes.original} label="la huella SHA-256 del original" />
                </dd>
              </div>
            </dl>

            <section aria-labelledby="otro">
              <h2 id="otro" className="mb-3.5 text-[22px] font-semibold tracking-[-0.02em]">
                Verificar otro documento
              </h2>
              <CodeForm id="otro-codigo" />
            </section>
          </motion.aside>
        </div>
      ) : null}
    </PublicVerifyShell>
  );
}
