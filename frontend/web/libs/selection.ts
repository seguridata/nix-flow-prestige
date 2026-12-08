/**
 * Selección múltiple al estilo del explorador de archivos:
 *  - clic: solo ese elemento;
 *  - Ctrl/Cmd + clic (o la casilla): agrega o quita ese elemento;
 *  - Mayús + clic: el rango desde el último elemento elegido (el ancla), conservando lo demás si va con Ctrl/Cmd.
 * `ids` es el orden visible; el ancla se mueve al elemento tocado salvo en un rango.
 */
export interface SelectionState {
  selected: ReadonlySet<string>;
  anchor: string | null;
}

export function applySelection(
  state: SelectionState,
  ids: readonly string[],
  id: string,
  mods: { toggle?: boolean; range?: boolean },
): SelectionState {
  if (mods.range && state.anchor && ids.includes(state.anchor) && ids.includes(id)) {
    const a = ids.indexOf(state.anchor);
    const b = ids.indexOf(id);
    const span = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
    const base = mods.toggle ? new Set(state.selected) : new Set<string>();
    for (const x of span) base.add(x);
    return { selected: base, anchor: state.anchor };
  }
  if (mods.toggle) {
    const next = new Set(state.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return { selected: next, anchor: id };
  }
  return { selected: new Set([id]), anchor: id };
}

/** Quita de la selección lo que ya no está a la vista (después de borrar, mover o filtrar). */
export function pruneSelection(state: SelectionState, ids: readonly string[]): SelectionState {
  const visible = new Set(ids);
  const kept = [...state.selected].filter((x) => visible.has(x));
  if (kept.length === state.selected.size && (state.anchor === null || visible.has(state.anchor))) return state;
  return { selected: new Set(kept), anchor: state.anchor && visible.has(state.anchor) ? state.anchor : null };
}

export const EMPTY_SELECTION: SelectionState = { selected: new Set(), anchor: null };
