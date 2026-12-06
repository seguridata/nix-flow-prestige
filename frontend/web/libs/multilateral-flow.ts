import type { MultilateralMaterial } from "@/libs/multilateral-material";
import { prepareMultilateralSigner } from "@/libs/multilateral-sign";

/** Respuesta de `multilateral/begin`: el hash a firmar, o aviso de que la firma ya está registrada. */
export type BeginResult = { hash: string } | { registered: true };

export const HASH_STALE_CODE = "MULTILATERAL_HASH_STALE";

/** El BFF dice que el hash caducó o que el servicio rechazó la firma: se repite desde pedir el hash. */
export function isHashStale(error: unknown): boolean {
  const e = error as { code?: string; body?: { error?: string } } | null;
  return e?.code === HASH_STALE_CODE || e?.body?.error === HASH_STALE_CODE;
}

/**
 * Firma multilateral completa en el navegador, en este orden:
 *  1. abre y valida la llave y el certificado (un error local se rechaza antes de pedir nada al servidor);
 *  2. `begin`: manda solo el certificado PÚBLICO y recibe el hash (o `registered`);
 *  3. firma el hash en local y manda `sign(pkcs7)`.
 * Si el hash caducó se repite desde `begin` UNA vez. La llave y la contraseña no se pasan a `begin` ni a `sign`.
 *
 * Quien llama debe vaciar su propio estado con el material ANTES de esperar la red (no es este el que lo guarda).
 */
export async function runMultilateralSign<T>(input: {
  material: MultilateralMaterial;
  begin: (certificateB64: string) => Promise<BeginResult>;
  sign: (pkcs7B64: string | undefined) => Promise<T>;
}): Promise<T> {
  const { certificatePem, privateKeyPem, password } = input.material;
  const signer = await prepareMultilateralSigner({ certificatePem, privateKeyPem, password });

  const attempt = async (): Promise<T> => {
    const begun = await input.begin(signer.certificatePemBase64);
    if ("registered" in begun) return input.sign(undefined);
    return input.sign(signer.signHash(begun.hash));
  };

  try {
    return await attempt();
  } catch (error) {
    if (isHashStale(error)) return attempt();
    throw error;
  }
}
