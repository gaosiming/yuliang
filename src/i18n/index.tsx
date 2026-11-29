import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "../api";
import type { AppSettings, CustomLocalePack } from "../types";
import zhCN from "./locales/zh-CN.json";
import en from "./locales/en.json";

export type TranslationKey = keyof typeof zhCN;

const BUILTIN_DICTS: Record<string, Record<string, string>> = {
  "zh-CN": zhCN,
  en,
};

export const CANONICAL_KEY_COUNT = Object.keys(zhCN).length;

export function normalizeLocaleCode(raw: string | null | undefined): string {
  if (!raw) return "zh-CN";
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return "zh-CN";
  const lower = cleaned.toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-cn") || lower.startsWith("zh-hans")) {
    return "zh-CN";
  }
  if (lower === "en" || lower.startsWith("en-")) {
    return "en";
  }
  return cleaned;
}

export function detectBrowserLocale(): string {
  if (typeof navigator !== "undefined" && navigator.language) {
    return normalizeLocaleCode(navigator.language);
  }
  return "zh-CN";
}

export function buildLocaleTemplateJson(baseLocale: "en" | "zh-CN" = "en"): string {
  const base = baseLocale === "zh-CN" ? zhCN : en;
  const template = {
    code: "ja",
    name: "Japanese",
    nativeName: "日本語",
    author: "Your Name / GitHub Handle",
    version: "1.0.0",
    messages: base,
  };
  return JSON.stringify(template, null, 2);
}

interface I18nContextValue {
  /** User setting: "zh-CN" | "en" | "auto" | custom pack code */
  languageSetting: string;
  /** Resolved active locale code */
  locale: string;
  /** Detected OS/system locale code */
  systemLocale: string;
  /** Installed community locale packs */
  customLocales: CustomLocalePack[];
  /** Translate key with optional {{var}} interpolation */
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** Update language setting locally (paired with settings update) */
  setLanguageSetting: (lang: string) => void;
  /** Reload installed custom locale packs */
  refreshCustomLocales: () => Promise<void>;
}

const I18nContext = createContext<I18nContextValue>({
  languageSetting: "zh-CN",
  locale: "zh-CN",
  systemLocale: "zh-CN",
  customLocales: [],
  t: (key) => (zhCN as Record<string, string>)[key] ?? key,
  setLanguageSetting: () => {},
  refreshCustomLocales: async () => {},
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [languageSetting, setLanguageSetting] = useState<string>("zh-CN");
  const [systemLocale, setSystemLocale] = useState<string>(detectBrowserLocale);
  const [customLocales, setCustomLocales] = useState<CustomLocalePack[]>([]);

  const refreshCustomLocales = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const packs = await api.listCustomLocales();
      setCustomLocales(packs);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const init = async () => {
      if (!isTauriRuntime()) return;
      try {
        const [cfg, sysLoc, packs] = await Promise.all([
          api.getSettings(),
          api.getSystemLocale().catch(() => detectBrowserLocale()),
          api.listCustomLocales().catch(() => []),
        ]);
        if (!alive) return;
        setLanguageSetting(cfg.language || "zh-CN");
        setSystemLocale(normalizeLocaleCode(sysLoc));
        setCustomLocales(packs);
      } catch {
        // ignore startup race
      }
    };
    init();

    if (!isTauriRuntime()) return () => { alive = false; };

    const unsubs = [
      listen<AppSettings>("settings://updated", (e) => {
        if (e.payload?.language) {
          setLanguageSetting(e.payload.language);
        }
      }),
      listen("locales://updated", () => {
        refreshCustomLocales();
      }),
    ];

    return () => {
      alive = false;
      unsubs.forEach((p) => p.then((fn) => fn()));
    };
  }, [refreshCustomLocales]);

  const customMap = useMemo(() => {
    const map = new Map<string, CustomLocalePack>();
    for (const pack of customLocales) {
      map.set(pack.code, pack);
      map.set(pack.code.toLowerCase(), pack);
    }
    return map;
  }, [customLocales]);

  const effectiveLocale = useMemo(() => {
    const setting = (languageSetting || "zh-CN").trim();
    const target = setting === "auto" ? systemLocale : setting;
    if (BUILTIN_DICTS[target]) return target;
    if (customMap.has(target)) return customMap.get(target)!.code;
    if (customMap.has(target.toLowerCase())) return customMap.get(target.toLowerCase())!.code;
    const norm = normalizeLocaleCode(target);
    if (BUILTIN_DICTS[norm]) return norm;
    if (customMap.has(norm)) return customMap.get(norm)!.code;
    // If auto-detected locale isn't installed, fall back to English for non-Chinese, Chinese for zh*
    return norm.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
  }, [languageSetting, systemLocale, customMap]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = effectiveLocale;
    }
  }, [effectiveLocale]);

  const activeDict = useMemo<Record<string, string>>(() => {
    if (BUILTIN_DICTS[effectiveLocale]) {
      return BUILTIN_DICTS[effectiveLocale];
    }
    const custom = customMap.get(effectiveLocale) || customMap.get(effectiveLocale.toLowerCase());
    return custom?.messages ?? (zhCN as Record<string, string>);
  }, [effectiveLocale, customMap]);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>): string => {
      const template =
        activeDict[key] ??
        (effectiveLocale === "zh-CN" ? undefined : (en as Record<string, string>)[key]) ??
        (zhCN as Record<string, string>)[key] ??
        key;
      if (!vars) return template;
      return template.replace(/\{\{(\w+)\}\}/g, (_match: string, k: string) =>
        vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ""
      );
    },
    [activeDict, effectiveLocale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      languageSetting,
      locale: effectiveLocale,
      systemLocale,
      customLocales,
      t,
      setLanguageSetting,
      refreshCustomLocales,
    }),
    [languageSetting, effectiveLocale, systemLocale, customLocales, t, refreshCustomLocales]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
