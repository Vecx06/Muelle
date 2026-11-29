import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { type FileEntry, type StackRequest, fileIconUrl, showFallbackIcon, hideWindow, onBlur, onEvent, openItem, revealItem, stackItems, takePending } from "./api";
import { ContextMenu, type MenuState } from "./ContextMenu";
import { FAN_LIMIT, chooseStackView, fanLayout, gridMetrics } from "./stackLayout";
import type { LauncherTexts } from "./strings";

const CLOSE_MS = 160;

/** Para probar en el navegador: una pila de Descargas sobre un dock imaginario. */
const DEMO: StackRequest = {
  path: "C:\\Users\\victo\\Downloads",
  name: "Descargas",
  x: window.innerWidth * 0.62,
  y: window.innerHeight - 92,
  edge: "bottom",
  view: "auto",
};

export function Stack({ texts }: { texts: LauncherTexts }) {
  const [request, setRequest] = useState<StackRequest | null>(null);
  const [items, setItems] = useState<FileEntry[] | null>(null);
  const [phase, setPhase] = useState<"in" | "open" | "out">("in");
  const [menu, setMenu] = useState<MenuState | null>(null);

  const open = useCallback((next: StackRequest) => {
    setRequest(next);
    setItems(null);
    setMenu(null);
    setPhase("in");
    stackItems(next.path).then(
      (found) => {
        setItems(found);
        requestAnimationFrame(() => requestAnimationFrame(() => setPhase("open")));
      },
      (error) => {
        console.error("pila", error);
        setItems([]);
        setPhase("open");
      },
    );
  }, []);

  const close = useCallback(() => {
    setPhase("out");
    setMenu(null);
    window.setTimeout(() => void hideWindow(), CLOSE_MS);
  }, []);

  useEffect(() => {
    const subscriptions = [
      onEvent<StackRequest>("stack", (request) => {
        void takePending();
        open(request);
      }),
      onBlur(close),
    ];
    if (!("__TAURI_INTERNALS__" in window)) open(DEMO);
    // La primera pila puede pedirse antes de que la página escuche.
    void takePending<StackRequest>().then((request) => request && open(request));
    return () => {
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
    };
  }, [open, close]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  if (!request || !items) return <div className="st" />;

  const view = chooseStackView(request.view, items.length, request.edge);
  const launch = (item: FileEntry) => {
    void openItem(item.path);
    close();
  };
  const context = (event: React.MouseEvent, item: FileEntry) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: texts.open, action: () => launch(item) },
        { label: texts.reveal, action: () => { void revealItem(item.path); close(); } },
      ],
    });
  };
  const openFolder = () => {
    void openItem(request.path);
    close();
  };

  return (
    <div
      className={`st st-${phase}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {view === "fan" ? (
        <Fan request={request} items={items} texts={texts} onOpen={launch} onContext={context} onFolder={openFolder} />
      ) : (
        <Grid request={request} items={items} texts={texts} onOpen={launch} onContext={context} onFolder={openFolder} />
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

interface ViewProps {
  request: StackRequest;
  items: FileEntry[];
  texts: LauncherTexts;
  onOpen: (item: FileEntry) => void;
  onContext: (event: React.MouseEvent, item: FileEntry) => void;
  onFolder: () => void;
}

function Fan({ request, items, texts, onOpen, onContext, onFolder }: ViewProps) {
  const shown = items.slice(0, FAN_LIMIT);
  // Arriba del todo, como en macOS: abrir la carpeta completa.
  const spots = fanLayout(shown.length + 1, { x: request.x, y: request.y }, 1);
  const origin = { "--ox": `${request.x}px`, "--oy": `${request.y}px` } as CSSProperties;
  return (
    <div className="st-fan" style={origin}>
      {shown.map((item, index) => {
        const spot = spots[index];
        return (
          <button
            key={item.path}
            className="st-fan-item"
            style={
              {
                "--x": `${spot.x}px`,
                "--y": `${spot.y}px`,
                "--r": `${spot.rotate}deg`,
                "--delay": `${index * 22}ms`,
              } as CSSProperties
            }
            onClick={() => onOpen(item)}
            onContextMenu={(event) => onContext(event, item)}
            title={item.name}
          >
            <span className="st-fan-label">{item.name}</span>
            <img src={fileIconUrl(item.path, 128)} alt="" draggable={false} onError={showFallbackIcon} />
          </button>
        );
      })}
      {(() => {
        const spot = spots[shown.length];
        return (
          <button
            className="st-fan-item st-fan-more"
            style={
              {
                "--x": `${spot.x}px`,
                "--y": `${spot.y}px`,
                "--r": `${spot.rotate}deg`,
                "--delay": `${shown.length * 22}ms`,
              } as CSSProperties
            }
            onClick={onFolder}
          >
            <span className="st-fan-label">
              {items.length > shown.length ? `${texts.openInExplorer} (${items.length - shown.length}+)` : texts.openInExplorer}
            </span>
            <span className="st-more-icon" aria-hidden="true">
              <svg viewBox="0 0 16 16">
                <path d="M5 11 11 5M6 5h5v5" />
              </svg>
            </span>
          </button>
        );
      })()}
    </div>
  );
}

function Grid({ request, items, texts, onOpen, onContext, onFolder }: ViewProps) {
  const metrics = gridMetrics(items.length, 1);
  const margin = 12;
  const arrow = 12;
  let left: number;
  let top: number;
  let arrowStyle: CSSProperties;
  if (request.edge === "bottom") {
    left = Math.max(margin, Math.min(window.innerWidth - metrics.width - margin, request.x - metrics.width / 2));
    top = Math.max(margin, request.y - metrics.height - arrow - 6);
    arrowStyle = { left: request.x - left - arrow, bottom: -arrow, borderWidth: `${arrow}px ${arrow}px 0` };
  } else {
    top = Math.max(margin, Math.min(window.innerHeight - metrics.height - margin, request.y - metrics.height / 2));
    left = request.edge === "left" ? request.x + arrow + 6 : request.x - metrics.width - arrow - 6;
    arrowStyle =
      request.edge === "left"
        ? { top: request.y - top - arrow, left: -arrow, borderWidth: `${arrow}px ${arrow}px ${arrow}px 0` }
        : { top: request.y - top - arrow, right: -arrow, borderWidth: `${arrow}px 0 ${arrow}px ${arrow}px` };
  }
  return (
    <div
      className={`st-grid st-grid-${request.edge}`}
      style={
        {
          left,
          top,
          width: metrics.width,
          height: metrics.height,
          "--columns": metrics.columns,
          "--cell": `${metrics.cell}px`,
          "--ox": `${request.x - left}px`,
          "--oy": `${request.y - top}px`,
        } as CSSProperties
      }
    >
      <span className="st-arrow" style={arrowStyle} />
      <div className="st-grid-header">
        <strong>{request.name}</strong>
        <button onClick={onFolder}>{texts.openInExplorer} ›</button>
      </div>
      <div className="st-grid-items">
        {items.length === 0 && <div className="st-empty">{texts.emptyFolder}</div>}
        {items.map((item) => (
          <button
            key={item.path}
            className="st-grid-item"
            onClick={() => onOpen(item)}
            onContextMenu={(event) => onContext(event, item)}
            title={item.name}
          >
            <img src={fileIconUrl(item.path, 128)} alt="" draggable={false} onError={showFallbackIcon} loading="lazy" decoding="async" />
            <span>{item.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
