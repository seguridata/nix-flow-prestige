"use client";

import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Minus, Plus } from "lucide-react";

import {
  allVariables,
  describeWhen,
  type Flow,
  type FlowStep,
} from "@/libs/flow";
import { EASE_OUT } from "@/libs/motion";
import { cn } from "@/libs/utils";

/** Nodo del mapa: los extremos (inicio y fin) no se eligen; los pasos sí. */
export interface MapNode {
  id: string;
  kind: "start" | "end" | "step";
  x: number;
  y: number;
  title: string;
  sub: string;
  /** Condición en lenguaje natural cuando el paso no siempre aplica. */
  when?: string;
  step?: FlowStep;
}
export interface MapEdge {
  from: string;
  to: string;
  conditional: boolean;
}

const W = 140;
const H = 64;
const GAP_X = 36;
const GAP_Y = 36;
const PAD = 40;

const roleSub = (s: FlowStep) =>
  s.role === "REVISOR" ? "Revisa y aprueba" : "Firma";
export const whoShort = (s: FlowStep) => {
  const who = s.who;
  if (who.type === "initiator") return "Quien solicita";
  if (who.type === "fixed")
    return who.name || who.email || "Persona sin elegir";
  if (who.type === "lookup") return "Según una tabla";
  return "Se elige al enviar";
};

/**
 * Acomoda el flujo como mapa de izquierda a derecha. En orden secuencial, cada paso es una columna y los
 * pasos con condición bajan a un ramal: el camino principal los salta cuando la condición no se cumple.
 * En paralelo, todos los pasos comparten una columna entre el inicio y el fin.
 */
export function layoutFlow(flow: Flow | null | undefined): {
  nodes: MapNode[];
  edges: MapEdge[];
  width: number;
  height: number;
} {
  const steps = flow?.steps ?? [];
  const vars = flow ? allVariables(flow) : [];
  const conditional = (s: FlowStep) => Boolean(s.when?.length);
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const col = (c: number) => PAD + c * (W + GAP_X);
  const row = (r: number) => PAD + r * (H + GAP_Y);
  const stepNode = (s: FlowStep, c: number, r: number): MapNode => ({
    id: s.id,
    kind: "step",
    x: col(c),
    y: row(r),
    title: s.label.trim() || "Paso sin nombre",
    sub: `${roleSub(s)} · ${whoShort(s)}`,
    when: conditional(s) ? describeWhen(s.when, vars) : undefined,
    step: s,
  });

  if (flow?.order === "PARALELO" && steps.length > 1) {
    const mid = (steps.length - 1) / 2;
    nodes.push({
      id: "__inicio",
      kind: "start",
      x: col(0),
      y: row(mid),
      title: "Inicio",
      sub: "Quien solicita envía",
    });
    steps.forEach((s, i) => {
      nodes.push(stepNode(s, 1, i));
      edges.push({ from: "__inicio", to: s.id, conditional: conditional(s) });
      edges.push({ from: s.id, to: "__fin", conditional: conditional(s) });
    });
    nodes.push({
      id: "__fin",
      kind: "end",
      x: col(2),
      y: row(mid),
      title: "Fin",
      sub: "Se guarda con su expediente",
    });
  } else {
    nodes.push({
      id: "__inicio",
      kind: "start",
      x: col(0),
      y: row(0),
      title: "Inicio",
      sub: "Quien solicita envía",
    });
    let prev = ["__inicio"];
    steps.forEach((s, i) => {
      const cond = conditional(s);
      nodes.push(stepNode(s, i + 1, cond ? 1 : 0));
      prev.forEach((p) => edges.push({ from: p, to: s.id, conditional: cond }));
      // Un paso con condición deja el camino abierto: lo que sigue puede llegar desde él o saltárselo.
      prev = cond ? [...prev, s.id] : [s.id];
    });
    nodes.push({
      id: "__fin",
      kind: "end",
      x: col(steps.length + 1),
      y: row(0),
      title: "Fin",
      sub: "Se guarda con su expediente",
    });
    prev.forEach((p) =>
      edges.push({ from: p, to: "__fin", conditional: false }),
    );
  }
  const width = Math.max(...nodes.map((n) => n.x + W)) + PAD;
  const height = Math.max(...nodes.map((n) => n.y + H)) + PAD;
  return { nodes, edges, width, height };
}

function edgePath(a: MapNode, b: MapNode) {
  const x1 = a.x + W;
  const y1 = a.y + H / 2;
  const x2 = b.x;
  const y2 = b.y + H / 2;
  const dx = Math.max(36, (x2 - x1) / 2);
  return `M${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

/** Miniatura del mapa para la galería: solo formas, sin texto. */
export function ProcessMapThumb({
  flow,
  dark = false,
}: {
  flow: Flow | null | undefined;
  dark?: boolean;
}) {
  const reduce = useReducedMotion();
  if (!flow?.steps.length)
    return (
      <svg viewBox="0 0 240 110" className="h-28 w-full" aria-hidden>
        <rect
          x="24"
          y="40"
          width="64"
          height="30"
          rx="9"
          fill="none"
          stroke="currentColor"
          strokeOpacity=".25"
          strokeDasharray="5 5"
        />
        <rect
          x="152"
          y="40"
          width="64"
          height="30"
          rx="9"
          fill="none"
          stroke="currentColor"
          strokeOpacity=".25"
          strokeDasharray="5 5"
        />
        <line
          x1="88"
          y1="55"
          x2="152"
          y2="55"
          stroke="currentColor"
          strokeOpacity=".25"
          strokeDasharray="5 5"
        />
      </svg>
    );
  const { nodes, edges, width, height } = layoutFlow(flow);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      className="h-28 w-full"
      aria-hidden
    >
      {edges.map((e, i) => (
        <motion.path
          key={`${e.from}-${e.to}`}
          d={edgePath(byId.get(e.from)!, byId.get(e.to)!)}
          fill="none"
          stroke={dark ? "rgb(255 255 255 / 0.35)" : "#9aa3a8"}
          strokeWidth={6}
          strokeDasharray={e.conditional ? "14 12" : undefined}
          initial={reduce ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.8, delay: 0.15 + i * 0.05, ease: EASE_OUT }}
        />
      ))}
      {nodes.map((n) => (
        <rect
          key={n.id}
          x={n.x + (n.kind === "step" ? 0 : W / 4)}
          y={n.y + 8}
          width={n.kind === "step" ? W : W / 2}
          height={H - 16}
          rx={n.kind === "step" ? 16 : 24}
          fill={n.kind === "step" ? (dark ? "#ffffff" : "#191919") : "#84bd00"}
        />
      ))}
    </svg>
  );
}

/** Mapa interactivo del proceso: cada paso es un nodo que se puede elegir. */
export function ProcessMap({
  flow,
  selected,
  onSelect,
}: {
  flow: Flow;
  selected?: string | null;
  onSelect?: (stepId: string) => void;
}) {
  const reduce = useReducedMotion();
  const { nodes, edges, width, height } = layoutFlow(flow);
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  // Mientras no lo toquen, el mapa se ajusta al ancho disponible; los botones de zoom lo fijan.
  const [manual, setManual] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) =>
      setRoom(entry!.contentRect.width),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = room ? Math.max(0.75, Math.min(1, room / width)) : 1;
  const zoom = manual ?? fit;
  const setZoom = (f: (z: number) => number) => setManual(f(zoom));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (
    <div className="relative flex h-full min-h-72 flex-col justify-center overflow-hidden rounded-[1.75rem] bg-background [background-image:radial-gradient(rgb(25_25_25/0.12)_1px,transparent_1px)] [background-size:22px_22px]">
      <div ref={box} className="overflow-auto pb-12" style={{ maxHeight: 560 }}>
        <div
          className="mx-auto"
          style={{ width: width * zoom, height: height * zoom }}
        >
          <div
            className="relative origin-top-left"
            style={{ width, height, transform: `scale(${zoom})` }}
          >
            <svg
              width={width}
              height={height}
              className="absolute inset-0"
              aria-hidden
            >
              {edges.map((e, i) => (
                <motion.path
                  key={`${e.from}-${e.to}`}
                  d={edgePath(byId.get(e.from)!, byId.get(e.to)!)}
                  fill="none"
                  stroke={e.conditional ? "#191919" : "#9aa3a8"}
                  strokeWidth={1.6}
                  strokeDasharray={e.conditional ? "6 6" : undefined}
                  initial={reduce ? false : { pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: 1, opacity: 1 }}
                  transition={{
                    duration: 0.9,
                    delay: 0.2 + i * 0.06,
                    ease: EASE_OUT,
                  }}
                />
              ))}
            </svg>
            {nodes.map((n, i) => {
              const isSel = n.kind === "step" && n.id === selected;
              const body = (
                <>
                  <span className="block truncate text-[13px] font-semibold">
                    {n.title}
                  </span>
                  <span
                    className={cn(
                      "block truncate text-[11px]",
                      n.kind === "step" && !isSel
                        ? "text-muted-foreground"
                        : "opacity-75",
                    )}
                  >
                    {n.sub}
                  </span>
                </>
              );
              const style = { left: n.x, top: n.y, width: W, height: H };
              return (
                <motion.div
                  key={n.id}
                  className="absolute"
                  style={style}
                  initial={reduce ? false : { opacity: 0, y: 10, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{
                    duration: 0.6,
                    delay: 0.1 + i * 0.05,
                    ease: EASE_OUT,
                  }}
                >
                  {n.kind === "step" ? (
                    <button
                      type="button"
                      onClick={() => onSelect?.(n.id)}
                      aria-pressed={isSel}
                      aria-label={`${n.title}. ${n.sub}${n.when ? `. Solo si ${n.when}` : ""}`}
                      className={cn(
                        "flex size-full flex-col justify-center rounded-2xl px-3.5 text-left outline-none transition-[box-shadow,transform,background-color] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]",
                        isSel
                          ? "bg-foreground text-background shadow-[0_0_0_2px_#84bd00,0_18px_30px_-18px_rgb(25_25_25/0.6)]"
                          : "bg-background shadow-[0_1px_2px_rgb(25_25_25/0.08),0_10px_20px_-14px_rgb(25_25_25/0.4),inset_0_0_0_1px_rgb(25_25_25/0.06)]",
                      )}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="flex size-full flex-col justify-center rounded-full bg-primary px-5 text-[#191919]">
                      {body}
                    </div>
                  )}
                  {n.when ? (
                    <span className="absolute -top-3 left-3 max-w-[15rem] truncate whitespace-nowrap rounded-full bg-background px-2.5 py-0.5 text-[11px] text-foreground shadow-[inset_0_0_0_1px_rgb(25_25_25/0.15)]">
                      Solo si {n.when}
                    </span>
                  ) : null}
                </motion.div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-full bg-background p-1 text-xs shadow-[0_0_0_1px_rgb(25_25_25/0.08)]">
        <button
          type="button"
          aria-label="Alejar"
          onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.1).toFixed(2)))}
          className="grid size-8 place-items-center rounded-full outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Minus className="size-3.5" />
        </button>
        <span className="w-11 text-center tabular-nums" aria-live="polite">
          {Math.round(zoom * 100)} %
        </span>
        <button
          type="button"
          aria-label="Acercar"
          onClick={() => setZoom((z) => Math.min(1.4, +(z + 0.1).toFixed(2)))}
          className="grid size-8 place-items-center rounded-full outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
