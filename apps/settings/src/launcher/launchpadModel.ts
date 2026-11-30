/**
 * El orden de Launchpad, con carpetas, sin DOM: cómo se guarda, cómo se
 * arma con las apps instaladas y cómo cambia al arrastrar.
 */
import type { AppEntry } from "./api";

export interface SavedFolder {
  folder: string;
  name: string;
  apps: string[];
}

/** Lo que se guarda: ids de apps y carpetas, en orden. */
export type Saved = (string | SavedFolder)[];

export type Tile =
  | { kind: "app"; id: string; app: AppEntry }
  | { kind: "folder"; id: string; name: string; apps: AppEntry[] };

const isFolder = (item: Saved[number]): item is SavedFolder =>
  typeof item === "object" && item !== null && typeof item.folder === "string" && Array.isArray(item.apps);

/** Lee lo guardado sin confiar en su forma (puede venir de otra versión). */
export function parseSaved(raw: unknown): Saved {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): Saved => {
    if (typeof item === "string") return [item];
    if (isFolder(item)) {
      return [{ folder: item.folder, name: String(item.name ?? ""), apps: item.apps.filter((id) => typeof id === "string") }];
    }
    return [];
  });
}

/**
 * Las apps en el orden guardado, con sus carpetas. Las apps nuevas van al
 * final en orden alfabético, como en macOS; las desinstaladas desaparecen,
 * y una carpeta que queda con una sola app vuelve a ser esa app.
 */
export function arrange(apps: readonly AppEntry[], saved: Saved, locale: string): Tile[] {
  const byId = new Map(apps.map((app) => [app.id, app]));
  const placed = new Set<string>();
  const tiles: Tile[] = [];
  for (const item of saved) {
    if (typeof item === "string") {
      const app = byId.get(item);
      if (app && !placed.has(app.id)) {
        placed.add(app.id);
        tiles.push({ kind: "app", id: app.id, app });
      }
      continue;
    }
    const inside = item.apps
      .map((id) => byId.get(id))
      .filter((app): app is AppEntry => !!app && !placed.has(app.id));
    for (const app of inside) placed.add(app.id);
    if (inside.length >= 2) tiles.push({ kind: "folder", id: item.folder, name: item.name, apps: inside });
    else if (inside.length === 1) tiles.push({ kind: "app", id: inside[0].id, app: inside[0] });
  }
  const fresh = apps
    .filter((app) => !placed.has(app.id))
    .sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: "base" }));
  for (const app of fresh) tiles.push({ kind: "app", id: app.id, app });
  return tiles;
}

export function serialize(tiles: readonly Tile[]): Saved {
  return tiles.map((tile) =>
    tile.kind === "app" ? tile.id : { folder: tile.id, name: tile.name, apps: tile.apps.map((app) => app.id) },
  );
}

/** Todas las apps, también las de dentro de carpetas (para buscar). */
export function allApps(tiles: readonly Tile[]): AppEntry[] {
  return tiles.flatMap((tile) => (tile.kind === "app" ? [tile.app] : tile.apps));
}

/** Mueve la casilla `id` al lugar `index`. */
export function moveTile(tiles: readonly Tile[], id: string, index: number): Tile[] {
  const from = tiles.findIndex((tile) => tile.id === id);
  if (from < 0) return [...tiles];
  const to = Math.max(0, Math.min(tiles.length - 1, index));
  if (from === to) return [...tiles];
  const next = [...tiles];
  const [tile] = next.splice(from, 1);
  next.splice(to, 0, tile);
  return next;
}

/**
 * Suelta la app `dragged` sobre `target`: sobre otra app crea una carpeta
 * en el lugar de esta; sobre una carpeta, la suma al final.
 */
export function dropOnto(
  tiles: readonly Tile[],
  dragged: string,
  target: string,
  name: (apps: AppEntry[]) => string,
  newId: () => string,
): Tile[] {
  const moving = tiles.find((tile) => tile.id === dragged);
  const onto = tiles.find((tile) => tile.id === target);
  if (!moving || !onto || moving === onto || moving.kind !== "app") return [...tiles];
  return tiles
    .filter((tile) => tile.id !== dragged)
    .map((tile): Tile => {
      if (tile.id !== target) return tile;
      if (tile.kind === "folder") return { kind: "folder", id: tile.id, name: tile.name, apps: [...tile.apps, moving.app] };
      const apps = [tile.app, moving.app];
      return { kind: "folder", id: newId(), name: name(apps), apps };
    });
}

/** Saca una app de su carpeta y la deja en `index` (la carpeta se deshace si queda con una). */
export function takeOut(tiles: readonly Tile[], folder: string, app: string, index: number): Tile[] {
  const source = tiles.find((tile) => tile.id === folder);
  if (!source || source.kind !== "folder") return [...tiles];
  const leaving = source.apps.find((entry) => entry.id === app);
  if (!leaving) return [...tiles];
  const rest = source.apps.filter((entry) => entry.id !== app);
  const next = tiles.flatMap((tile): Tile[] => {
    if (tile.id !== folder) return [tile];
    if (rest.length >= 2) return [{ kind: "folder", id: source.id, name: source.name, apps: rest }];
    return rest.map((entry): Tile => ({ kind: "app", id: entry.id, app: entry }));
  });
  next.splice(Math.max(0, Math.min(next.length, index)), 0, { kind: "app", id: leaving.id, app: leaving });
  return next;
}

/** Reordena dentro de una carpeta. */
export function moveInFolder(tiles: readonly Tile[], folder: string, app: string, index: number): Tile[] {
  return tiles.map((tile) => {
    if (tile.id !== folder || tile.kind !== "folder") return tile;
    const from = tile.apps.findIndex((entry) => entry.id === app);
    if (from < 0) return tile;
    const apps = [...tile.apps];
    const [entry] = apps.splice(from, 1);
    apps.splice(Math.max(0, Math.min(apps.length, index)), 0, entry);
    return { kind: "folder", id: tile.id, name: tile.name, apps } satisfies Tile;
  });
}

export function rename(tiles: readonly Tile[], folder: string, name: string): Tile[] {
  return tiles.map((tile) => (tile.id === folder && tile.kind === "folder" ? { ...tile, name } : tile));
}

/* ------------------------------------------- nombre automático (macOS) */

export type FolderCategory = "games" | "productivity" | "development" | "internet" | "social" | "media" | "creativity" | "utilities";

const CATEGORY_WORDS: Record<FolderCategory, string[]> = {
  games: ["steam", "epic games", "riot", "valorant", "roblox", "minecraft", "xbox", "battle.net", "ubisoft", "ea app", "gog", "league of legends", "fortnite", "game"],
  productivity: ["word", "excel", "powerpoint", "outlook", "onenote", "access", "teams", "to do", "notion", "obsidian", "calendar", "calendario", "acrobat", "office", "libreoffice", "notas"],
  development: ["visual studio", "code", "terminal", "python", "node", "git", "powershell", "notepad++", "android studio", "intellij", "pycharm", "docker", "postman", "símbolo del sistema", "command prompt", "wsl"],
  internet: ["chrome", "edge", "firefox", "brave", "opera", "vivaldi", "safari", "tor browser"],
  social: ["discord", "telegram", "whatsapp", "slack", "zoom", "skype", "signal", "messenger"],
  media: ["spotify", "itunes", "vlc", "reproductor", "media player", "music", "música", "netflix", "obs", "camo", "grabadora", "fotos", "photos", "cámara", "camera"],
  creativity: ["photoshop", "illustrator", "premiere", "after effects", "blender", "gimp", "figma", "paint", "davinci", "canva", "audacity", "fl studio", "ableton"],
  utilities: ["configuración", "settings", "panel de control", "control panel", "administrador", "task manager", "seguridad", "security", "winrar", "7-zip", "malwarebytes", "explorador", "explorer", "calculadora", "calculator", "reloj", "clock", "recortes", "snipping", "nvidia", "amd", "realtek", "asus"],
};

/** La categoría que comparten más apps, como hace macOS al crear una carpeta. */
export function guessCategory(apps: readonly AppEntry[]): FolderCategory | null {
  const counts = new Map<FolderCategory, number>();
  for (const app of apps) {
    const name = app.name.toLowerCase();
    for (const [category, words] of Object.entries(CATEGORY_WORDS) as [FolderCategory, string[]][]) {
      if (words.some((word) => name.includes(word))) {
        counts.set(category, (counts.get(category) ?? 0) + 1);
        break;
      }
    }
  }
  let best: FolderCategory | null = null;
  let most = 0;
  for (const [category, count] of counts) {
    if (count > most) {
      best = category;
      most = count;
    }
  }
  return best;
}
