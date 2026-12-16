import { describe, expect, it } from "vitest";

import {
  ACTIVITY_WINDOW_MS,
  classifyRefreshFailure,
  RefreshRejectedError,
  SessionUnavailableError,
  shouldKeepAlive,
  singleFlight,
  TokenEndpointError,
} from "@/libs/session-refresh";

describe("classifyRefreshFailure", () => {
  it("solo un refresh token rechazado por Keycloak cierra la sesión", () => {
    expect(classifyRefreshFailure(new TokenEndpointError(400, '{"error":"invalid_grant"}'))).toBeInstanceOf(RefreshRejectedError);
    expect(classifyRefreshFailure(new TokenEndpointError(401, "unauthorized"))).toBeInstanceOf(RefreshRejectedError);
  });

  it("red caída o Keycloak con 5xx no sacan al usuario: la sesión se conserva", () => {
    expect(classifyRefreshFailure(new TokenEndpointError(503, "down"))).toBeInstanceOf(SessionUnavailableError);
    expect(classifyRefreshFailure(new TokenEndpointError(502, ""))).toBeInstanceOf(SessionUnavailableError);
    expect(classifyRefreshFailure(new TypeError("fetch failed"))).toBeInstanceOf(SessionUnavailableError);
  });
});

describe("singleFlight", () => {
  it("varias peticiones que renuevan a la vez la misma sesión hacen UNA sola renovación", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const run = async () => {
      calls += 1;
      await gate;
      return "tokens-nuevos";
    };
    const all = Promise.all([singleFlight("sid-1", run), singleFlight("sid-1", run), singleFlight("sid-1", run)]);
    release();
    expect(await all).toEqual(["tokens-nuevos", "tokens-nuevos", "tokens-nuevos"]);
    expect(calls).toBe(1);
    // Terminada, la siguiente renovación vuelve a ejecutarse.
    await singleFlight("sid-1", run);
    expect(calls).toBe(2);
  });

  it("un fallo se comparte y no deja la llave ocupada", async () => {
    await expect(singleFlight("sid-2", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await singleFlight("sid-2", async () => "ok")).toBe("ok");
  });
});

describe("shouldKeepAlive", () => {
  it("solo mantiene viva la sesión con actividad reciente y la pestaña visible", () => {
    const now = 10_000_000;
    expect(shouldKeepAlive(now, now - 60_000, true)).toBe(true);
    expect(shouldKeepAlive(now, now - ACTIVITY_WINDOW_MS - 1, true)).toBe(false);
    expect(shouldKeepAlive(now, now - 60_000, false)).toBe(false);
  });
});
