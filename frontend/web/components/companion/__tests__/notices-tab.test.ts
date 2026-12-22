import { describe, expect, it } from "vitest";

import { noticeWhen } from "@/components/companion/notices-tab";

const now = new Date(2026, 11, 22, 10, 0);
const at = (...a: [number, number, number, number, number]) => noticeWhen(new Date(...a).toISOString(), now);

describe("noticeWhen", () => {
  it("dice cuándo llegó el aviso con palabras cortas", () => {
    expect(noticeWhen(now.toISOString(), now)).toBe("Ahora");
    expect(at(2026, 11, 22, 9, 48)).toBe("Hace 12 min");
    expect(at(2026, 11, 22, 8, 2)).toMatch(/^Hoy, 8:02/);
    expect(at(2026, 11, 21, 23, 50)).toBe("Ayer");
    expect(at(2026, 11, 1, 9, 0)).toMatch(/1 dic/);
  });
});
