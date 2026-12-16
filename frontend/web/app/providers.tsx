"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { resolveTenant } from "@/libs/tenant-claim";
import { SessionContext, type SessionUser } from "@/store/session-store";
import { KEEPALIVE_INTERVAL_MS, shouldKeepAlive } from "@/libs/session-refresh";

/**
 * Mantiene viva la sesión mientras el usuario está ACTIVO (tecleando, haciendo clic, dibujando el trazo): cada
 * pocos minutos toca `/api/auth/me`, que renueva el token si toca y con eso reinicia el "SSO Session Idle" de
 * Keycloak. Si el usuario deja la pestaña sin actividad, no se toca nada y la sesión vence con los tiempos del
 * realm como siempre: no se alargan los límites de seguridad, solo se evita que venza a la mitad de una firma.
 */
function useActiveSessionKeepAlive(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let lastActivity = Date.now();
    const mark = () => {
      lastActivity = Date.now();
    };
    const events = ["pointerdown", "keydown", "touchstart", "wheel"] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true });
    const timer = window.setInterval(() => {
      if (!shouldKeepAlive(Date.now(), lastActivity, document.visibilityState === "visible")) return;
      // Un 401 aquí no redirige: si la sesión ya venció, lo resuelve la siguiente acción del usuario.
      void fetch("/api/auth/me", { cache: "no-store" }).catch(() => undefined);
    }, KEEPALIVE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      for (const e of events) window.removeEventListener(e, mark);
    };
  }, [enabled]);
}

function SessionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const identityRef = useRef<string | null>(null);
  const skip =
    pathname === "/login" ||
    pathname.startsWith("/verificar") ||
    pathname.startsWith("/firmar");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useActiveSessionKeepAlive(!skip && ready);

  useEffect(() => {
    if (skip) return;
    let alive = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then(async (r) => {
        if (!alive) return;
        if (r.status === 401) {
          window.location.href = `/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;
          return;
        }
        if (!r.ok) throw new Error(`auth/me ${r.status}`);
        const data = await r.json();
        const tenantId = resolveTenant(data.tenantId);
        // Si cambia el tenant o el usuario, la caché del cliente no puede arrastrar datos ajenos.
        const identity = `${tenantId}|${data.actorId}`;
        if (identityRef.current !== null && identityRef.current !== identity) queryClient.clear();
        identityRef.current = identity;
        setUser({
          signerId: data.actorId,
          name: data.name,
          email: data.email,
          roles: data.roles ?? [],
          tenantId,
        });
        setReady(true);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [skip, attempt, queryClient]);

  if (skip) return <>{children}</>;

  if (failed) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-4 text-center">
        <p className="text-sm font-medium">No se pudo cargar tu sesión.</p>
        <p className="text-xs text-muted-foreground">Revisa tu conexión e inténtalo de nuevo.</p>
        <button
          type="button"
          className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Reintentar
        </button>
      </div>
    );
  }

  if (!ready || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-primary" />
      </div>
    );
  }

  return <SessionContext.Provider value={user}>{children}</SessionContext.Provider>;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider>{children}</SessionProvider>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: "var(--brand-carbon)",
            color: "var(--brand-white)",
            border: "1px solid rgba(255,255,255,0.08)",
          },
        }}
      />
    </QueryClientProvider>
  );
}
