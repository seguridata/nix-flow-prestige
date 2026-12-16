import { NextResponse } from "next/server";
import { getValidSession } from "@/libs/auth";
import { SessionUnavailableError } from "@/libs/session-refresh";

export const dynamic = "force-dynamic";

/**
 * Access token de corta vida para el handshake de Socket.IO (el WS no puede
 * pasar por el proxy de route handlers). Solo lo pide el cliente justo antes
 * de conectar; el token vive ~15 min y solo autentica presencia.
 */
export async function GET() {
  let s: Awaited<ReturnType<typeof getValidSession>>;
  try {
    s = await getValidSession();
  } catch (error) {
    if (error instanceof SessionUnavailableError) return NextResponse.json({ error: "session_unavailable" }, { status: 503 });
    throw error;
  }
  if (!s) return NextResponse.json({ error: "no_session" }, { status: 401 });
  return NextResponse.json({ token: s.accessToken, expiresAt: s.accessExpiresAt });
}
