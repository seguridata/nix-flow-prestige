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
