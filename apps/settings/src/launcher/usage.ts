/** Cuántas veces se abrió cada cosa desde Launchpad o Spotlight. */

const USAGE_KEY = "muelle.launcher.usage";

export function readUsage(): Record<string, number> {
  try {
    const saved = JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

export function recordUse(id: string): void {
  try {
    const usage = readUsage();
    usage[id] = (usage[id] ?? 0) + 1;
    // Que no crezca para siempre: se quedan las 300 más usadas.
    const kept = Object.entries(usage)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 300);
    localStorage.setItem(USAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Sin almacenamiento, el orden simplemente no aprende.
  }
}
