import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PdfSurface } from "@/components/formats/pdf-surface";

type Props = { loading: React.ReactNode; error: React.ReactNode; onLoadSuccess: (d: { numPages: number }) => void; onLoadError: () => void };
let doc: Props;
let mounts = 0;

vi.mock("@/libs/pdf-worker", () => ({}));
vi.mock("react-pdf", async () => {
  const { useEffect, useState } = await import("react");
  return {
    Page: () => <div data-testid="page" />,
    Document: (props: Props & { children: React.ReactNode }) => {
      const [phase, setPhase] = useState<"loading" | "ok" | "error">("loading");
      doc = {
        ...props,
        onLoadSuccess: (d) => (setPhase("ok"), props.onLoadSuccess(d)),
        onLoadError: () => (setPhase("error"), props.onLoadError()),
      };
      useEffect(() => void mounts++, []);
      return <>{phase === "loading" ? props.loading : phase === "error" ? props.error : props.children}</>;
    },
  };
});

describe("PdfSurface", () => {
  beforeEach(() => {
    mounts = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const show = () => render(<PdfSurface file="/a.pdf" page={1} width={400}><i data-testid="campos" /></PdfSurface>);

  it("si tarda demasiado lo dice y «Reintentar» vuelve a abrir el documento", () => {
    show();
    expect(screen.getByText("Cargando el documento…")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByRole("alert")).toHaveTextContent("tardando más de lo normal");
    expect(screen.queryByTestId("campos")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(mounts).toBe(2);
    expect(screen.getByText("Cargando el documento…")).toBeInTheDocument();
  });

  it("si llega tarde, la hoja y sus campos aparecen sin tener que reintentar", () => {
    show();
    act(() => vi.advanceTimersByTime(20_000));
    act(() => doc.onLoadSuccess({ numPages: 1 }));
    expect(screen.getByTestId("page")).toBeInTheDocument();
    expect(screen.getByTestId("campos")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("un error también se puede reintentar", () => {
    show();
    act(() => doc.onLoadError());
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo mostrar el PDF.");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(mounts).toBe(2);
  });
});

it("el worker de pdfjs-dist es de la misma versión que usa react-pdf", () => {
  const require = createRequire(import.meta.url);
  const own = JSON.parse(readFileSync(require.resolve("pdfjs-dist/package.json"), "utf8")) as { version: string };
  const reactPdf = JSON.parse(readFileSync(require.resolve("react-pdf/package.json"), "utf8")) as { dependencies: Record<string, string> };
  expect(own.version).toBe(reactPdf.dependencies["pdfjs-dist"]);
});
