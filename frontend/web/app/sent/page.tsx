import { redirect } from "next/navigation";

/** «Enviados» ahora es una categoría de la Bandeja. Se conserva la ruta para enlaces y marcadores viejos. */
export default function SentPage() {
  redirect("/inbox?ver=enviados");
}
