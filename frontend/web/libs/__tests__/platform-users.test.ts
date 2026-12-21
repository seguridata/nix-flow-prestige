import { describe, expect, it } from "vitest";

import { countByRole, filterUsers, initialsOf, rolesChangeProblem, sameRoles, userState, type PlatformUser } from "@/libs/platform-users";

const u = (userId: string, extra: Partial<PlatformUser> = {}): PlatformUser => ({
  userId,
  name: null,
  email: null,
  roles: [],
  active: true,
  member: true,
  accountEnabled: true,
  createdAt: null,
  isSelf: false,
  ...extra,
});

describe("usuarios de la plataforma", () => {
  const dave = u("dave", { name: "David Raygoza", roles: ["admin", "sender"], email: "dave@acme.mx" });
  const people = [
    u("olga", { name: "Olga Núñez", roles: ["rh"], active: false }),
    dave,
    u("juan", { name: "Juanito Pérez", member: false, active: false }),
    u("ana", { name: "Ana Ruiz", roles: ["sender", "signer"] }),
  ];

  it("el estado distingue con acceso, desactivado y sin acceso", () => {
    expect(people.map(userState)).toEqual(["disabled", "active", "no-access", "active"]);
  });

  it("filtra sin acentos por nombre, usuario o correo y pone primero a quien no tiene acceso", () => {
    expect(filterUsers(people, "", null).map((x) => x.userId)).toEqual(["juan", "ana", "dave", "olga"]);
    expect(filterUsers(people, "nunez", null).map((x) => x.userId)).toEqual(["olga"]);
    expect(filterUsers(people, "acme.mx", null).map((x) => x.userId)).toEqual(["dave"]);
    expect(filterUsers(people, "", "sender").map((x) => x.userId)).toEqual(["ana", "dave"]);
  });

  it("cuenta por rol solo a quien tiene acceso", () => {
    expect(countByRole(people)).toEqual({ signer: 1, sender: 2, rh: 0, auditor: 0, admin: 1 });
  });

  it("iniciales del nombre o del usuario", () => {
    expect(initialsOf(dave)).toBe("DR");
    expect(initialsOf(u("mperez"))).toBe("M");
  });

  it("no deja guardar sin roles ni quitarte tu propio admin", () => {
    expect(rolesChangeProblem(dave, [])).toMatch(/al menos un rol/);
    expect(rolesChangeProblem({ ...dave, isSelf: true }, ["sender"])).toMatch(/propio rol/);
    expect(rolesChangeProblem(dave, ["sender"])).toBeNull();
    expect(sameRoles(["a", "b"], ["b", "a"])).toBe(true);
  });
});
