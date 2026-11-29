import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type AppEntry,
  type FileEntry,
  appIconUrl,
  showFallbackIcon,
  fileIconUrl,
  hideWindow,
  listApps,
  onBlur,
  onEvent,
  openItem,
  openWeb,
  resizeWindow,
  revealItem,
  searchFiles,
} from "./api";
import { evaluate, formatResult } from "./calc";
import { rank, score } from "./search";
import type { LauncherTexts } from "./strings";
import { readUsage, recordUse } from "./usage";

export const SPOTLIGHT_WIDTH = 680;
const INPUT_HEIGHT = 58;
const ROW_HEIGHT = 38;
const HEADER_HEIGHT = 26;
const MAX_LIST_HEIGHT = 420;
const FILE_DELAY_MS = 90;

type Result =
  | { kind: "app"; key: string; app: AppEntry }
  | { kind: "file"; key: string; file: FileEntry }
  | { kind: "calc"; key: string; expression: string; value: string }
  | { kind: "web"; key: string; query: string };

type Row = { header: string; key: string } | Result;

function isResult(row: Row): row is Result {
  return "kind" in row;
}

function shortFolder(folder: string): string {
  const home = /^[a-z]:\\users\\[^\\]+\\/i;
  return folder.replace(home, "~\\");
}

export function Spotlight({ texts, locale }: { texts: LauncherTexts; locale: string }) {
  const [apps, setApps] = useState<AppEntry[]>([]);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const fileRequest = useRef(0);

  const show = useCallback(() => {
    setShown(false);
    requestAnimationFrame(() => setShown(true));
    setCopied(false);
    // Como en macOS: la búsqueda anterior queda escrita y seleccionada.
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    void listApps().then(setApps, (error) => console.error("spotlight: apps", error));
  }, []);

  const hide = useCallback(() => {
    setShown(false);
    void hideWindow();
  }, []);

  useEffect(() => {
    show();
    const subscriptions = [onEvent("show", show), onBlur(hide)];
    return () => {
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
    };
  }, [show, hide]);

  // Archivos: se piden un momento después de dejar de escribir.
  useEffect(() => {
    const text = query.trim();
    const request = ++fileRequest.current;
    if (text.length < 2) {
      setFiles([]);
      return;
    }
    const timer = window.setTimeout(() => {
      searchFiles(text).then(
        (found) => request === fileRequest.current && setFiles(found),
        (error) => console.error("spotlight: archivos", error),
      );
    }, FILE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const rows = useMemo<Row[]>(() => {
    const text = query.trim();
    if (!text) return [];
    const usage = readUsage();
    const rankedApps = rank(apps, text, (app) => app.name, (app) => app.id, usage).slice(0, 8);
    const rankedFiles = rank(files, text, (file) => file.name, (file) => file.path, usage);
    const documents = rankedFiles.filter((r) => !r.item.isFolder).slice(0, 6);
    const folders = rankedFiles.filter((r) => r.item.isFolder).slice(0, 3);
    const math = evaluate(text);

    const result: Row[] = [];
    const appResult = (app: AppEntry): Result => ({ kind: "app", key: `app:${app.id}`, app });
    const fileResult = (file: FileEntry): Result => ({ kind: "file", key: `file:${file.path}`, file });

    if (math !== null) {
      result.push({ header: texts.calculator, key: "h:calc" });
      result.push({ kind: "calc", key: "calc", expression: text, value: formatResult(math, locale) });
    }

    // Mejor resultado: lo que mejor coincide entre apps y archivos.
    const bestApp = rankedApps[0];
    const bestFile = rankedFiles[0];
    let top: Result | null = null;
    if (bestApp && (!bestFile || bestApp.score >= bestFile.score - 50)) top = appResult(bestApp.item);
    else if (bestFile && score(bestFile.item.name, text) >= 600) top = fileResult(bestFile.item);
    if (top && math === null) {
      result.push({ header: texts.topHit, key: "h:top" });
      result.push(top);
    }

    const otherApps = rankedApps.filter((r) => !(top?.kind === "app" && top.app.id === r.item.id)).slice(0, 5);
    if (otherApps.length) {
      result.push({ header: texts.applications, key: "h:apps" });
      result.push(...otherApps.map((r) => appResult(r.item)));
    }
    const otherDocuments = documents.filter((r) => !(top?.kind === "file" && top.file.path === r.item.path));
    if (otherDocuments.length) {
      result.push({ header: texts.files, key: "h:files" });
      result.push(...otherDocuments.map((r) => fileResult(r.item)));
    }
    const otherFolders = folders.filter((r) => !(top?.kind === "file" && top.file.path === r.item.path));
    if (otherFolders.length) {
      result.push({ header: texts.folders, key: "h:folders" });
      result.push(...otherFolders.map((r) => fileResult(r.item)));
    }
    result.push({ header: texts.web, key: "h:web" });
    result.push({ kind: "web", key: "web", query: text });
    return result;
  }, [apps, files, locale, query, texts]);

  const results = useMemo(() => rows.filter(isResult), [rows]);
  const active = results[Math.min(selected, results.length - 1)];

  useEffect(() => {
    setSelected(0);
    setCopied(false);
  }, [query]);

  // La ventana mide lo que el panel: Windows dibuja el acrílico detrás.
  const listHeight = Math.min(
    MAX_LIST_HEIGHT,
    rows.reduce((sum, row) => sum + (isResult(row) ? ROW_HEIGHT : HEADER_HEIGHT), 0) + (rows.length ? 10 : 0),
  );
  useLayoutEffect(() => {
    void resizeWindow(SPOTLIGHT_WIDTH, INPUT_HEIGHT + (rows.length ? listHeight + 1 : 0));
  }, [listHeight, rows.length]);

  // Que la fila elegida siempre se vea.
  useEffect(() => {
    if (!active) return;
    const element = list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(active.key)}"]`);
    element?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = useCallback(
    (result: Result, reveal = false) => {
      switch (result.kind) {
        case "app":
          recordUse(result.app.id);
          void (reveal ? revealItem(result.app.id) : openItem(result.app.id));
          hide();
          break;
        case "file":
          recordUse(result.file.path);
          void (reveal ? revealItem(result.file.path) : openItem(result.file.path));
          hide();
          break;
        case "calc":
          void navigator.clipboard.writeText(result.value.replace(/\s/g, "")).then(() => {
            setCopied(true);
            window.setTimeout(hide, 450);
          });
          break;
        case "web":
          void openWeb(result.query);
          hide();
          break;
      }
    },
    [hide],
  );

  const onKey = (event: React.KeyboardEvent) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setSelected((index) => Math.min(results.length - 1, index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setSelected((index) => Math.max(0, index - 1));
        break;
      case "Enter":
        event.preventDefault();
        if (active) run(active, event.ctrlKey);
        break;
      case "Escape":
        event.preventDefault();
        if (query) setQuery("");
        else hide();
        break;
    }
  };

  return (
    <div className={`sp${shown ? " sp-shown" : ""}`}>
      <div className="sp-input">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="6.8" cy="6.8" r="4.6" />
          <path d="M10.3 10.3 14 14" />
        </svg>
        <input
          ref={input}
          value={query}
          placeholder={texts.spotlightPlaceholder}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKey}
          aria-label={texts.spotlightPlaceholder}
        />
        {active?.kind === "app" && query && (
          <span className="sp-kind">{texts.application}</span>
        )}
      </div>
      {rows.length > 0 && (
        <div className="sp-list" ref={list} style={{ height: listHeight }} role="listbox">
          {rows.map((row) => {
            if (!isResult(row)) {
              return (
                <div key={row.key} className="sp-header">
                  {row.header}
                </div>
              );
            }
            const isActive = row === active;
            return (
              <div
                key={row.key}
                data-key={row.key}
                role="option"
                aria-selected={isActive}
                className={`sp-row${isActive ? " sp-active" : ""}${row.kind === "calc" ? " sp-calc" : ""}`}
                onPointerMove={() => setSelected(results.indexOf(row))}
                onClick={(event) => run(row, event.ctrlKey)}
              >
                <ResultIcon result={row} />
                <ResultText result={row} texts={texts} copied={copied} />
                {isActive && <span className="sp-enter">{row.kind === "calc" ? texts.copyHint : "↵"}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ResultIcon({ result }: { result: Result }) {
  switch (result.kind) {
    case "app":
      return <img className="sp-icon" src={appIconUrl(result.app.id, 64)} alt="" draggable={false} onError={showFallbackIcon} />;
    case "file":
      return <img className="sp-icon" src={fileIconUrl(result.file.path, 64)} alt="" draggable={false} onError={showFallbackIcon} />;
    case "calc":
      return (
        <span className="sp-glyph sp-glyph-calc" aria-hidden="true">
          =
        </span>
      );
    case "web":
      return (
        <span className="sp-glyph" aria-hidden="true">
          <svg viewBox="0 0 16 16">
            <circle cx="8" cy="8" r="6.2" />
            <path d="M1.8 8h12.4M8 1.8c-2.2 2.4-2.2 10 0 12.4M8 1.8c2.2 2.4 2.2 10 0 12.4" />
          </svg>
        </span>
      );
  }
}

function ResultText({ result, texts, copied }: { result: Result; texts: LauncherTexts; copied: boolean }) {
  switch (result.kind) {
    case "app":
      return <span className="sp-name">{result.app.name}</span>;
    case "file":
      return (
        <>
          <span className="sp-name">{result.file.name}</span>
          <span className="sp-detail">{shortFolder(result.file.folder)}</span>
        </>
      );
    case "calc":
      return (
        <span className="sp-name">
          <span className="sp-calc-expression">{result.expression} =</span> <strong>{result.value}</strong>
          {copied && <span className="sp-copied">{texts.copied}</span>}
        </span>
      );
    case "web":
      return <span className="sp-name">{texts.searchWeb(result.query)}</span>;
  }
}
