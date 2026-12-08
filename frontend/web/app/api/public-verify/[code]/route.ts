import { type NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const BFF_URL = process.env.BFF_URL ?? "http://localhost:3000";
const CODE = /^[A-Za-z0-9_-]{16}$/;

/**
 * Proxy SIN sesión hacia `GET /public/verify/:code` del BFF: el verificador del QR impreso en el PDF. Solo GET y
 * solo un código con el formato exacto; no reenvía cookies ni cabeceras del navegador.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const { code } = await ctx.params;
  if (!CODE.test(code)) return NextResponse.json({ message: "Código de verificación no encontrado" }, { status: 404 });
  try {
    const upstream = await fetch(`${BFF_URL}/public/verify/${code}`, { cache: "no-store", headers: { accept: "application/json" } });
    const body = await upstream.text();
    return new NextResponse(body, { status: upstream.status, headers: { "content-type": "application/json" } });
  } catch {
    return NextResponse.json({ message: "Servicio no disponible, intenta de nuevo." }, { status: 502 });
  }
}
