import type { Route } from "next";
import { redirect } from "next/navigation";
import { ArrowRight, CircleAlert, FileLock2, Link2, ShieldCheck, Stamp } from "lucide-react";
import { getValidSession } from "@/libs/auth";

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
  const safeReturn = returnTo.startsWith("/") ? returnTo : "/";
  if (await getValidSession().catch(() => null)) redirect(safeReturn as Route);

  const loginHref = `/api/auth/login?returnTo=${encodeURIComponent(safeReturn)}`;

  return (
    <main className="grid min-h-dvh bg-secondary text-secondary-foreground lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <section className="relative flex items-center justify-center overflow-hidden px-6 py-12 sm:px-10">
        {/* Retícula muy tenue: textura de papel técnico, sin brillo. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:linear-gradient(rgb(255_255_255/0.035)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255/0.035)_1px,transparent_1px)] [background-size:48px_48px] [mask-image:radial-gradient(ellipse_at_30%_40%,black_20%,transparent_75%)]"
        />
        <div className="relative w-full max-w-sm motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500">
          <div className="mb-12 flex items-center gap-3">
            <img src="/brand/seguridata-logo.png" alt="" className="size-10 rounded-md object-contain" width={40} height={40} />
            <span className="flex flex-col leading-none">
              <span className="text-xl font-semibold tracking-tight">Prestige</span>
              <span className="mt-1 text-sm text-secondary-foreground/65">por SeguriData</span>
            </span>
          </div>

          <h1 className="text-balance text-4xl font-semibold leading-[1.1]">Inicia sesión</h1>
          <p className="mt-4 text-base leading-relaxed text-secondary-foreground/70">
            Entra con tu cuenta corporativa para enviar documentos a firma y consultar su evidencia.
          </p>

          {error ? (
            <p
              role="alert"
              className="mt-6 flex items-start gap-2.5 rounded-lg border border-white/20 bg-white/[0.07] px-4 py-3 text-sm"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {ERRORS[error] ?? "No se pudo iniciar sesión. Vuelve a intentarlo."}
            </p>
          ) : null}

          {/* Navegación dura (no <Link>): el handler responde 307 a Keycloak y el
              navegador la sigue como navegación normal — un fetch cruzado a
              Keycloak lo bloquearía CORS. */}
          <a
            href={loginHref}
            className="group mt-10 inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary px-5 text-base font-semibold text-primary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.3),0_1px_2px_rgb(0_0_0/0.3)] outline-none transition-[filter,transform] duration-150 hover:brightness-[0.96] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-secondary active:scale-[0.985]"
          >
            Entrar con mi cuenta
            <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden />
          </a>
        </div>
      </section>

      <ProofPanel />
    </main>
  );
}

const PROOFS = [
  { icon: FileLock2, title: "PDF original congelado", detail: "Su huella SHA-256 se fija antes de la primera firma." },
  { icon: Link2, title: "Bitácora encadenada", detail: "Cada evento queda ligado al anterior; un cambio rompe la cadena." },
  { icon: Stamp, title: "Sello de tiempo RFC 3161", detail: "La fecha la certifica una autoridad de sellado, no el servidor." },
  { icon: ShieldCheck, title: "Verificador sin conexión", detail: "El expediente se comprueba sin depender de Prestige." },
] as const;

/** Lado de marca: lo que hace verificable cada expediente, dicho como hechos y no como promesas. */
function ProofPanel() {
  return (
    <aside
      aria-label="Qué respalda cada expediente"
      className="relative hidden items-center overflow-hidden bg-brand-mist px-12 py-16 text-foreground lg:flex xl:px-20"
    >
      <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 size-[34rem] rounded-full bg-[radial-gradient(closest-side,rgb(132_189_0/0.10),transparent)]" />
      <span aria-hidden className="absolute inset-y-0 left-0 w-px bg-primary" />
      <div className="relative w-full max-w-lg">
        <p className="text-balance text-3xl font-semibold leading-tight tracking-[-0.015em] xl:text-4xl">
          La confianza se demuestra, no se afirma.
        </p>
        <p className="mt-4 max-w-[46ch] text-base leading-relaxed text-muted-foreground">
          Cada documento firmado deja un expediente que cualquiera puede comprobar después.
        </p>

        <ol className="mt-10 overflow-hidden rounded-2xl border border-border/80 bg-background shadow-elevated">
          {PROOFS.map(({ icon: Icon, title, detail }) => (
            <li key={title} className="flex gap-4 border-border/70 px-6 py-5 [&:not(:first-child)]:border-t">
              <span className="grid size-9 shrink-0 place-items-center rounded-full border border-border bg-brand-mist">
                <Icon className="size-4" strokeWidth={1.75} aria-hidden />
              </span>
              <span className="min-w-0 pt-0.5">
                <span className="block text-sm font-semibold">{title}</span>
                <span className="mt-0.5 block text-sm leading-relaxed text-muted-foreground">{detail}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </aside>
  );
}
