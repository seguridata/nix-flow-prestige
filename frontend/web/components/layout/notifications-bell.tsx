"use client";

import { Bell } from "lucide-react";
import { motion } from "motion/react";

import { useNotifications } from "@/hooks/use-notifications";
import { useCompanion } from "@/store/companion-store";

/** Abre los avisos en el panel de al lado. */
export function NotificationsBell() {
  const { unread } = useNotifications();
  const show = useCompanion((s) => s.show);
  return (
    <button
      type="button"
      onClick={() => show("avisos")}
      aria-label={unread > 0 ? `Avisos, ${unread} sin leer` : "Avisos"}
      className="relative grid size-10 place-items-center rounded-full outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-brand-green-ink"
    >
      <Bell className="size-[18px]" strokeWidth={1.5} aria-hidden />
      {unread > 0 ? (
        <motion.span aria-hidden initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 22 }} className="absolute right-2 top-2 size-2 rounded-full bg-primary ring-2 ring-canvas" />
      ) : null}
    </button>
  );
}
