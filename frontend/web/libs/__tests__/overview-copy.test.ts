import { describe, expect, it } from "vitest";
import { agendaWhen, greeting, pendingPhrase, todayLabel } from "@/libs/overview-copy";

const at = (h: number, m = 0) => new Date(2026, 11, 21, h, m);

describe("textos del Inicio", () => {
  it("saluda según la hora", () => {
    expect(greeting(at(8))).toBe("Buenos días");
    expect(greeting(at(13))).toBe("Buenas tardes");
    expect(greeting(at(22))).toBe("Buenas noches");
    expect(greeting(at(1))).toBe("Buenas noches");
  });

  it("escribe la fecha con mayúscula solo al inicio", () => {
    expect(todayLabel(at(9))).toBe("Lunes 21 de diciembre");
  });

  it("dice cuántos pendientes hay, con la cifra aparte para la cursiva", () => {
    expect(pendingPhrase(0)).toEqual({ lead: "", rest: "Todo está al día." });
    expect(pendingPhrase(1)).toEqual({ lead: "Un pendiente", rest: "espera tu decisión." });
    expect(pendingPhrase(3)).toEqual({ lead: "Tres pendientes", rest: "esperan tu decisión." });
    expect(pendingPhrase(14).lead).toBe("14 pendientes");
  });

  it("agenda por hora lo de hoy y por fecha lo demás", () => {
    const now = at(10);
    expect(agendaWhen(null, now)).toMatchObject({ primary: "Hoy", secondary: "Sin plazo" });
    expect(agendaWhen(at(18).toISOString(), now)).toMatchObject({ secondary: "Vence hoy", tone: "soon" });
    expect(agendaWhen(new Date(2026, 11, 22, 9).toISOString(), now)).toMatchObject({ primary: "Mañana" });
    expect(agendaWhen(new Date(2026, 11, 23, 9).toISOString(), now)).toMatchObject({ secondary: "En 2 días", tone: "normal" });
    expect(agendaWhen(at(9).toISOString(), now)).toMatchObject({ secondary: "Vencido", tone: "overdue" });
  });
});
