"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { MAX_SLA_HOURS, partsToSla, slaToParts, type SlaUnit } from "@/libs/envelope-template";

/**
 * Plazo para firmar en horas o en días. El BFF guarda horas (máximo 8 760 = 365 días); aquí se elige la unidad y se
 * convierte al guardar. 3 días = 72 h.
 */
export function SlaInput({ id, hours, onChange }: { id: string; hours: number; onChange: (hours: number) => void }) {
  const initial = slaToParts(hours);
  const [unit, setUnit] = useState<SlaUnit>(initial.unit);
  const [text, setText] = useState(String(initial.value));
  // Si el valor cambia desde fuera (plantilla aplicada), se refleja en la unidad que mejor lo expresa.
  const [lastHours, setLastHours] = useState(hours);
  if (hours !== lastHours) {
    setLastHours(hours);
    if (partsToSla(Number(text) || 1, unit) !== hours) {
      const next = slaToParts(hours);
      setUnit(next.unit);
      setText(String(next.value));
    }
  }
  const max = unit === "days" ? MAX_SLA_HOURS / 24 : MAX_SLA_HOURS;

  return (
    <div className="flex gap-2">
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        className="w-28 tabular-nums"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const n = Number(event.target.value);
          if (n > 0) onChange(partsToSla(n, unit));
        }}
      />
      <div className="w-32">
        <Select
          aria-label="Unidad del plazo"
          value={unit}
          onChange={(event) => {
            const nextUnit = event.target.value as SlaUnit;
            setUnit(nextUnit);
            onChange(partsToSla(Number(text) || 1, nextUnit));
          }}
        >
          <option value="hours">horas</option>
          <option value="days">días</option>
        </Select>
      </div>
    </div>
  );
}
