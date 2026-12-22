import type { Route } from "next";
import {
  Files,
  FileText,
  FolderOpen,
  GitBranch,
  Inbox,
  LayoutDashboard,
  Plug2,
  Server,
  ShieldCheck,
  Table2,
  UserPlus,
  UsersRound,
  Workflow,
  UserRoundCheck,
  type LucideIcon,
  Building2,
} from "lucide-react";

export interface NavItem {
  href: Route;
  label: string;
  /** Una línea que dice para qué sirve; se usa en tooltips y en la paleta. */
  hint: string;
  icon: LucideIcon;
  /** La entrada solo se muestra si el usuario tiene alguno (espeja los @Roles del BFF). */
  roles?: string[];
}

export interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

/**
 * Navegación por objetos (propuesta A «Despacho», dic 2026): la barra superior solo nombra lo que la
 * persona busca. Inicio y Bandeja son su trabajo; Expedientes, el material; Personas, las altas;
 * Verificar, la prueba. Buscar vive en la cabecera (Ctrl K) y el diseño de procesos (Taller) y lo de la
 * cuenta y del sistema se abren desde el menú del avatar y en `/configuracion` (ver CONFIG_SECTIONS).
 *
 * Cada grupo es un destino de la barra: con un solo elemento visible es un enlace directo; con varios,
 * un menú. `match` dice qué rutas encienden el destino aunque no sean su enlace.
 */
export const NAV_GROUPS: (NavGroup & { match?: string[] })[] = [
  {
    id: "inicio",
    label: "Inicio",
    items: [{ href: "/overview", label: "Inicio", hint: "Qué necesita tu atención hoy", icon: LayoutDashboard }],
  },
  {
    id: "bandeja",
    label: "Bandeja",
    match: ["/inbox", "/sent", "/tasks"],
    items: [
      {
        href: "/inbox",
        label: "Bandeja",
        hint: "Lo que requiere tu acción, lo que espera a otros, lo que enviaste y lo terminado",
        icon: Inbox,
      },
    ],
  },
  {
    id: "expedientes",
    label: "Expedientes",
    match: ["/documentos", "/documents", "/formatos", "/plantillas"],
    items: [
      { href: "/documentos" as Route, label: "Mis documentos", hint: "Archivos y carpetas", icon: FolderOpen },
      { href: "/formatos" as Route, label: "Formatos", hint: "Solicitudes que se llenan en línea", icon: FileText },
      {
        href: "/plantillas",
        label: "Plantillas de envío",
        hint: "Valores por defecto para enviar a firma",
        icon: Files,
        roles: ["sender", "admin"],
      },
    ],
  },
  {
    id: "personas",
    label: "Personas",
    match: ["/onboarding"],
    items: [
      {
        href: "/onboarding",
        label: "Altas de identidad",
        hint: "Verificar y habilitar firmantes",
        icon: UserPlus,
        roles: ["rh", "admin"],
      },
      {
        href: "/onboarding/mesa" as Route,
        label: "Mesa de control",
        hint: "Comparar y decidir cada alta",
        icon: UserRoundCheck,
        roles: ["rh", "admin"],
      },
    ],
  },
  {
    id: "verificar",
    label: "Verificar",
    match: ["/verificar"],
    items: [
      {
        href: "/verificar" as Route,
        label: "Verificar",
        hint: "Comprueba un expediente con su código",
        icon: ShieldCheck,
      },
    ],
  },
];

/** El Taller: cómo se arman los procesos. Solo quien los diseña; vive en el menú del avatar. */
export const PROCESS_ITEMS: NavItem[] = [
  {
    href: "/process",
    label: "Procesos",
    hint: "Pasos y responsables de cada solicitud",
    icon: GitBranch,
    roles: ["sender", "admin"],
  },
  { href: "/flujos" as Route, label: "Flujos", hint: "Flujos publicados", icon: Workflow, roles: ["admin"] },
  {
    href: "/tablas-consulta" as Route,
    label: "Tablas de consulta",
    hint: "Datos para asignar responsables",
    icon: Table2,
    roles: ["admin"],
  },
];

/**
 * Secciones de la página Configuración (`/configuracion`), a la que se entra desde el menú del avatar.
 * Las herramientas de procesos también siguen en la barra lateral; aquí se ven junto con el resto.
 */
export const CONFIG_SECTIONS: NavGroup[] = [
  {
    id: "cuenta",
    label: "Tu cuenta",
    items: [
      {
        href: "/configuracion/seguridad" as Route,
        label: "Mi seguridad",
        hint: "Passkeys, app autenticadora y llaves SSH para firmar",
        icon: ShieldCheck,
      },
    ],
  },
  { id: "procesos", label: "Taller de procesos", items: PROCESS_ITEMS },
  {
    id: "sistema",
    label: "Sistema",
    items: [
      {
        href: "/configuracion/empresa" as Route,
        label: "Tu empresa",
        hint: "Marca para tus firmantes y uso del plan",
        icon: Building2,
        roles: ["admin"],
      },
      {
        href: "/configuracion/usuarios" as Route,
        label: "Usuarios",
        hint: "Invitar personas y asignar sus roles",
        icon: UsersRound,
        roles: ["admin"],
      },
      {
        href: "/configuracion/operacion" as Route,
        label: "Operación",
        hint: "Salud del sistema y envíos con problemas",
        icon: Server,
        roles: ["sender", "rh", "admin"],
      },
      {
        href: "/configuracion/conexiones" as Route,
        label: "Conexiones",
        hint: "Conecta tu asistente con MCP",
        icon: Plug2,
        roles: ["admin"],
      },
    ],
  },
];

export function filterByRoles<G extends NavGroup>(groups: G[], roles: string[]): G[] {
  return groups
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.roles || i.roles.some((r) => roles.includes(r))) }))
    .filter((g) => g.items.length > 0);
}

export function visibleGroups(roles: string[]): (NavGroup & { match?: string[] })[] {
  return filterByRoles(NAV_GROUPS, roles);
}

/** Un destino está activo si la ruta cae en alguno de sus enlaces o de sus rutas `match`. */
export function isGroupActive(pathname: string, group: NavGroup & { match?: string[] }): boolean {
  return [...group.items.map((i) => i.href as string), ...(group.match ?? [])].some((h) => isActive(pathname, h));
}

export function isActive(pathname: string, href: string): boolean {
  // La mesa vive bajo /onboarding pero es otro enlace del mismo menú: solo se marca el suyo.
  if (href === "/onboarding" && isActive(pathname, "/onboarding/mesa")) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}
