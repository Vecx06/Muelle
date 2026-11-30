/**
 * Puente entre Launchpad / Spotlight / Pilas y el proceso de Ajustes en Rust.
 * Fuera de Tauri (vite dev en un navegador) usa datos de ejemplo, para poder
 * diseñar y probar la interfaz sin Windows.
 */
import type { DockEdge, StackPreference } from "./stackLayout";

export interface AppEntry {
  /** Identificador de Muelle: `shell:AppsFolder\<AppUserModelID>` o una ruta. */
  id: string;
  name: string;
}

export interface FileEntry {
  path: string;
  name: string;
  /** Carpeta que la contiene, para mostrarla en gris. */
  folder: string;
  isFolder: boolean;
  /** Milisegundos desde 1970. */
  modified: number;
  /** Bytes; 0 en las carpetas. */
  size: number;
}

export interface StackRequest {
  path: string;
  name: string;
  /** Centro del ícono de la pila, en píxeles CSS de la ventana de la pila. */
  x: number;
  y: number;
  edge: DockEdge;
  view: StackPreference;
}

export interface LauncherPreferences {
  language: string;
  stackView: StackPreference;
}

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Unlisten = () => void;

interface TauriBridge {
  invoke: Invoke;
  listen: <T>(event: string, handler: (payload: T) => void) => Promise<Unlisten>;
  iconUrl: (key: string) => string;
  hide: () => Promise<void>;
  setSize: (width: number, height: number) => Promise<void>;
  onBlur: (handler: () => void) => Promise<Unlisten>;
}

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let bridge: Promise<TauriBridge> | null = null;

function tauri(): Promise<TauriBridge> {
  bridge ??= (async () => {
    const core = await import("@tauri-apps/api/core");
    const win = await import("@tauri-apps/api/window");
    const dpi = await import("@tauri-apps/api/dpi");
    const current = win.getCurrentWindow();
    return {
      invoke: core.invoke,
      listen: async (name, handler) => current.listen(name, (e) => handler(e.payload as never)),
      iconUrl: (key) => core.convertFileSrc(key, "icon"),
      hide: () => current.hide(),
      setSize: (width, height) => current.setSize(new dpi.LogicalSize(width, height)),
      onBlur: (handler) =>
        current.onFocusChanged(({ payload: focused }) => {
          if (!focused) handler();
        }),
    } satisfies TauriBridge;
  })();
  return bridge;
}

/* ------------------------------------------------------------------ íconos */

const iconUrls = new Map<string, string>();

/** URL del ícono de una app (`shell:AppsFolder\…`, programa o acceso directo). */
export function appIconUrl(id: string, size = 128): string {
  return iconUrl(`app/${size}/${id}`, id);
}

/** URL de la miniatura de un archivo o el ícono de una carpeta. */
export function fileIconUrl(path: string, size = 128): string {
  return iconUrl(`file/${size}/${path}`, path);
}

function iconUrl(key: string, seed: string): string {
  let url = iconUrls.get(key);
  if (!url) {
    url = inTauri && syncBridge ? syncBridge.iconUrl(key) : mockIcon(seed);
    iconUrls.set(key, url);
  }
  return url;
}

const FALLBACK_ICON = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9aa0aa"/><stop offset="1" stop-color="#6b7079"/></linearGradient></defs><rect x="8" y="8" width="84" height="84" rx="19" fill="url(#g)"/><rect x="30" y="26" width="40" height="48" rx="5" fill="#fff" opacity=".92"/><path d="M38 40h24M38 50h24M38 60h16" stroke="#6b7079" stroke-width="4" stroke-linecap="round"/></svg>',
)}`;

/** Si Windows no da un ícono, uno genérico en su lugar (una sola vez). */
export function showFallbackIcon(event: { currentTarget: HTMLImageElement }): void {
  const image = event.currentTarget;
  if (image.dataset.fallback) return;
  image.dataset.fallback = "1";
  image.src = FALLBACK_ICON;
}

let syncBridge: TauriBridge | null = null;

/** Debe esperarse antes de pintar: deja listo el puente para las URLs de íconos. */
export async function ready(): Promise<void> {
  if (inTauri) syncBridge = await tauri();
}

/* --------------------------------------------------------------- comandos */

export async function listApps(): Promise<AppEntry[]> {
  if (!inTauri) return MOCK_APPS;
  return (await tauri()).invoke<AppEntry[]>("launcher_apps");
}

export async function openItem(id: string, asAdmin = false): Promise<void> {
  if (!inTauri) {
    console.info("abrir", id, asAdmin ? "(admin)" : "");
    return;
  }
  await (await tauri()).invoke("launcher_open", { id, asAdmin });
}

export async function revealItem(path: string): Promise<void> {
  if (!inTauri) {
    console.info("mostrar en carpeta", path);
    return;
  }
  await (await tauri()).invoke("launcher_reveal", { path });
}

export async function searchFiles(query: string): Promise<FileEntry[]> {
  if (!inTauri) return mockFiles(query);
  return (await tauri()).invoke<FileEntry[]>("launcher_search_files", { query });
}

export async function stackItems(path: string): Promise<FileEntry[]> {
  if (!inTauri) return MOCK_DOWNLOADS;
  return (await tauri()).invoke<FileEntry[]>("launcher_stack_items", { path });
}

export async function preferences(): Promise<LauncherPreferences> {
  if (!inTauri) return { language: navigator.language, stackView: "auto" };
  return (await tauri()).invoke<LauncherPreferences>("launcher_preferences");
}

export async function wallpaper(): Promise<string | null> {
  if (!inTauri) return null;
  return (await tauri()).invoke<string | null>("wallpaper_preview");
}

export async function openWeb(query: string): Promise<void> {
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  if (!inTauri) {
    window.open(url, "_blank");
    return;
  }
  await (await tauri()).invoke("launcher_open", { id: url, asAdmin: false });
}

/** Lo que esta ventana debía mostrar si se pidió antes de que escuchara. */
export async function takePending<T>(): Promise<T | null> {
  if (!inTauri) return null;
  return (await tauri()).invoke<T | null>("launcher_take_pending");
}

/* ---------------------------------------------------------------- ventana */

export async function hideWindow(): Promise<void> {
  if (!inTauri) return;
  await (await tauri()).hide();
}

export async function resizeWindow(width: number, height: number): Promise<void> {
  if (!inTauri) return;
  await (await tauri()).setSize(width, height);
}

export async function onBlur(handler: () => void): Promise<Unlisten> {
  if (!inTauri) return () => {};
  return (await tauri()).onBlur(handler);
}

/** Eventos que manda Rust al mostrar la ventana: "show" y "stack". */
export async function onEvent<T>(name: string, handler: (payload: T) => void): Promise<Unlisten> {
  if (!inTauri) return () => {};
  return (await tauri()).listen<T>(name, handler);
}

/* ------------------------------------------------------- datos de ejemplo */

const PALETTE = ["#ff5f57", "#febc2e", "#28c840", "#0a84ff", "#bf5af2", "#ff375f", "#64d2ff", "#ff9f0a", "#30d158", "#5e5ce6"];

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}

function mockIcon(seed: string): string {
  const name = seed.split(/[\\/]/).pop() ?? seed;
  const h = hash(seed);
  const a = PALETTE[h % PALETTE.length];
  const b = PALETTE[(h >>> 4) % PALETTE.length];
  const letter = (name.replace(/^shell:AppsFolder/, "").match(/[A-Za-zÀ-ÿ0-9]/)?.[0] ?? "?").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect x="6" y="6" width="88" height="88" rx="20" fill="url(#g)"/><text x="50" y="66" font-family="Segoe UI, sans-serif" font-size="46" font-weight="600" fill="white" text-anchor="middle">${letter}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const MOCK_NAMES = [
  "Google Chrome", "Discord", "Spotify", "Visual Studio Code", "Steam", "Calculadora", "Calendario",
  "Configuración", "Explorador de archivos", "Fotos", "Paint", "Bloc de notas", "Notepad++", "Terminal",
  "Microsoft Edge", "Word", "Excel", "PowerPoint", "OneNote", "Outlook", "Telegram", "WinRAR", "Roblox",
  "VALORANT", "Epic Games Launcher", "Cliente de Riot", "NVIDIA App", "Python 3.13", "Node.js", "Brave",
  "Malwarebytes", "Reloj", "Cámara", "Grabadora de sonido", "Herramienta Recortes", "Microsoft Store",
  "Microsoft To Do", "Notas rápidas", "Reproductor multimedia", "Mapa de caracteres", "Administrador de tareas",
  "Panel de control", "Power Automate", "Camo Studio", "Sideloadly", "iTunes", "GP-200", "Seguridad de Windows",
];

const MOCK_APPS: AppEntry[] = MOCK_NAMES.map((name) => ({ id: `shell:AppsFolder\\${name}`, name }));

const now = Date.now();
const MOCK_DOWNLOADS: FileEntry[] = [
  "Muelle-Setup.exe", "MAT061_Guía 8.pdf", "taller_progra_inf129.html", "2.000 PRESETS VALETON GP-200.rar",
  "Custom0_7_5_NAM_0.bin", "Repaso Control 3 - MAT061.zip", "wallpaper-majoras-mask.jpg", "ToneCircuit",
].map((name, index) => ({
  path: `C:\\Users\\victo\\Downloads\\${name}`,
  name,
  folder: "Descargas",
  isFolder: !name.includes("."),
  modified: now - index * 3_600_000,
  size: name.includes(".") ? 48_000 * (index + 1) ** 3 : 0,
}));

function mockFiles(query: string): FileEntry[] {
  const q = query.toLowerCase();
  return MOCK_DOWNLOADS.filter((file) => file.name.toLowerCase().includes(q));
}
