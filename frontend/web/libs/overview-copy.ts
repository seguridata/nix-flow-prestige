import type { DueTone } from "@/libs/overview";

/** Saludo según la hora local de quien mira. */
export function greeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return "Buenos días";
  if (h >= 12 && h < 19) return "Buenas tardes";
  return "Buenas noches";
}

const WORDS = ["Cero", "Un", "Dos", "Tres", "Cuatro", "Cinco", "Seis", "Siete", "Ocho", "Nueve", "Diez"];

/**
 * El titular del Inicio, partido para que la cifra vaya en cursiva: «Tres pendientes» + «esperan tu decisión.».
 * Sin pendientes, `lead` va vacío y el resto dice que todo está al día.
 */
export function pendingPhrase(n: number): { lead: string; rest: string } {
  if (n <= 0) return { lead: "", rest: "Todo está al día." };
  const count = n < WORDS.length ? WORDS[n]! : String(n);
  return n === 1 ? { lead: `${count} pendiente`, rest: "espera tu decisión." } : { lead: `${count} pendientes`, rest: "esperan tu decisión." };
}

const hhmm = (d: Date) => d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false });
const shortDate = (d: Date) => d.toLocaleDateString("es-MX", { day: "numeric", month: "short" }).replace(".", "");
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * La columna de tiempo de la agenda: arriba la hora o el día, abajo cuánto falta.
 * Lo que no vence (altas, flujos) se agenda para hoy, sin plazo.
 */
export function agendaWhen(expiresAt: string | null | undefined, now: Date = new Date()): { primary: string; secondary: string; tone: DueTone } {
  const due = expiresAt ? new Date(expiresAt) : null;
  if (!due || Number.isNaN(due.getTime())) return { primary: "Hoy", secondary: "Sin plazo", tone: "none" };
  if (due.getTime() <= now.getTime()) return { primary: shortDate(due), secondary: "Vencido", tone: "overdue" };
  const days = Math.round((startOfDay(due) - startOfDay(now)) / 86_400_000);
  const tone: DueTone = due.getTime() - now.getTime() <= 24 * 3_600_000 ? "soon" : "normal";
  if (days === 0) return { primary: hhmm(due), secondary: "Vence hoy", tone };
  if (days === 1) return { primary: "Mañana", secondary: `Vence ${hhmm(due)}`, tone };
  if (days < 7) return { primary: shortDate(due), secondary: `En ${days} días`, tone };
  return { primary: shortDate(due), secondary: "Con tiempo", tone };
}

/** «Lunes 21 de diciembre»: solo la primera letra en mayúscula, como se escribe en español. */
export function todayLabel(now: Date): string {
  const text = now.toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
