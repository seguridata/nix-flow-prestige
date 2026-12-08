import { randomInt } from 'node:crypto';

/**
 * Palabras comunes y fáciles de pronunciar y transcribir (sin homófonos frecuentes ni números). 6 palabras de
 * 128 dan 128^6 ≈ 4.4 × 10^12 frases: no se puede grabar una lectura por adelantado.
 */
export const PHRASE_WORDS = [
  'casa', 'perro', 'montaña', 'río', 'verde', 'azul', 'camino', 'ventana', 'libro', 'mesa', 'luna', 'árbol',
  'flor', 'puerta', 'nube', 'piedra', 'fuego', 'tierra', 'agua', 'viento', 'campo', 'ciudad', 'puente', 'barco',
  'tren', 'caballo', 'gato', 'pájaro', 'manzana', 'naranja', 'limón', 'pan', 'queso', 'café', 'leche', 'jardín',
  'calle', 'escuela', 'reloj', 'llave', 'camisa', 'zapato', 'silla', 'cama', 'espejo', 'lámpara', 'papel', 'lápiz',
  'cielo', 'estrella', 'playa', 'arena', 'bosque', 'lago', 'isla', 'volcán', 'desierto', 'selva', 'nieve', 'lluvia',
  'trueno', 'otoño', 'verano', 'invierno', 'mañana', 'noche', 'tarde', 'semana', 'domingo', 'lunes', 'martes', 'viernes',
  'rojo', 'blanco', 'negro', 'amarillo', 'morado', 'dorado', 'grande', 'pequeño', 'alto', 'rápido', 'lento', 'nuevo',
  'antiguo', 'feliz', 'tranquilo', 'valiente', 'brillante', 'suave', 'fuerte', 'claro', 'oscuro', 'dulce', 'salado', 'fresco',
  'guitarra', 'piano', 'tambor', 'violín', 'pintura', 'museo', 'teatro', 'mercado', 'hospital', 'biblioteca', 'oficina', 'fábrica',
  'cocina', 'ventilador', 'botella', 'cuchara', 'tenedor', 'plato', 'vaso', 'maleta', 'bicicleta', 'avión', 'cohete', 'globo',
  'tortuga', 'conejo', 'delfín', 'ballena', 'águila', 'león', 'tigre', 'oso',
] as const;

export const PHRASE_LENGTH = 6;

export function randomPhrase(length = PHRASE_LENGTH): string {
  const words: string[] = [];
  while (words.length < length) {
    const w = PHRASE_WORDS[randomInt(0, PHRASE_WORDS.length)];
    if (!words.includes(w)) words.push(w);
  }
  return words.join(' ');
}

/** minúsculas, sin acentos ni signos: «¡Montaña, RÍO!» → ['montana', 'rio']. */
export function normalizeWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Fracción de las palabras de la frase que aparecen EN ORDEN en la transcripción (subsecuencia común más larga /
 * palabras de la frase). Tolera muletillas y palabras extra («eh», «la frase es…») pero no el desorden.
 */
export function phraseMatchScore(phrase: string, transcript: string): number {
  const a = normalizeWords(phrase);
  const b = normalizeWords(transcript);
  if (!a.length) return 0;
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[a.length][b.length] / a.length;
}
