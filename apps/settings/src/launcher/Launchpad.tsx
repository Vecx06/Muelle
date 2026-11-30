import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AppEntry,
  appIconUrl,
  hideWindow,
  listApps,
  onBlur,
  onEvent,
  openItem,
  revealItem,
  showFallbackIcon,
  wallpaper,
} from "./api";
import { ContextMenu, type MenuState } from "./ContextMenu";
import {
  type Saved,
  type Tile,
  allApps,
  arrange,
  dropOnto,
  guessCategory,
  moveInFolder,
  moveTile,
  parseSaved,
  rename,
  serialize,
  takeOut,
} from "./launchpadModel";
import { rank } from "./search";
import type { LauncherTexts } from "./strings";
import { readUsage, recordUse } from "./usage";

const LAYOUT_KEY = "muelle.launchpad.layout";
/** Lo guardado por la primera versión (solo un orden de apps). */
const OLD_ORDER_KEY = "muelle.launchpad.order";
const CLOSE_MS = 220;
const LONG_PRESS_MS = 520;
const EDGE_FLIP_MS = 650;
/** Cuánto hay que quedarse sobre otra app para formar una carpeta. */
const MERGE_MS = 420;
/** Y entre dos íconos para que se aparten: así pasar por encima no desordena. */
const REORDER_MS = 260;
const FOLDER_COLUMNS = 4;

type Phase = "opening" | "open" | "closing" | "closed";

interface Geometry {
  width: number;
  height: number;
  columns: number;
  rows: number;
  perPage: number;
  side: number;
  top: number;
  cellWidth: number;
  cellHeight: number;
  icon: number;
}

function geometry(width: number, height: number): Geometry {
  const compact = width < 1100 || height < 700;
  const columns = compact ? 6 : 7;
  const rows = compact ? 4 : 5;
  const side = Math.round(width * (compact ? 0.07 : 0.115));
  const top = Math.round(Math.max(104, height * 0.13));
  // Abajo quedan los puntos de página y el dock, que sigue encima.
  const bottom = Math.round(Math.max(156, height * 0.18));
  const cellWidth = (width - side * 2) / columns;
  const cellHeight = (height - top - bottom) / rows;
  const icon = Math.round(Math.min(cellWidth * 0.54, cellHeight * 0.62, 124));
  return { width, height, columns, rows, perPage: columns * rows, side, top, cellWidth, cellHeight, icon };
}

function useViewport(): { width: number; height: number } {
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

function readLayout(): Saved {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY) ?? localStorage.getItem(OLD_ORDER_KEY) ?? "[]";
    return parseSaved(JSON.parse(raw));
  } catch {
    return [];
  }
}

function saveLayout(tiles: readonly Tile[]): Saved {
  const saved = serialize(tiles);
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(saved));
  } catch {
    // Sin almacenamiento solo se pierde el orden propio.
  }
  return saved;
}

interface Drag {
  id: string;
  /** Si viene de una carpeta abierta, cuál. */
  folder: string | null;
  pointer: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  moved: boolean;
}

interface Swipe {
  pointer: number;
  startX: number;
  dx: number;
  moved: boolean;
  time: number;
}

/** Dónde se detuvo el arrastre: sobre el centro de un ícono o en un hueco. */
interface Hover {
  kind: "merge" | "slot";
  target: string;
  index: number;
}

/** El ícono de una carpeta: hasta nueve apps en miniatura, como en macOS. */
function FolderIcon({ apps }: { apps: AppEntry[] }) {
  return (
    <div className="lp-folder-icon">
      {apps.slice(0, 9).map((app) => (
        <img key={app.id} src={appIconUrl(app.id, 64)} alt="" draggable={false} onError={showFallbackIcon} />
      ))}
    </div>
  );
}

export function Launchpad({ texts, locale }: { texts: LauncherTexts; locale: string }) {
  const viewport = useViewport();
  const g = useMemo(() => geometry(viewport.width, viewport.height), [viewport.width, viewport.height]);
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [saved, setSaved] = useState<Saved>(readLayout);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [phase, setPhase] = useState<Phase>("opening");
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [swipe, setSwipe] = useState<Swipe | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [merging, setMerging] = useState<string | null>(null);
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [bump, setBump] = useState<"left" | "right" | null>(null);
  const [selected, setSelected] = useState(-1);
  const [backdrop, setBackdrop] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [launching, setLaunching] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wheel = useRef({ sum: 0, until: 0 });
  const press = useRef<number | undefined>(undefined);
  const edgeFlip = useRef<{ side: number; since: number } | null>(null);
  const folderCount = useRef(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const latest = useRef<{ tiles: Tile[]; drag: Drag | null }>({ tiles: [], drag: null });

  const tiles = useMemo(() => arrange(apps, saved, locale), [apps, saved, locale]);
  const searching = query.trim().length > 0;
  const visible = useMemo<Tile[]>(() => {
    if (!searching) return tiles;
    return rank(allApps(tiles), query, (app) => app.name, (app) => app.id, readUsage()).map(
      (r): Tile => ({ kind: "app", id: r.item.id, app: r.item }),
    );
  }, [tiles, query, searching]);
  const pages = Math.max(1, Math.ceil(visible.length / g.perPage));
  const current = Math.min(page, pages - 1);
  const folder = openFolder ? tiles.find((tile) => tile.id === openFolder && tile.kind === "folder") : undefined;
  const folderTile = folder?.kind === "folder" ? folder : undefined;

  const commit = useCallback((next: Tile[]) => setSaved(saveLayout(next)), []);
  latest.current = { tiles, drag };

  // Quedarse quieto sobre un ícono forma una carpeta; en un hueco, reordena.
  useEffect(() => {
    if (!hover) return;
    const timer = window.setTimeout(
      () => {
        const { tiles: now, drag: dragging } = latest.current;
        if (!dragging?.moved) return;
        if (hover.kind === "merge") setMerging(hover.target);
        else commit(moveTile(now, dragging.id, hover.index));
      },
      hover.kind === "merge" ? MERGE_MS : REORDER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [hover, commit]);

  const refresh = useCallback(async () => {
    try {
      setApps(await listApps());
    } catch (error) {
      console.error("launchpad: apps", error);
    }
  }, []);

  const show = useCallback(() => {
    setQuery("");
    setPage(0);
    setEditing(false);
    setDrag(null);
    setHover(null);
    setMerging(null);
    setOpenFolder(null);
    setRenaming(false);
    setSelected(-1);
    setMenu(null);
    setLaunching(null);
    setPhase("opening");
    requestAnimationFrame(() => requestAnimationFrame(() => setPhase("open")));
    search.current?.focus();
    void refresh();
    void wallpaper().then((url) => url && setBackdrop(url));
  }, [refresh]);

  const close = useCallback(() => {
    if (phaseRef.current === "closing" || phaseRef.current === "closed") return;
    setPhase("closing");
    setMenu(null);
    window.setTimeout(() => {
      setPhase("closed");
      void hideWindow();
    }, CLOSE_MS);
  }, []);

  useEffect(() => {
    show();
    const subscriptions = [onEvent("show", show), onEvent("close", () => close()), onBlur(() => close())];
    return () => {
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
    };
  }, [show, close]);

  useEffect(() => {
    if (page > pages - 1) setPage(pages - 1);
  }, [page, pages]);

  useEffect(() => {
    setSelected(searching ? 0 : -1);
    setPage(0);
  }, [query, searching]);

  const launch = useCallback(
    (app: AppEntry, asAdmin = false) => {
      recordUse(app.id);
      setLaunching(app.id);
      void openItem(app.id, asAdmin);
      close();
    },
    [close],
  );

  /** Pasa de página; en los extremos, un rebote elástico como en macOS. */
  const goTo = useCallback(
    (next: number) => {
      if (next < 0 || next > pages - 1) {
        setBump(next < 0 ? "left" : "right");
        window.setTimeout(() => setBump(null), 260);
        return;
      }
      setPage(next);
    },
    [pages],
  );

  const folderName = useCallback(
    (members: AppEntry[]) => {
      const category = guessCategory(members);
      return category ? texts.categories[category] : texts.folder;
    },
    [texts],
  );

  /* ------------------------------------------------------------- teclado */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (phaseRef.current !== "open" && phaseRef.current !== "opening") return;
      if (renaming) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (menu) setMenu(null);
        else if (openFolder) setOpenFolder(null);
        else if (editing) setEditing(false);
        else if (query) setQuery("");
        else close();
        return;
      }
      if (openFolder) return;
      const base = current * g.perPage;
      const index = selected;
      const move = (to: number) => {
        const clamped = Math.max(0, Math.min(visible.length - 1, to));
        setSelected(clamped);
        const target = Math.floor(clamped / g.perPage);
        if (target !== current) setPage(target);
      };
      switch (event.key) {
        case "ArrowRight":
          event.preventDefault();
          move(index < 0 ? base : index + 1);
          break;
        case "ArrowLeft":
          event.preventDefault();
          move(index < 0 ? base : index - 1);
          break;
        case "ArrowDown":
          event.preventDefault();
          move(index < 0 ? base : index + g.columns);
          break;
        case "ArrowUp":
          event.preventDefault();
          move(index < 0 ? base : index - g.columns);
          break;
        case "PageDown":
          event.preventDefault();
          goTo(current + 1);
          break;
        case "PageUp":
          event.preventDefault();
          goTo(current - 1);
          break;
        case "Enter": {
          event.preventDefault();
          const target = index >= 0 ? visible[index] : searching ? visible[base] : undefined;
          if (target?.kind === "app") launch(target.app, event.ctrlKey && event.shiftKey);
          else if (target?.kind === "folder") setOpenFolder(target.id);
          break;
        }
        default:
          if (event.key.length === 1 && !event.ctrlKey && !event.altKey && document.activeElement !== search.current) {
            search.current?.focus();
          }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, current, editing, g.columns, g.perPage, goTo, launch, menu, openFolder, query, renaming, searching, selected, visible]);

  /* --------------------------------------------------------------- rueda */

  const onWheel = (event: React.WheelEvent) => {
    if (menu || openFolder) return;
    const now = performance.now();
    if (now < wheel.current.until) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    wheel.current.sum += delta;
    if (Math.abs(wheel.current.sum) >= 40) {
      goTo(current + Math.sign(wheel.current.sum));
      wheel.current = { sum: 0, until: now + 380 };
    }
  };

  /* ------------------------------------------- deslizar entre páginas */

  const finishSwipe = (active: Swipe) => {
    const elapsed = Math.max(1, performance.now() - active.time);
    const fast = Math.abs(active.dx) / elapsed > 0.5;
    if (active.moved && (Math.abs(active.dx) > g.width * 0.15 || fast)) goTo(current - Math.sign(active.dx));
    setSwipe(null);
  };

  const onBackgroundDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    setMenu(null);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    setSwipe({ pointer: event.pointerId, startX: event.clientX, dx: 0, moved: false, time: performance.now() });
  };

  const onBackgroundMove = (event: ReactPointerEvent) => {
    if (!swipe || swipe.pointer !== event.pointerId) return;
    const dx = event.clientX - swipe.startX;
    setSwipe({ ...swipe, dx, moved: swipe.moved || Math.abs(dx) > 6 });
  };

  const onBackgroundUp = (event: ReactPointerEvent) => {
    if (!swipe || swipe.pointer !== event.pointerId) return;
    if (!swipe.moved) {
      setSwipe(null);
      if (editing) setEditing(false);
      else close();
      return;
    }
    finishSwipe(swipe);
  };

  /* ----------------------------------------------- ordenar arrastrando */

  /** La casilla bajo el puntero y si está sobre el centro de su ícono. */
  const cellAt = (x: number, y: number) => {
    const column = Math.max(0, Math.min(g.columns - 1, Math.floor((x - g.side) / g.cellWidth)));
    const row = Math.max(0, Math.min(g.rows - 1, Math.floor((y - g.top) / g.cellHeight)));
    const index = current * g.perPage + row * g.columns + column;
    const centerX = g.side + (column + 0.5) * g.cellWidth;
    const centerY = g.top + row * g.cellHeight + g.cellHeight / 2 - 10;
    const onIcon = Math.hypot(x - centerX, y - centerY) < g.icon * 0.5;
    return { index, onIcon };
  };

  const startDrag = (event: ReactPointerEvent, id: string, fromFolder: string | null) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    setDrag({
      id,
      folder: fromFolder,
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
    });
  };

  const onTileDown = (event: ReactPointerEvent, tile: Tile) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    setMenu(null);
    startDrag(event, tile.id, null);
    if (!editing && !searching) {
      window.clearTimeout(press.current);
      press.current = window.setTimeout(() => setEditing(true), LONG_PRESS_MS);
    }
  };

  const onTileMove = (event: ReactPointerEvent) => {
    if (swipe && swipe.pointer === event.pointerId) {
      setSwipe({ ...swipe, dx: event.clientX - swipe.startX });
      return;
    }
    if (!drag || drag.pointer !== event.pointerId) return;
    const moved = drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 5;
    if (moved && !editing && !drag.folder) {
      // Mover antes de la pulsación larga desliza la página, como en macOS.
      window.clearTimeout(press.current);
      setSwipe({ pointer: event.pointerId, startX: drag.startX, dx: event.clientX - drag.startX, moved: true, time: performance.now() });
      setDrag(null);
      return;
    }
    const next = { ...drag, x: event.clientX, y: event.clientY, moved };
    setDrag(next);
    if (!moved) return;

    // Desde una carpeta: reordena dentro; al salir del panel, vuelve a la cuadrícula.
    if (drag.folder) {
      const box = panel.current?.getBoundingClientRect();
      const inside =
        box && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      if (inside) {
        const items = panel.current?.querySelectorAll<HTMLElement>(".lp-folder-app") ?? [];
        let best = -1;
        let distance = Infinity;
        items.forEach((item, index) => {
          const r = item.getBoundingClientRect();
          const d = Math.hypot(event.clientX - (r.left + r.width / 2), event.clientY - (r.top + r.height / 2));
          if (d < distance) {
            distance = d;
            best = index;
          }
        });
        if (best >= 0) commit(moveInFolder(tiles, drag.folder, drag.id, best));
        return;
      }
      const { index } = cellAt(event.clientX, event.clientY);
      commit(takeOut(tiles, drag.folder, drag.id, index));
      setOpenFolder(null);
      setEditing(true);
      setDrag({ ...next, folder: null });
      return;
    }

    if (!editing) return;
    const edge = event.clientX < g.width * 0.05 ? -1 : event.clientX > g.width * 0.95 ? 1 : 0;
    const now = performance.now();
    if (edge === 0) edgeFlip.current = null;
    else if (!edgeFlip.current || edgeFlip.current.side !== edge) edgeFlip.current = { side: edge, since: now };
    else if (now - edgeFlip.current.since > EDGE_FLIP_MS) {
      edgeFlip.current = { side: edge, since: now };
      const target = current + edge;
      if (target >= 0 && target <= pages) setPage(target);
      return;
    }
    const { index, onIcon } = cellAt(event.clientX, event.clientY);
    const under = visible[index];
    const dragged = tiles.find((tile) => tile.id === drag.id);
    // Sobre el centro de otro ícono: tras un momento, se formará una carpeta.
    if (onIcon && under && under.id !== drag.id && dragged?.kind === "app" && !searching) {
      if (hover?.kind !== "merge" || hover.target !== under.id) {
        setMerging(null);
        setHover({ kind: "merge", target: under.id, index });
      }
      return;
    }
    setMerging(null);
    if (under?.id === drag.id) {
      setHover(null);
      return;
    }
    if (hover?.kind !== "slot" || hover.index !== index) setHover({ kind: "slot", target: `slot:${index}`, index });
  };

  const onTileUp = (event: ReactPointerEvent, tile: Tile | null) => {
    event.stopPropagation();
    window.clearTimeout(press.current);
    if (swipe && swipe.pointer === event.pointerId) {
      finishSwipe(swipe);
      return;
    }
    if (!drag) return;
    const wasDrag = drag.moved;
    const dragging = drag;
    setDrag(null);
    setHover(null);
    edgeFlip.current = null;
    if (merging && wasDrag) {
      commit(dropOnto(tiles, dragging.id, merging, folderName, () => `folder-${Date.now()}-${++folderCount.current}`));
      setMerging(null);
      return;
    }
    setMerging(null);
    if (wasDrag || !tile) return;
    if (tile.kind === "folder") {
      setOpenFolder(tile.id);
      setRenaming(false);
    } else if (!editing) launch(tile.app);
  };

  const onContext = (event: React.MouseEvent, app: AppEntry) => {
    event.preventDefault();
    event.stopPropagation();
    window.clearTimeout(press.current);
    setDrag(null);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: texts.open, action: () => launch(app) },
        { label: texts.openAsAdmin, action: () => launch(app, true) },
        { label: texts.reveal, action: () => void revealItem(app.id) },
      ],
    });
  };

  /* -------------------------------------------------------------- dibujo */

  const rubber = swipe?.moved
    ? (current === 0 && swipe.dx > 0) || (current === pages - 1 && swipe.dx < 0)
      ? swipe.dx * 0.32
      : swipe.dx
    : 0;
  const trackOffset = -current * g.width + rubber;
  const style = {
    "--icon": `${g.icon}px`,
    "--cell-w": `${g.cellWidth}px`,
    "--cell-h": `${g.cellHeight}px`,
  } as CSSProperties;

  const tileAt = (tile: Tile, index: number) => {
    const pageIndex = Math.floor(index / g.perPage);
    const slot = index % g.perPage;
    const left = pageIndex * g.width + g.side + (slot % g.columns) * g.cellWidth;
    const top = g.top + Math.floor(slot / g.columns) * g.cellHeight;
    const lifted = drag?.moved && editing && !drag.folder && drag.id === tile.id;
    const classes = [
      "lp-app",
      tile.kind === "folder" ? "lp-is-folder" : "",
      selected === index ? "lp-selected" : "",
      lifted ? "lp-lifted" : "",
      merging === tile.id ? "lp-merge-target" : "",
      launching === tile.id ? "lp-launching" : "",
      openFolder === tile.id ? "lp-folder-open" : "",
    ].join(" ");
    const position: CSSProperties = lifted
      ? { transform: `translate3d(${drag.x - drag.offsetX + current * g.width}px, ${drag.y - drag.offsetY}px, 0)` }
      : { transform: `translate3d(${left}px, ${top}px, 0)`, animationDelay: `${-(index % 7) * 53}ms` };
    return (
      <div
        key={tile.id}
        className={classes}
        style={position}
        onPointerDown={(event) => onTileDown(event, tile)}
        onPointerMove={onTileMove}
        onPointerUp={(event) => onTileUp(event, tile)}
        onPointerCancel={() => setDrag(null)}
        onContextMenu={(event) => (tile.kind === "app" ? onContext(event, tile.app) : event.preventDefault())}
        aria-label={tile.kind === "app" ? tile.app.name : tile.name}
      >
        <div className="lp-wiggle">
          {tile.kind === "app" ? (
            <img src={appIconUrl(tile.app.id, 256)} alt="" draggable={false} loading="lazy" decoding="async" onError={showFallbackIcon} />
          ) : (
            <FolderIcon apps={tile.apps} />
          )}
        </div>
        <span>{tile.kind === "app" ? tile.app.name : tile.name}</span>
      </div>
    );
  };

  const draggedFromFolder = drag?.folder && drag.moved ? folderTile?.apps.find((app) => app.id === drag.id) : undefined;

  return (
    <div
      className={`lp lp-${phase}${editing ? " lp-editing" : ""}${openFolder ? " lp-with-folder" : ""}${bump ? ` lp-bump-${bump}` : ""}`}
      style={style}
      onWheel={onWheel}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="lp-backdrop" style={backdrop ? { backgroundImage: `url(${backdrop})` } : undefined} />
      <div className="lp-dim" />
      <div className="lp-search">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="6.8" cy="6.8" r="4.6" />
          <path d="M10.3 10.3 14 14" />
        </svg>
        <input
          ref={search}
          value={query}
          placeholder={texts.search}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={texts.search}
        />
      </div>
      {editing && !openFolder && (
        <button className="lp-done" onClick={() => setEditing(false)}>
          {texts.editDone}
        </button>
      )}
      <div
        className="lp-stage"
        onPointerDown={onBackgroundDown}
        onPointerMove={onBackgroundMove}
        onPointerUp={onBackgroundUp}
        onPointerCancel={() => setSwipe(null)}
      >
        <div className={`lp-track${swipe?.moved ? " lp-track-dragging" : ""}`} style={{ transform: `translate3d(${trackOffset}px,0,0)` }}>
          {visible.map(tileAt)}
          {visible.length === 0 && <div className="lp-empty">{texts.noResults}</div>}
        </div>
      </div>
      {pages > 1 && (
        <div className="lp-dots" role="tablist">
          {Array.from({ length: pages }, (_, index) => (
            <button
              key={index}
              role="tab"
              aria-selected={index === current}
              className={index === current ? "lp-dot lp-dot-on" : "lp-dot"}
              onClick={() => goTo(index)}
              aria-label={`${index + 1}`}
            />
          ))}
        </div>
      )}
      {folderTile && (
        <div className="lp-folder-layer" onPointerDown={() => setOpenFolder(null)}>
          <div
            ref={panel}
            className="lp-folder-panel"
            style={{ "--folder-columns": Math.min(FOLDER_COLUMNS, Math.max(3, folderTile.apps.length)) } as CSSProperties}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {renaming ? (
              <input
                className="lp-folder-name lp-folder-name-edit"
                defaultValue={folderTile.name}
                autoFocus
                spellCheck={false}
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => {
                  const name = event.currentTarget.value.trim();
                  if (name) commit(rename(tiles, folderTile.id, name));
                  setRenaming(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                  if (event.key === "Escape") setRenaming(false);
                }}
              />
            ) : (
              <button className="lp-folder-name" onClick={() => setRenaming(true)}>
                {folderTile.name}
              </button>
            )}
            <div className="lp-folder-grid">
              {folderTile.apps.map((app) => (
                <div
                  key={app.id}
                  className={`lp-folder-app${drag?.moved && drag.id === app.id ? " lp-folder-app-dragging" : ""}`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    if (event.button === 0) startDrag(event, app.id, folderTile.id);
                  }}
                  onPointerMove={onTileMove}
                  onPointerUp={(event) => {
                    event.stopPropagation();
                    const wasDrag = drag?.moved;
                    setDrag(null);
                    if (!wasDrag) launch(app);
                  }}
                  onContextMenu={(event) => onContext(event, app)}
                  aria-label={app.name}
                >
                  <img src={appIconUrl(app.id, 256)} alt="" draggable={false} onError={showFallbackIcon} />
                  <span>{app.name}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {draggedFromFolder && drag && (
        <div className="lp-app lp-lifted lp-floating" style={{ transform: `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0)` }}>
          <div className="lp-wiggle">
            <img src={appIconUrl(draggedFromFolder.id, 256)} alt="" draggable={false} />
          </div>
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
