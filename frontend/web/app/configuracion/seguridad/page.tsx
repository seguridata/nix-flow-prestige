"use client";

import { useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { browserSupportsWebAuthn, WebAuthnError } from "@simplewebauthn/browser";
import { Check, Fingerprint, KeyRound, Smartphone, Terminal, Trash2 } from "lucide-react";
import { ConfigShell } from "@/components/layout/config-shell";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  addSshKey,
  beginTotp,
  confirmTotp,
  fetchMySecurity,
  listPasskeys,
  registerPasskey,
  removeSshKey,
  removeTotp,
  revokePasskey,
  type Passkey,
} from "@/services/security-service";

/**
 * Mi seguridad: las passkeys para las firmas que piden passkey, la app autenticadora (TOTP) para las que piden código
 * de app, y las llaves SSH con las que se puede firmar con el método SSH. Cambiar cualquiera pide una sesión reciente.
 */
export default function MiSeguridadPage() {
  const qc = useQueryClient();
  const security = useQuery({ queryKey: ["my-security"], queryFn: fetchMySecurity });
  const refresh = () => qc.invalidateQueries({ queryKey: ["my-security"] });

  return (
    <ConfigShell
      title="Mi seguridad"
      description="Tus passkeys, tu app autenticadora y tus llaves SSH para firmar. Los cambios piden que hayas iniciado sesión hace poco."
    >
      <div className="mb-6">
        <PasskeyCard />
      </div>
      {security.isLoading ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          <Skeleton className="h-64 rounded-[22px]" />
          <Skeleton className="h-64 rounded-[22px]" />
        </div>
      ) : security.isError ? (
        <p role="alert" className="text-sm text-destructive">
          No se pudo cargar tu configuración: {(security.error as Error).message}
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          <TotpCard enrolled={security.data!.totp.enrolled} onChange={refresh} />
          <SshCard keys={security.data!.sshKeys} onChange={refresh} />
        </div>
      )}
    </ConfigShell>
  );
}

function CodeInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Input
      id={id}
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="000000"
      className="h-12 w-40 text-center font-mono text-lg tracking-[0.4em] tabular-nums"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
    />
  );
}

function TotpCard({ enrolled, onChange }: { enrolled: boolean; onChange: () => void }) {
  const [setup, setSetup] = useState<{ qrDataUrl: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const begin = useMutation({
    mutationFn: beginTotp,
    onSuccess: (r) => {
      setSetup({ qrDataUrl: r.qrDataUrl, secret: r.secret });
      setCode("");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const confirm = useMutation({
    mutationFn: () => confirmTotp(code),
    onSuccess: () => {
      setSetup(null);
      setCode("");
      toast.success("App autenticadora activada.");
      onChange();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => removeTotp(code),
    onSuccess: () => {
      setCode("");
      toast.success("App autenticadora desactivada.");
      onChange();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <section aria-labelledby="totp-title" className="space-y-4 rounded-[22px] p-5 shadow-[inset_0_0_0_1px_#e3e6e0] sm:p-7">
      <div className="flex items-start gap-3">
        <Smartphone className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div>
          <h2 id="totp-title" className="text-xl font-medium tracking-[-0.015em]">
            App autenticadora
          </h2>
          <p className="text-sm text-muted-foreground">
            Google Authenticator, Microsoft Authenticator, 1Password u otra compatible. Se usa cuando una firma pide «código de app».
          </p>
        </div>
      </div>

      {enrolled ? (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Check className="size-4 text-[var(--brand-green-deep)]" strokeWidth={2.5} aria-hidden /> Activa
          </p>
          <Field label="Para desactivarla escribe un código vigente" htmlFor="totp-remove">
            <div className="flex flex-wrap gap-2">
              <CodeInput id="totp-remove" value={code} onChange={setCode} />
              <Button variant="outline" size="lg" className="h-12" disabled={code.length !== 6 || remove.isPending} onClick={() => remove.mutate()}>
                {remove.isPending ? "Desactivando…" : "Desactivar"}
              </Button>
            </div>
          </Field>
        </div>
      ) : setup ? (
        <div className="space-y-4">
          <ol className="list-decimal space-y-3 pl-5 text-sm">
            <li>
              Escanea este código con tu app:
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={setup.qrDataUrl} alt="Código QR para la app autenticadora" width={200} height={200} className="mt-2 rounded-[14px] border border-[#e3e6e0]" />
              <span className="mt-2 block text-muted-foreground">
                ¿No puedes escanear? Captura esta clave:{" "}
                <code className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">{setup.secret}</code>
              </span>
            </li>
            <li>Escribe el código de 6 dígitos que muestra la app:</li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <CodeInput id="totp-confirm" value={code} onChange={setCode} />
            <Button size="lg" className="h-12" disabled={code.length !== 6 || confirm.isPending} onClick={() => confirm.mutate()}>
              {confirm.isPending ? "Confirmando…" : "Activar"}
            </Button>
          </div>
        </div>
      ) : (
        <Button size="lg" disabled={begin.isPending} onClick={() => begin.mutate()}>
          <KeyRound /> {begin.isPending ? "Preparando…" : "Activar app autenticadora"}
        </Button>
      )}
    </section>
  );
}

function SshCard({ keys, onChange }: { keys: { id: string; label: string; algorithm: string; fingerprint: string }[]; onChange: () => void }) {
  const [label, setLabel] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const add = useMutation({
    mutationFn: () => addSshKey({ label: label.trim(), publicKey: publicKey.trim() }),
    onSuccess: () => {
      setLabel("");
      setPublicKey("");
      toast.success("Llave SSH registrada.");
      onChange();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: removeSshKey,
    onSuccess: () => {
      toast.success("Llave quitada.");
      onChange();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <section aria-labelledby="ssh-title" className="space-y-4 rounded-[22px] p-5 shadow-[inset_0_0_0_1px_#e3e6e0] sm:p-7">
      <div className="flex items-start gap-3">
        <Terminal className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div>
          <h2 id="ssh-title" className="text-xl font-medium tracking-[-0.015em]">
            Llaves SSH
          </h2>
          <p className="text-sm text-muted-foreground">
            Para firmar con el método «Llave SSH». Solo se guarda la llave pública (ed25519, RSA de 2048 bits o más, ECDSA).
          </p>
        </div>
      </div>

      {keys.length ? (
        <ul className="divide-y divide-[#e3e6e0] rounded-[14px] shadow-[inset_0_0_0_1px_#e3e6e0]">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{k.label}</p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {k.algorithm} · {k.fingerprint}
                </p>
              </div>
              <Button variant="ghost" size="sm" aria-label={`Quitar ${k.label}`} disabled={remove.isPending} onClick={() => remove.mutate(k.id)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Aún no registras ninguna llave.</p>
      )}

      <div className="space-y-3">
        <Field label="Nombre" htmlFor="ssh-label" optional>
          <Input id="ssh-label" placeholder="Laptop de trabajo" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <Field label="Llave pública" htmlFor="ssh-key" hint="Contenido de ~/.ssh/id_ed25519.pub (una línea que empieza con ssh-ed25519, ssh-rsa o ecdsa-sha2-…).">
          <Textarea id="ssh-key" className="font-mono text-xs" value={publicKey} onChange={(e) => setPublicKey(e.target.value)} />
        </Field>
        <Button size="lg" disabled={!publicKey.trim() || add.isPending} onClick={() => add.mutate()}>
          {add.isPending ? "Registrando…" : "Registrar llave"}
        </Button>
      </div>
    </section>
  );
}

const noSubscribe = () => () => {};
const dateFmt = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric" });

/** Mensaje claro para los errores del diálogo del sistema; el resto (BFF, red) ya viene en español. */
function passkeyErrorMessage(e: unknown): string {
  if (e instanceof WebAuthnError) {
    if (e.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "Ese dispositivo ya tiene una passkey tuya registrada.";
    if (e.code === "ERROR_CEREMONY_ABORTED") return "Se canceló el registro.";
    if (e.code === "ERROR_INVALID_DOMAIN" || e.code === "ERROR_INVALID_RP_ID")
      return "Este sitio no coincide con el dominio configurado para passkeys (WEBAUTHN_RP_ID / PUBLIC_WEB_URL).";
  }
  if (e instanceof Error && e.name === "NotAllowedError") return "Se canceló el registro o se agotó el tiempo.";
  return e instanceof Error ? e.message : "No se pudo registrar la passkey.";
}

function PasskeyCard() {
  const qc = useQueryClient();
  const passkeys = useQuery({ queryKey: ["my-passkeys"], queryFn: listPasskeys });
  const [label, setLabel] = useState("");
  const [toRevoke, setToRevoke] = useState<Passkey | null>(null);
  // Solo se sabe en el navegador; en el servidor se asume que sí para no parpadear el aviso.
  const supported = useSyncExternalStore(noSubscribe, browserSupportsWebAuthn, () => true);
  const refresh = () => qc.invalidateQueries({ queryKey: ["my-passkeys"] });

  const add = useMutation({
    mutationFn: () => registerPasskey(label),
    onSuccess: () => {
      setLabel("");
      toast.success("Passkey registrada.");
      refresh();
    },
    onError: (e) => toast.error(passkeyErrorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokePasskey(id),
    onSuccess: () => {
      setToRevoke(null);
      toast.success("Passkey quitada.");
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const name = (p: Passkey) => p.label || "Passkey sin nombre";

  return (
    <section aria-labelledby="passkey-title" className="space-y-4 rounded-[22px] p-5 shadow-[inset_0_0_0_1px_#e3e6e0] sm:p-7">
      <div className="flex items-start gap-3">
        <Fingerprint className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div>
          <h2 id="passkey-title" className="text-xl font-medium tracking-[-0.015em]">
            Passkeys
          </h2>
          <p className="text-sm text-muted-foreground">
            Windows Hello, Touch ID, tu teléfono o una llave de seguridad. Se usa cuando una firma pide «passkey»: la passkey firma el
            documento exacto que apruebas. Registra más de una para no quedarte sin acceso si pierdes un dispositivo.
          </p>
        </div>
      </div>

      {passkeys.isLoading ? (
        <Skeleton className="h-16 rounded-md" />
      ) : passkeys.isError ? (
        <p role="alert" className="text-sm text-destructive">
          No se pudieron cargar tus passkeys: {(passkeys.error as Error).message}
        </p>
      ) : passkeys.data!.length ? (
        <ul className="divide-y divide-[#e3e6e0] rounded-[14px] shadow-[inset_0_0_0_1px_#e3e6e0]">
          {passkeys.data!.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{name(p)}</p>
                <p className="truncate text-xs text-muted-foreground">
                  Registrada el {dateFmt.format(new Date(p.createdAt))} ·{" "}
                  {p.lastUsedAt ? `último uso el ${dateFmt.format(new Date(p.lastUsedAt))}` : "sin usar todavía"}
                </p>
              </div>
              <Button variant="ghost" size="sm" aria-label={`Quitar ${name(p)}`} disabled={revoke.isPending} onClick={() => setToRevoke(p)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Aún no registras ninguna passkey.</p>
      )}

      {supported ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Nombre" htmlFor="passkey-label" optional className="sm:flex-1">
            <Input id="passkey-label" placeholder="Laptop de trabajo" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Button size="lg" disabled={add.isPending} onClick={() => add.mutate()}>
            <Fingerprint /> {add.isPending ? "Esperando al dispositivo…" : "Registrar passkey"}
          </Button>
        </div>
      ) : (
        <p role="alert" className="text-sm text-destructive">
          Este navegador no admite passkeys. Usa una versión reciente de Chrome, Edge, Safari o Firefox.
        </p>
      )}

      <ConfirmDialog
        open={!!toRevoke}
        onOpenChange={(open) => !open && setToRevoke(null)}
        title={`¿Quitar «${toRevoke ? name(toRevoke) : ""}»?`}
        description="Ya no podrás usarla para firmar. Las firmas que ya hiciste con ella siguen siendo verificables. Para usar ese dispositivo de nuevo tendrás que registrarlo otra vez."
        confirmLabel="Quitar passkey"
        destructive
        pending={revoke.isPending}
        onConfirm={() => toRevoke && revoke.mutate(toRevoke.id)}
      />
    </section>
  );
}
