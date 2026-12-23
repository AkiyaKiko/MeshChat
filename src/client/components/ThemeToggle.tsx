import { useI18n } from "../i18n";
import { useEffect, useLayoutEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { Button } from "./ui/Button";

type Theme = "light" | "dark";
const themeKey = "meshchat.theme";
const systemQuery = "(prefers-color-scheme: dark)";

function readPreference(): Theme | null {
  try {
    const saved = localStorage.getItem(themeKey);
    return saved === "dark" || saved === "light" ? saved : null;
  } catch {
    return null;
  }
}

export function ThemeToggle() {
  const { t } = useI18n();
  const [preference, setPreference] = useState(readPreference);
  const [systemDark, setSystemDark] = useState(() => matchMedia(systemQuery).matches);
  const dark = preference ? preference === "dark" : systemDark;

  useEffect(() => {
    const media = matchMedia(systemQuery);
    const onSchemeChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    const onStorage = (event: StorageEvent) => {
      if (event.key === themeKey || event.key === null) setPreference(readPreference());
    };
    media.addEventListener("change", onSchemeChange);
    window.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", onSchemeChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon) favicon.setAttribute("href", dark ? "/meshchat-dark.svg" : "/meshchat.svg");
    const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColor) themeColor.content = getComputedStyle(root).backgroundColor;
  }, [dark]);

  const toggle = () => {
    const next = dark ? "light" : "dark";
    setPreference(next);
    try { localStorage.setItem(themeKey, next); } catch { /* The current tab still uses the chosen theme. */ }
  };

  return <Button
    type="button"
    variant="secondary"
    size="icon"
    className="theme-toggle"
    aria-label={t("深色模式")}
    aria-pressed={dark}
    title={dark ? t("切换为浅色模式") : t("切换为深色模式")}
    onClick={toggle}
  >
    {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
  </Button>;
}
