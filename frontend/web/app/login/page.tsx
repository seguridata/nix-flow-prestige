import type { Route } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowRight, CircleAlert } from "lucide-react";
import { SignedSheet } from "@/components/brand/signed-sheet";
import { getValidSession } from "@/libs/auth";
import { safePath } from "@/libs/safe-path";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  state_mismatch: "La sesión de inicio no coincide. Vuelve a intentarlo.",
  token_exchange: "No se pudo completar el inicio de sesión. Vuelve a intentarlo.",
  bad_request: "Faltaron datos en la respuesta del inicio de sesión. Vuelve a intentarlo.",
  access_denied: "No tienes acceso a Prestige con esta cuenta. Pide acceso a tu administrador.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; returnTo?: string }>;
}) {
  const { error, returnTo = "/" } = await searchParams;
  const safeReturn = safePath(returnTo);
  if (await getValidSession().catch(() => null)) redirect(safeReturn as Route);

  const loginHref = `/api/auth/login?returnTo=${encodeURIComponent(safeReturn)}`;

  return (
    <main className="grid min-h-dvh gap-5 bg-canvas p-3 sm:p-5 lg:grid-cols-2">
      <section className="flex flex-col justify-between gap-12 px-3 pb-6 pt-5 sm:px-10 sm:pb-9 sm:pt-11 min-[100rem]:pl-[max(2.5rem,calc((100vw-90rem)/2-1.25rem))]">
        <div className="flex items-center gap-3">
          <img src="/brand/seguridata-logo.png" alt="" className="size-[34px] object-contain" width={34} height={34} />
          <span className="text-lg tracking-[-0.01em]">
            <b className="font-semibold">Prestige</b> por SeguriData
          </span>
        </div>

        <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-4 motion-safe:duration-700">
          <h1 className="max-w-[720px] text-balance text-[clamp(2.375rem,4.1vw,4.875rem)] font-medium leading-[1.02] tracking-[-0.045em]">Firma con la certeza de que se puede comprobar.</h1>
          <p className="mt-5 text-xl text-muted-foreground">Entra con la cuenta de tu empresa.</p>

          {error ? (
            <p role="alert" className="mt-7 flex max-w-[520px] items-start gap-3 rounded-[20px] bg-[#fdf1e0] px-5 py-4 text-base">
              <CircleAlert className="mt-0.5 size-5 shrink-0" strokeWidth={1.75} aria-hidden />
              {ERRORS[error] ?? "No se pudo iniciar sesión. Vuelve a intentarlo."}
            </p>
          ) : null}

          {/* Navegación dura (no <Link>): el handler responde 307 a Keycloak y el
              navegador la sigue como navegación normal — un fetch cruzado a
              Keycloak lo bloquearía CORS. */}
          <a
            href={loginHref}
            className="group mt-9 inline-flex h-[68px] items-center gap-6 rounded-full bg-foreground pl-[30px] pr-2 text-base font-semibold text-background outline-none transition-[background-color,transform] duration-300 hover:bg-[#2b2b2b] focus-visible:ring-2 focus-visible:ring-brand-green-ink focus-visible:ring-offset-2 active:scale-[0.98]"
          >
            Entrar con mi cuenta
            <span className="grid size-[52px] place-items-center rounded-full bg-primary text-foreground transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5 group-hover:scale-105">
              <ArrowRight className="size-5" aria-hidden />
            </span>
          </a>
        </div>

        <Link href={"/verificar" as Route} className="inline-flex min-h-11 items-center self-start rounded-md text-[15px] underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-brand-green-ink">
          Verificar un documento sin entrar
        </Link>
      </section>

      <section aria-hidden className="grid min-h-[440px] place-items-center overflow-hidden rounded-[28px] bg-primary py-10 sm:rounded-[36px]">
        <SignedSheet />
      </section>
    </main>
  );
}
