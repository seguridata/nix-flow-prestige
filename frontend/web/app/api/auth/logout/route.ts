import { NextResponse } from "next/server";
import { clearSessionCookie, endSessionUrl, getValidSession } from "@/libs/auth";

export const dynamic = "force-dynamic";

async function handle() {
  // Cerrar sesión no depende de poder renovar el token.
  const session = await getValidSession().catch(() => null);
  await clearSessionCookie();
  return NextResponse.redirect(endSessionUrl(session?.idToken));
}

export const GET = handle;
export const POST = handle;
