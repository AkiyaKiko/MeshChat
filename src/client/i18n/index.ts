import { useSyncExternalStore } from "react";
import { messages } from "./messages";

export const languages = { "zh-CN": "简体中文", en: "English", ja: "日本語" } as const;
export type Language = keyof typeof languages;
export type MessageKey = keyof typeof messages;
type Params = Record<string, string | number>;
const storageKey = "meshchat.language";
const listeners = new Set<() => void>();
const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && hasOwn(languages, value);
}

function currentLanguage(): Language {
  try {
    const saved = localStorage.getItem(storageKey);
    if (isLanguage(saved)) return saved;
  } catch { /* The browser language still works with storage disabled. */ }
  for (const preference of navigator.languages) {
    const primary = preference.toLowerCase().split("-")[0];
    if (primary === "zh") return "zh-CN";
    if (isLanguage(primary)) return primary;
  }
  return "zh-CN";
}

let language = typeof window === "undefined" ? "zh-CN" as const : currentLanguage();
function applyLanguage(next: Language) {
  language = next;
  document.documentElement.lang = next;
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  applyLanguage(language);
  window.addEventListener("storage", event => {
    if (event.key === storageKey || event.key === null) applyLanguage(currentLanguage());
  });
}

export function setLanguage(next: Language) {
  applyLanguage(next);
  try { localStorage.setItem(storageKey, next); } catch { /* This tab still uses the chosen language. */ }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function translate(locale: Language, key: MessageKey, params?: Params) {
  const text = locale === "zh-CN" ? key : messages[key][locale === "en" ? 0 : 1];
  return params ? text.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(params[name] ?? placeholder)) : text;
}

export function localizeMessage(locale: Language, text: string) {
  const status = /^请求失败（(\d+)）$/.exec(text)?.[1];
  if (status) return translate(locale, "请求失败（{status}）", { status });
  return hasOwn(messages, text) ? translate(locale, text as MessageKey) : text;
}

export function useI18n() {
  const locale = useSyncExternalStore(subscribe, () => language);
  return {
    language: locale,
    t: (key: MessageKey, params?: Params) => translate(locale, key, params),
    message: (text: string) => localizeMessage(locale, text),
  };
}
