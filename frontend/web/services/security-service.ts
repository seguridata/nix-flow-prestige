import { startRegistration, type PublicKeyCredentialCreationOptionsJSON, type RegistrationResponseJSON } from "@simplewebauthn/browser";
import { apiClient } from "./api-client";

export interface SshKey {
  id: string;
  label: string;
  algorithm: string;
  fingerprint: string;
  publicKey: string;
  createdAt: string;
}

export interface MySecurity {
  totp: { enrolled: boolean; confirmedAt: string | null };
  sshKeys: SshKey[];
}

export const fetchMySecurity = () => apiClient.get<MySecurity>("/me/security");
export const beginTotp = () => apiClient.post<{ otpauthUri: string; qrDataUrl: string; secret: string }>("/me/totp/begin", {});
export const confirmTotp = (code: string) => apiClient.post<{ enrolled: true }>("/me/totp/confirm", { code });
export const removeTotp = (code: string) => apiClient.post<{ enrolled: false }>("/me/totp/remove", { code });
export const addSshKey = (body: { label: string; publicKey: string }) => apiClient.post<SshKey>("/me/ssh-keys", body);
export const removeSshKey = (id: string) => apiClient.delete<{ ok: true }>(`/me/ssh-keys/${encodeURIComponent(id)}`);

export interface Passkey {
  id: string;
  label: string | null;
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export const listPasskeys = () => apiClient.get<Passkey[]>("/me/passkeys");
export const beginPasskeyRegistration = () => apiClient.post<PublicKeyCredentialCreationOptionsJSON>("/me/passkeys/begin", {});
export const finishPasskeyRegistration = (body: { response: RegistrationResponseJSON; label?: string }) =>
  apiClient.post<Passkey>("/me/passkeys/finish", body);
export const revokePasskey = (id: string) => apiClient.delete<{ ok: true }>(`/me/passkeys/${encodeURIComponent(id)}`);

/**
 * Alta completa: pide el challenge al BFF, abre el diálogo del sistema (Windows Hello, Touch ID, llave USB, el
 * teléfono por QR…) y manda la respuesta para que el BFF la verifique y la guarde.
 */
export async function registerPasskey(label?: string): Promise<Passkey> {
  const optionsJSON = await beginPasskeyRegistration();
  const response = await startRegistration({ optionsJSON });
  return finishPasskeyRegistration({ response, label: label?.trim() || undefined });
}
