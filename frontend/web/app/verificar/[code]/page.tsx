"use client";

import { use, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleX, FileSearch, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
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

const STATUS: Record<string, string> = {
  PENDIENTE: "Pendiente de firma",
  EN_FIRMA: "En firma",
  COMPLETADA: "Firmado por todos",
  RECHAZADA: "Rechazado",
  EXPIRADA: "Vencido",
  CANCELADA: "Cancelado",
};

const METHOD: Record<string, string> = {
  DIGITAL: "Firma digital",
  AUTOGRAFA: "Autógrafa",
  BIOMETRICA: "Biométrica",
  ACCEPT: "Acepto",
  PASSKEY: "Passkey",
  MULTILATERAL: "Firma avanzada",
  SSH: "Llave SSH",
  CERTIFICADO_UNICO: "Certificado de un solo uso",
  VIDEOFIRMA: "Videofirma",
};

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("es-MX", { dateStyle: "long", timeStyle: "short" }) : "—";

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
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col px-4 pb-12 pt-6">
      <header className="mb-8 flex items-center gap-2.5 border-b border-border pb-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/seguridata-logo.png" alt="" className="size-8 rounded-md object-contain" width={32} height={32} />
        <span className="flex flex-col leading-none">
          <span className="text-[17px] font-semibold tracking-tight">Prestige</span>
          <span className="mt-0.5 text-xs text-muted-foreground">Verificación de documento</span>
        </span>
      </header>

      {query.isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Verificando…
        </p>
      ) : query.isError ? (
        <section role="alert" className="space-y-2">
          <ShieldAlert className="size-10 stroke-[1.5]" aria-hidden />
          <h1 className="text-xl font-semibold">No se pudo verificar</h1>
          <p className="text-sm text-muted-foreground">{(query.error as Error).message}</p>
        </section>
      ) : v ? (
        <div className="space-y-8">
          <section>
            <p className="text-sm text-muted-foreground">
              Documento{v.folio ? <span className="font-mono text-xs tracking-[0.08em]"> · Folio {v.folio}</span> : null}
            </p>
            <h1 className="mt-1 break-words text-2xl font-semibold leading-tight tracking-tight">{v.documentTitle}</h1>
            <p className="mt-2 text-sm">
              <span className="font-medium">{STATUS[v.status] ?? v.status}</span>
              <span className="text-muted-foreground">
                {" "}
                · enviado {fmt(v.createdAt)}
                {v.requestedByName ? ` por ${v.requestedByName}` : ""}
              </span>
            </p>
          </section>

          {v.evidence ? (
            <section
              className={cn(
                "flex items-start gap-3 rounded-lg border p-4",
                v.evidence.valid ? "border-[var(--brand-green-deep)]/40" : "border-destructive/50",
              )}
            >
              {v.evidence.valid ? (
                <CircleCheck className="mt-0.5 size-5 shrink-0 text-[var(--brand-green-deep)]" aria-hidden />
              ) : (
                <CircleX className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
              )}
              <div className="min-w-0 text-sm">
                <p className="font-medium">
                  {v.evidence.valid ? "La evidencia de firma es íntegra" : "La evidencia de firma no cuadra"}
                </p>
                <p className="text-muted-foreground">
                  Sellada {fmt(v.evidence.sealedAt)}
                  {v.evidence.timestampProvider && v.evidence.timestampProvider !== "sin-tsa"
                    ? ` · sello de tiempo ${fmt(v.evidence.timestampIssuedAt)}`
                    : ""}
                </p>
                {!v.evidence.valid ? (
                  <ul className="mt-2 list-disc pl-5 text-destructive">
                    {v.evidence.mismatches.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </section>
          ) : null}

          <section aria-labelledby="firmantes">
            <h2 id="firmantes" className="mb-3 text-lg font-semibold">
              Firmantes
            </h2>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {v.signers.map((s, i) => (
                <li key={i} className="flex items-start justify-between gap-3 p-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{s.name ?? "Firmante"}</p>
                    <p className="text-muted-foreground">{s.role === "REVISOR" ? "Revisor" : "Firmante"}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p>{s.status === "FIRMADO" ? METHOD[s.method ?? ""] ?? "Firmado" : s.status === "RECHAZADO" ? "Rechazó" : "Pendiente"}</p>
                    <p className="text-muted-foreground">{s.signedAt ? fmt(s.signedAt) : ""}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="comparar" className="space-y-3">
            <h2 id="comparar" className="text-lg font-semibold">
              ¿Es el mismo archivo?
            </h2>
            <p className="text-sm text-muted-foreground">
              Elige el PDF que tienes. Calculamos su huella SHA-256 en tu navegador (no se sube) y la comparamos con la registrada.
            </p>
            <label className="inline-flex">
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
              <Button asChild variant="outline" size="lg">
                <span>
                  <FileSearch /> {hashing ? "Calculando…" : "Elegir PDF"}
                </span>
              </Button>
            </label>
            {fileCheck ? (
              <p role="status" className={cn("text-sm font-medium", matches ? "text-[var(--brand-green-deep)]" : "text-destructive")}>
                {matches
                  ? `«${fileCheck.name}» es idéntico al documento registrado.`
                  : `«${fileCheck.name}» no coincide: es otro archivo o fue modificado (o es una copia firmada después; descárgala de nuevo del expediente).`}
              </p>
            ) : null}
            <dl className="space-y-1 break-all font-mono text-xs text-muted-foreground">
              <div>
                <dt className="inline font-sans">Copia vigente: </dt>
                <dd className="inline">{v.hashes.current}</dd>
              </div>
              <div>
                <dt className="inline font-sans">Original: </dt>
                <dd className="inline">{v.hashes.original}</dd>
              </div>
            </dl>
          </section>
        </div>
      ) : null}
    </main>
  );
}
