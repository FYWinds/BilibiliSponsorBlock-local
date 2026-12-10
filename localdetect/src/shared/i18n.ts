import enMessages from "../../public/_locales/en/messages.json";
import zhCnMessages from "../../public/_locales/zh_CN/messages.json";
import type { UiLanguagePreference } from "./types";

export type ResolvedLocale = "zh_CN" | "en";
export type MessageKey = keyof typeof enMessages;

interface MessageEntry {
  message: string;
  description?: string;
}

const CATALOGS: Record<ResolvedLocale, Record<MessageKey, MessageEntry>> = {
  en: enMessages as Record<MessageKey, MessageEntry>,
  zh_CN: zhCnMessages as Record<MessageKey, MessageEntry>,
};

let currentPreference: UiLanguagePreference = "auto";

export function sanitizeUiLanguage(value: unknown): UiLanguagePreference {
  if (value === "zh_CN" || value === "en" || value === "auto") {
    return value;
  }
  return "auto";
}

export function detectBrowserLocale(languageHint?: string): ResolvedLocale {
  let raw = languageHint;
  if (!raw) {
    try {
      const chromeObj = (
        globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }
      ).chrome;
      if (typeof chromeObj?.i18n?.getUILanguage === "function") {
        raw = chromeObj.i18n.getUILanguage();
      }
    } catch {
      // Ignore outside extension context
    }
  }
  if (!raw && typeof navigator !== "undefined" && typeof navigator.language === "string") {
    raw = navigator.language;
  }
  if (raw && raw.trim().toLowerCase().startsWith("zh")) {
    return "zh_CN";
  }
  return "en";
}

export function resolveLocale(pref: UiLanguagePreference = currentPreference): ResolvedLocale {
  if (pref === "zh_CN" || pref === "en") return pref;
  return detectBrowserLocale();
}

export function setUiLanguage(pref: UiLanguagePreference): ResolvedLocale {
  currentPreference = sanitizeUiLanguage(pref);
  return resolveLocale(currentPreference);
}

export function getUiLanguage(): UiLanguagePreference {
  return currentPreference;
}

export function getResolvedLocale(): ResolvedLocale {
  return resolveLocale(currentPreference);
}

export function formatMessageTemplate(
  template: string,
  substitutions?: ReadonlyArray<string | number> | string | number
): string {
  const list =
    substitutions === undefined
      ? []
      : Array.isArray(substitutions)
        ? substitutions.map(String)
        : [String(substitutions)];
  return template.replace(/\$([1-9]|\$)/g, (match, token: string) => {
    if (token === "$") return "$";
    const idx = Number(token) - 1;
    return idx >= 0 && idx < list.length ? list[idx] : match;
  });
}

export function t(
  key: MessageKey,
  substitutions?: ReadonlyArray<string | number> | string | number,
  localeOverride?: ResolvedLocale
): string {
  const locale = localeOverride ?? resolveLocale(currentPreference);
  const entry = CATALOGS[locale]?.[key] ?? CATALOGS.en[key];
  const template = entry?.message ?? String(key);
  return formatMessageTemplate(template, substitutions);
}

