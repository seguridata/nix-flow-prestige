import { z } from "zod";

const signerSchema = z.object({
  name: z.string().trim().min(2, "Falta el nombre"),
  email: z.string().trim().email("Revisa el correo"),
  role: z.enum(["FIRMANTE", "REVISOR"]),
});

export const envioSchema = z.object({
  title: z.string().trim().min(3, "Dale un título al documento"),
  sequential: z.boolean(),
  signers: z.array(signerSchema).min(1, "Agrega al menos a una persona"),
});

export type EnvioValues = z.infer<typeof envioSchema>;
