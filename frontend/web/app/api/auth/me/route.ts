import { NextResponse } from "next/server";
import { getValidSession } from "@/libs/auth";
import { SessionUnavailableError } from "@/libs/session-refresh";

export const dynamic = "force-dynamic";

/** Identidad del usuario para el cliente. No expone tokens. */
export async function GET() {
  let s: Awaited<ReturnType<typeof getValidSession>>;
  try {
    s = await getValidSession();
  } catch (error) {
    if (error instanceof SessionUnavailableError) return NextResponse.json({ error: "session_unavailable" }, { status: 503 });
    throw error;
  }
  if (!s) return NextResponse.json({ authenticated: false }, { status: 401 });
  return NextResponse.json({
    authenticated: true,
    actorId: s.actorId,
    name: s.name ?? s.actorId,
    email: s.email ?? null,
    roles: s.roles,
    tenantId: s.tenantId,
  });
}
