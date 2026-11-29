/**
 * Orden de resultados para Launchpad y Spotlight, como en macOS: primero lo
 * que empieza igual que lo escrito, luego lo que empieza una palabra, las
 * iniciales ("vsc" → Visual Studio Code), lo que lo contiene y, al final,
 * las letras en orden. Las apps que más se abren suben un poco.
 */

/** Minúsculas y sin tildes: "Música" se encuentra con "musica". */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

function words(text: string): string[] {
  return text.split(/[\s\-_.()[\]]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
}

/** Puntaje de 0 (no coincide) a 1000; más alto, mejor. */
export function score(name: string, query: string): number {
  const q = normalize(query);
  if (!q) return 0;
  const n = normalize(name);
  if (n === q) return 1000;
  if (n.startsWith(q)) return 900 - Math.min(n.length - q.length, 50);

  const parts = words(name).map(normalize);
  const wordIndex = parts.findIndex((part) => part.startsWith(q));
  if (wordIndex >= 0) return 800 - wordIndex * 10 - Math.min(n.length, 50) / 5;

  const initials = parts.map((part) => part[0]).join("");
  if (q.length >= 2 && initials.startsWith(q)) return 700 - (initials.length - q.length) * 5;

  const at = n.indexOf(q);
  if (at >= 0) return 600 - Math.min(at, 50);

  // Letras en orden ("ntpd" → Notepad), solo desde 3 letras para no ensuciar.
  if (q.length >= 3) {
    let position = 0;
    let gaps = 0;
    for (const char of q) {
      const found = n.indexOf(char, position);
      if (found < 0) return 0;
      gaps += found - position;
      position = found + 1;
    }
    return Math.max(1, 300 - gaps * 8);
  }
  return 0;
}

export interface Ranked<T> {
  item: T;
  score: number;
}

/**
 * Ordena `items` por coincidencia con `query`, sumando un bonus por uso
 * (`usage[id]` = veces abierta). Deja fuera lo que no coincide.
 */
export function rank<T>(
  items: readonly T[],
  query: string,
  nameOf: (item: T) => string,
  idOf: (item: T) => string,
  usage: Readonly<Record<string, number>> = {},
): Ranked<T>[] {
  const ranked: Ranked<T>[] = [];
  for (const item of items) {
    const base = score(nameOf(item), query);
    if (base <= 0) continue;
    const uses = usage[idOf(item)] ?? 0;
    ranked.push({ item, score: base + Math.min(Math.log2(1 + uses) * 25, 120) });
  }
  ranked.sort((a, b) => b.score - a.score || nameOf(a.item).localeCompare(nameOf(b.item)));
  return ranked;
}
