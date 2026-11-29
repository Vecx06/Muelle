import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AppEntry, appIconUrl, showFallbackIcon, hideWindow, listApps, onBlur, onEvent, openItem, revealItem, wallpaper } from "./api";
import { rank } from "./search";
import type { LauncherTexts } from "./strings";
import { ContextMenu, type MenuState } from "./ContextMenu";
import { recordUse, readUsage } from "./usage";

const ORDER_KEY = "muelle.launchpad.order";
const COLUMNS = 7;
const ROWS = 5;
/** Lo que tarda en cambiar de página o en abrirse; igual que en CSS. */
const PAGE_MS = 420;
const CLOSE_MS = 190;
const LONG_PRESS_MS = 520;
const EDGE_FLIP_MS = 650;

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
  const columns = compact ? 6 : COLUMNS;
  const rows = compact ? 4 : ROWS;
  const side = Math.round(width * (compact ? 0.06 : 0.1));
  const top = Math.round(Math.max(96, height * 0.12));
  // Abajo quedan los puntos de página y el dock, que sigue visible encima.
  const bottom = Math.round(Math.max(150, height * 0.17));
  const cellWidth = (width - side * 2) / columns;
  const cellHeight = (height - top - bottom) / rows;
  const icon = Math.round(Math.min(cellWidth * 0.56, cellHeight * 0.64, 128));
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

function readOrder(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function saveOrder(order: readonly string[]): void {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  } catch {
    // Sin almacenamiento solo se pierde el orden propio.
  }
}

/**
 * El orden guardado, con las apps nuevas al final (como en macOS) en orden
 * alfabético, y sin las que se desinstalaron.
 */
export function arrange(apps: readonly AppEntry[], saved: readonly string[], locale: string): AppEntry[] {
  const byId = new Map(apps.map((app) => [app.id, app]));
  const placed = saved.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  const seen = new Set(placed.map((app) => app.id));
  const fresh = apps
    .filter((app) => !seen.has(app.id))
    .sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: "base" }));
  return [...placed, ...fresh];
}

interface Drag {
  id: string;
  pointer: number;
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

export function Launchpad({ texts, locale }: { texts: LauncherTexts; locale: string }) {
  const viewport = useViewport();
  const g = useMemo(() => geometry(viewport.width, viewport.height), [viewport.width, viewport.height]);
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [order, setOrder] = useState<string[]>(readOrder);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [phase, setPhase] = useState<Phase>("opening");
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [swipe, setSwipe] = useState<Swipe | null>(null);
  const [selected, setSelected] = useState(-1);
  const [backdrop, setBackdrop] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [launching, setLaunching] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const wheel = useRef({ sum: 0, until: 0 });
  const press = useRef<number | undefined>(undefined);
  const edgeFlip = useRef<{ side: number; since: number } | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const arranged = useMemo(() => arrange(apps, order, locale), [apps, order, locale]);
  const visible = useMemo(() => {
    if (!query.trim()) return arranged;
    return rank(arranged, query, (app) => app.name, (app) => app.id, readUsage()).map((r) => r.item);
  }, [arranged, query]);
  const pages = Math.max(1, Math.ceil(visible.length / g.perPage));
  const current = Math.min(page, pages - 1);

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

  // Mantiene la página dentro del rango cuando cambia la lista.
  useEffect(() => {
    if (page > pages - 1) setPage(pages - 1);
  }, [page, pages]);

  const launch = useCallback(
    (app: AppEntry, asAdmin = false) => {
      recordUse(app.id);
      setLaunching(app.id);
      void openItem(app.id, asAdmin);
      close();
    },
    [close],
  );

  const goTo = useCallback(
    (next: number) => setPage(Math.max(0, Math.min(pages - 1, next))),
    [pages],
  );

  /* ------------------------------------------------------------- teclado */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (phaseRef.current !== "open" && phaseRef.current !== "opening") return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (menu) setMenu(null);
        else if (editing) setEditing(false);
        else if (query) setQuery("");
        else close();
        return;
      }
      const onPage = visible.slice(current * g.perPage, (current + 1) * g.perPage);
      const base = current * g.perPage;
      const index = selected >= 0 ? selected : -1;
      const move = (to: number) => {
        const clamped = Math.max(0, Math.min(visible.length - 1, to));
        setSelected(clamped);
        const target = Math.floor(clamped / g.perPage);
        if (target !== current) goTo(target);
      };
      switch (event.key) {
        case "ArrowRight":
          event.preventDefault();
          if (index < 0) move(base);
          else move(index + 1);
          break;
        case "ArrowLeft":
          event.preventDefault();
          if (index < 0) move(base);
          else move(index - 1);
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
          const target = index >= 0 ? visible[index] : query.trim() ? onPage[0] : undefined;
          if (target) launch(target, event.ctrlKey && event.shiftKey);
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
  }, [close, current, editing, g.columns, g.perPage, goTo, launch, menu, query, selected, visible]);

  // Al escribir, la selección vuelve al primer resultado.
  useEffect(() => {
    setSelected(query.trim() ? 0 : -1);
    setPage(0);
  }, [query]);

  /* --------------------------------------------------------------- rueda */

  const onWheel = (event: React.WheelEvent) => {
    if (menu) return;
    const now = performance.now();
    if (now < wheel.current.until) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    wheel.current.sum += delta;
    if (Math.abs(wheel.current.sum) >= 40) {
      goTo(current + Math.sign(wheel.current.sum));
      wheel.current = { sum: 0, until: now + PAGE_MS };
    }
  };

  /* ------------------------------------------- deslizar entre páginas */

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

  /** Suelta un deslizamiento: cambia de página si fue largo o rápido. */
  const finishSwipe = (active: Swipe) => {
    const elapsed = Math.max(1, performance.now() - active.time);
    const fast = Math.abs(active.dx) / elapsed > 0.5;
    if (active.moved && (Math.abs(active.dx) > g.width * 0.15 || fast)) goTo(current - Math.sign(active.dx));
    setSwipe(null);
  };

  const onBackgroundUp = (event: ReactPointerEvent) => {
    if (!swipe || swipe.pointer !== event.pointerId) return;
    if (!swipe.moved) {
      // Un clic en el fondo cierra, como en macOS (o sale de la edición).
      setSwipe(null);
      if (editing) setEditing(false);
      else close();
      return;
    }
    finishSwipe(swipe);
  };

  /* ----------------------------------------------- ordenar arrastrando */

  const cellAt = (x: number, y: number): number => {
    const column = Math.max(0, Math.min(g.columns - 1, Math.floor((x - g.side) / g.cellWidth)));
    const row = Math.max(0, Math.min(g.rows - 1, Math.floor((y - g.top) / g.cellHeight)));
    return current * g.perPage + row * g.columns + column;
  };

  const moveTo = (id: string, index: number) => {
    const ids = arranged.map((app) => app.id);
    const from = ids.indexOf(id);
    const to = Math.max(0, Math.min(ids.length - 1, index));
    if (from < 0 || from === to) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    setOrder(ids);
    saveOrder(ids);
  };

  const onIconDown = (event: ReactPointerEvent, app: AppEntry) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    setMenu(null);
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const start: Drag = {
      id: app.id,
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      moved: false,
    };
    setDrag(start);
    if (!editing && !query) {
      window.clearTimeout(press.current);
      press.current = window.setTimeout(() => setEditing(true), LONG_PRESS_MS);
    }
  };

  const onIconMove = (event: ReactPointerEvent) => {
    if (swipe && swipe.pointer === event.pointerId) {
      setSwipe({ ...swipe, dx: event.clientX - swipe.startX });
      return;
    }
    if (!drag || drag.pointer !== event.pointerId) return;
    const moved = drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5;
    if (moved && !editing) {
      // Mover antes de la pulsación larga desliza la página, como en macOS.
      window.clearTimeout(press.current);
      setSwipe({ pointer: event.pointerId, startX: drag.x, dx: event.clientX - drag.x, moved: true, time: performance.now() });
      setDrag(null);
      return;
    }
    setDrag({ ...drag, x: event.clientX, y: event.clientY, moved });
    if (!editing || !moved) return;
    // Cerca del borde, la página cambia tras un momento.
    const edge = event.clientX < g.width * 0.05 ? -1 : event.clientX > g.width * 0.95 ? 1 : 0;
    const now = performance.now();
    if (edge === 0) edgeFlip.current = null;
    else if (!edgeFlip.current || edgeFlip.current.side !== edge) edgeFlip.current = { side: edge, since: now };
    else if (now - edgeFlip.current.since > EDGE_FLIP_MS) {
      edgeFlip.current = { side: edge, since: now };
      const next = current + edge;
      if (next >= 0 && next <= pages) {
        setPage(next);
        return;
      }
    }
    moveTo(drag.id, cellAt(event.clientX, event.clientY));
  };

  const onIconUp = (event: ReactPointerEvent, app: AppEntry) => {
    event.stopPropagation();
    window.clearTimeout(press.current);
    if (swipe && swipe.pointer === event.pointerId) {
      finishSwipe(swipe);
      return;
    }
    if (!drag) return;
    const wasDrag = drag.moved;
    setDrag(null);
    edgeFlip.current = null;
    if (!wasDrag && !editing) launch(app);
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

  const trackOffset = -current * g.width + (swipe?.moved ? swipe.dx : 0);
  const style = {
    "--icon": `${g.icon}px`,
    "--cell-w": `${g.cellWidth}px`,
    "--cell-h": `${g.cellHeight}px`,
    "--page-ms": `${PAGE_MS}ms`,
  } as CSSProperties;

  return (
    <div
      className={`lp lp-${phase}${editing ? " lp-editing" : ""}`}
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
      {editing && (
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
        <div
          className={`lp-track${swipe?.moved ? " lp-track-dragging" : ""}`}
          style={{ transform: `translate3d(${trackOffset}px,0,0)` }}
        >
          {visible.map((app, index) => {
            const pageIndex = Math.floor(index / g.perPage);
            const slot = index % g.perPage;
            const column = slot % g.columns;
            const row = Math.floor(slot / g.columns);
            const left = pageIndex * g.width + g.side + column * g.cellWidth;
            const top = g.top + row * g.cellHeight;
            const dragging = drag?.moved && editing && drag.id === app.id;
            const classes = [
              "lp-app",
              selected === index ? "lp-selected" : "",
              dragging ? "lp-lifted" : "",
              launching === app.id ? "lp-launching" : "",
            ].join(" ");
            const position: CSSProperties = dragging
              ? {
                  transform: `translate3d(${drag.x - drag.offsetX + current * g.width}px, ${drag.y - drag.offsetY}px, 0)`,
                  animationDelay: "0ms",
                }
              : { transform: `translate3d(${left}px, ${top}px, 0)`, animationDelay: `${-(index % 7) * 53}ms` };
            return (
              <div
                key={app.id}
                className={classes}
                style={position}
                onPointerDown={(event) => onIconDown(event, app)}
                onPointerMove={onIconMove}
                onPointerUp={(event) => onIconUp(event, app)}
                onPointerCancel={() => setDrag(null)}
                onContextMenu={(event) => onContext(event, app)}
                title={app.name}
              >
                <div className="lp-wiggle">
                  <img src={appIconUrl(app.id, 256)} alt="" draggable={false} onError={showFallbackIcon} loading="lazy" decoding="async" />
                </div>
                <span>{app.name}</span>
              </div>
            );
          })}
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
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
