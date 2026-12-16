import { redirect } from "next/navigation";

/**
 * Cada tarea era una copia de una firma pendiente (una por firmante), así que «Tareas» vive ahora en la
 * Bandeja como «Requiere mi acción». Fuera de oficina y Delegar también están ahí.
 */
export default function TasksPage() {
  redirect("/inbox?ver=accion");
}
