import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import BuscarPage from "@/app/buscar/page";
import { SessionContext, type SessionUser } from "@/store/session-store";
import type { SearchFacets, SearchResult } from "@/services/search-service";

const { nav, search, facets } = vi.hoisted(() => ({ nav: { search: "", replace: vi.fn() }, search: vi.fn(), facets: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/buscar",
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
}));
vi.mock("@/services/search-service", async (original) => ({ ...(await original<typeof import("@/services/search-service")>()), searchAll: search, fetchFacets: facets }));
vi.mock("@/components/layout/app-shell", () => ({ AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

const session: SessionUser = { tenantId: "acme", signerId: "alice", name: "Alice", email: null, roles: ["sender"] };
const result = (q: string): SearchResult => ({
  consulta: q,
  criterios: q ? [{ campo: "estado", valor: "completada", etiqueta: "Estado: completada" }] : [],
  texto: [],
  avisos: [],
  personas: [],
  siguiente: null,
  documentos: [
    {
      id: "d1",
      nombre: "Contrato de servicios",
      creado: "2026-05-01T00:00:00Z",
      esAnexo: false,
      expediente: { id: "c1", titulo: "Jurídico", estado: "ABIERTO" },
      solicitudes: 1,
      solicitud: { id: "r1", folio: "PRS-000114", estado: "COMPLETADA", envia: "Alice", enviada: "2026-05-02T00:00:00Z", vence: null, metodos: ["ACCEPT"], proceso: null, firmantes: [{ nombre: "Olga Ruiz", estado: "FIRMADO", firmo: "2026-06-14T18:00:00Z" }] },
    },
  ],
});
const counts: SearchFacets = {
  total: 41,
  estado: [
    { valor: "completada", etiqueta: "Firmado", n: 41 },
    { valor: "en-firma", etiqueta: "En firma", n: 12 },
    { valor: "expirada", etiqueta: "Vencido", n: 0 },
  ],
  metodo: [{ valor: "passkey", etiqueta: "Passkey", n: 8 }],
  firmado: Array.from({ length: 12 }, (_, i) => ({ mes: `2026-${String(i + 1).padStart(2, "0")}`, n: i })),
  firmantes: [{ valor: "Olga Ruiz", etiqueta: "Olga Ruiz", n: 23 }],
};

function renderPage(q = "") {
  nav.search = q ? `q=${encodeURIComponent(q)}` : "";
  search.mockImplementation(async (query: string) => result(query));
  facets.mockResolvedValue(counts);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionContext.Provider value={session}>
        <BuscarPage />
      </SessionContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("Buscar por facetas", () => {
  it("muestra conteos, oculta facetas en cero y lista resultados aun sin consulta", async () => {
    renderPage();
    expect(await screen.findByText("Contrato de servicios")).toBeTruthy();
    expect(await screen.findByRole("checkbox", { name: /Firmado/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Vencido/ })).toBeNull();
    expect(screen.getByText("41 resultados")).toBeTruthy();
    expect(search).toHaveBeenCalledWith("", expect.anything());
  });

  it("marcar un estado agrega el criterio a la URL sin borrar el texto", async () => {
    renderPage("contrato");
    fireEvent.click(await screen.findByRole("checkbox", { name: /En firma/ }));
    expect(nav.replace).toHaveBeenLastCalledWith("/buscar?q=contrato%20estado%3Aen-firma", { scroll: false });
  });

  it("un mes del histograma fija firmado y un firmante se elige con comillas", async () => {
    renderPage("contrato");
    fireEvent.click(await screen.findByRole("button", { name: /marzo de 2026/i }));
    expect(nav.replace).toHaveBeenLastCalledWith("/buscar?q=contrato%20firmado%3A2026-03", { scroll: false });
    fireEvent.click(screen.getByRole("checkbox", { name: /Olga Ruiz/ }));
    expect(nav.replace).toHaveBeenLastCalledWith(`/buscar?q=${encodeURIComponent('contrato firmante:"Olga Ruiz"')}`, { scroll: false });
  });

  it("guarda la búsqueda en este navegador", async () => {
    renderPage("estado:completada");
    fireEvent.click(await screen.findByRole("button", { name: /Guardar esta búsqueda/ }));
    expect(await screen.findByRole("button", { name: /Búsqueda guardada/ })).toBeTruthy();
    expect(window.localStorage.getItem("prestige:busquedas:acme:alice")).toContain("estado:completada");
  });
});
