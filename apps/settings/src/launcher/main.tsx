import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { preferences, ready } from "./api";
import { Launchpad } from "./Launchpad";
import { Spotlight } from "./Spotlight";
import { Stack } from "./Stack";
import { type LauncherTexts, isRtl, launcherTexts } from "./strings";
import "@fontsource-variable/inter/opsz.css";
import { installSprings } from "./spring";
import "./launcher.css";

type View = "launchpad" | "spotlight" | "stack";

declare global {
  interface Window {
    /** Lo pone Rust al crear cada ventana (Launchpad, Spotlight o la pila). */
    __MUELLE_VIEW__?: string;
  }
}

function currentView(): View {
  const view = window.__MUELLE_VIEW__ ?? new URLSearchParams(location.search).get("view");
  return view === "spotlight" || view === "stack" ? view : "launchpad";
}

function Root({ view }: { view: View }) {
  const [language, setLanguage] = useState<{ texts: LauncherTexts; locale: string; rtl: boolean } | null>(null);

  useEffect(() => {
    const system = navigator.language || "en";
    const apply = (chosen: string) => {
      const locale = chosen === "auto" || !chosen ? system : chosen;
      setLanguage({ texts: launcherTexts(chosen, system), locale, rtl: isRtl(chosen, system) });
      document.documentElement.lang = locale;
    };
    preferences().then(
      (prefs) => apply(prefs.language),
      () => apply("auto"),
    );
  }, []);

  if (!language) return null;
  const { texts, locale, rtl } = language;
  document.documentElement.dir = rtl ? "rtl" : "ltr";
  switch (view) {
    case "spotlight":
      return <Spotlight texts={texts} locale={locale} />;
    case "stack":
      return <Stack texts={texts} />;
    default:
      return <Launchpad texts={texts} locale={locale} />;
  }
}

installSprings();
const view = currentView();
document.body.dataset.view = view;
void ready().then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Root view={view} />
    </StrictMode>,
  );
});
