import { ApiError, apiClient } from "./api-client";
import type { DocumentRecord } from "@/libs/types";

export function fetchDocument(id: string) {
  return apiClient.get<DocumentRecord>(`/documents/${id}`);
}

/**
 * El contenido del PDF se sirve por su URL same-origin
 * `/api/bff/documents/:id/content` (el proxy adjunta el token). Los visores
 * (`<object>`, react-pdf) la consumen directo: sin blob en memoria que
 * revocar, sin el lector XHR de pdf.js.
 */
export const documentContentUrl = (id: string) => `/api/bff/documents/${id}/content`;

/**
 * Hasta aquí cabe un PDF en una sola petición: el proxy web (Vercel) corta en 4.5 MB y el multipart agrega su sobre.
 * Más grande, se sube por partes (`/documents/uploads`), cada una por debajo de ese límite.
 */
export const DIRECT_UPLOAD_MAX_BYTES = 4_000_000;

interface UploadStart {
  uploadId: string;
  partBytes: number;
  totalParts: number;
  maxBytes: number;
}

/** Alta de documento por multipart. El PDF nunca se serializa como base64. */
export async function createDocument(params: {
  caseId: string;
  file: File;
  filename?: string;
  onProgress?: (fraction: number) => void;
}): Promise<DocumentRecord> {
  const { caseId, file, onProgress } = params;
  const name = params.filename ?? file.name;
  try {
    if (file.size <= DIRECT_UPLOAD_MAX_BYTES) {
      const form = new FormData();
      form.append("file", file, name);
      form.append("caseId", caseId);
      if (params.filename) form.append("filename", params.filename);
      const doc = await apiClient.post<DocumentRecord>("/documents", form);
      onProgress?.(1);
      return doc;
    }
    return await createDocumentInParts({ caseId, file, name, onProgress });
  } catch (error) {
    // Con varios archivos en el diálogo, que se sepa cuál no pasó.
    if (error instanceof ApiError && error.status === 413) {
      throw new ApiError(`«${name}»: ${error.message}`, error.status, error.body);
    }
    throw error;
  }
}

async function createDocumentInParts(p: {
  caseId: string;
  file: File;
  name: string;
  onProgress?: (fraction: number) => void;
}): Promise<DocumentRecord> {
  const start = await apiClient.post<UploadStart>("/documents/uploads", { caseId: p.caseId, filename: p.name, size: p.file.size });
  const base = `/documents/uploads/${encodeURIComponent(start.uploadId)}`;
  try {
    for (let i = 0; i < start.totalParts; i++) {
      await apiClient.put(`${base}/parts/${i}`, p.file.slice(i * start.partBytes, (i + 1) * start.partBytes));
      p.onProgress?.((i + 1) / (start.totalParts + 1));
    }
    const doc = await apiClient.post<DocumentRecord>(`${base}/complete`);
    p.onProgress?.(1);
    return doc;
  } catch (error) {
    // Libera las partes ya subidas; si esto también falla, caducan solas en el BFF.
    void apiClient.delete(base).catch(() => undefined);
    throw error;
  }
}

/** Documentos de un expediente (sin paginar: un expediente tiene pocos). */
export function fetchCaseDocuments(caseId: string) {
  return apiClient.get<DocumentRecord[]>(`/documents?caseId=${encodeURIComponent(caseId)}`);
}
