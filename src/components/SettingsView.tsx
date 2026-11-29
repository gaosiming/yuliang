import React, { useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Check, Copy, Download, Globe, Trash2, Upload } from "lucide-react";
import { api, isTauriRuntime } from "../api";
import {
  buildLocaleTemplateJson,
  CANONICAL_KEY_COUNT,
  useI18n,
} from "../i18n";
import type { AppSettings, DashboardSummary, QuotaDisplayMode } from "../types";

interface SettingsViewProps {
  settings: AppSettings;
  summary: DashboardSummary | null;
  onSettingsChange: (next: AppSettings) => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  summary,
  onSettingsChange,
}) => {
  const { t, locale, systemLocale, customLocales, setLanguageSetting, refreshCustomLocales } =
    useI18n();
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedBridge, setCopiedBridge] = useState(false);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2400);
  };

  const patch = async (partial: Partial<AppSettings>) => {
    const next: AppSettings = { ...settings, ...partial };
    if (partial.language) {
      setLanguageSetting(partial.language);
    }
    await onSettingsChange(next);
    flashNotice(t("settings.saved"));
  };

  const handleImportLocale = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      multiple: false,
      title: t("settings.lang.import"),
      filters: [{ name: "Locale JSON", extensions: ["json"] }],
    });
    if (typeof picked === "string") {
      try {
        const pack = await api.importCustomLocale(picked);
        await refreshCustomLocales();
        await patch({ language: pack.code });
        flashNotice(t("settings.lang.imported", { name: pack.nativeName, code: pack.code }));
      } catch (e) {
        flashNotice(String(e));
      }
    }
  };

  const handleExportTemplate = async () => {
    const content = buildLocaleTemplateJson(locale.startsWith("zh") ? "zh-CN" : "en");
    if (isTauriRuntime()) {
      const dest = await save({
        title: t("settings.lang.exportTemplate"),
        defaultPath: "yuliang-locale-template.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (dest) {
        await api.exportLocaleTemplate(dest, content);
        flashNotice(t("settings.lang.exported"));
      }
    } else {
      const blob = new Blob([content], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "yuliang-locale-template.json";
      a.click();
      URL.revokeObjectURL(url);
      flashNotice(t("settings.lang.exported"));
    }
  };

  const handleDeleteLocale = async (code: string) => {
    if (!isTauriRuntime()) return;
    await api.deleteCustomLocale(code);
    await refreshCustomLocales();
    if (settings.language === code) {
      await patch({ language: "zh-CN" });
    } else {
      flashNotice(t("settings.lang.deleted"));
    }
  };

  const bridgeSnippet = `<yuliang-pet bridge-url="http://127.0.0.1:${settings.embedBridgePort}" position="bottom-right"></yuliang-pet>`;

  const handleCopyBridge = async () => {
    try {
      await navigator.clipboard.writeText(bridgeSnippet);
      setCopiedBridge(true);
      window.setTimeout(() => setCopiedBridge(false), 1600);
    } catch {
      // ignore
    }
  };

  const currentLang = settings.language || "zh-CN";
  const displayMode: QuotaDisplayMode = settings.quotaDisplayMode === "used" ? "used" : "remaining";

  return (
    <div className="max-w-3xl space-y-6 pb-10">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold tracking-tight text-slate-100">
          {t("settings.title")}
        </h1>
        {notice && (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/12 text-emerald-300 text-xs">
            <Check className="w-3.5 h-3.5" />
            {notice}
          </span>
        )}
      </div>

      {/* Language & Community Translation Packs */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#111622] divide-y divide-white/[0.06]">
        <div className="px-5 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Globe className="w-4 h-4 text-slate-400" />
            <div>
              <div className="text-sm font-medium text-slate-100">
                {t("settings.lang.current")}
              </div>
            </div>
          </div>
          <select
            value={currentLang}
            onChange={(e) => patch({ language: e.target.value })}
            className="px-3 py-1.5 rounded-lg bg-[#0B0F17] border border-white/[0.1] text-xs text-slate-100 focus:outline-none focus:border-slate-500 min-w-[190px]"
          >
            <option value="zh-CN">{t("settings.lang.zhCN")}</option>
            <option value="en">{t("settings.lang.en")}</option>
            <option value="auto">
              {t("settings.lang.auto", { detected: systemLocale })}
            </option>
            {customLocales.length > 0 && (
              <optgroup label={t("settings.lang.communityTitle")}>
                {customLocales.map((pack) => (
                  <option key={pack.code} value={pack.code}>
                    {pack.nativeName} ({pack.code})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div className="px-5 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-200">
                {t("settings.lang.communityTitle")}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {t("settings.lang.communityDesc")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportTemplate}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] text-xs text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                {t("settings.lang.exportTemplate")}
              </button>
              <button
                type="button"
                onClick={handleImportLocale}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-white text-xs font-medium text-slate-950 transition"
              >
                <Upload className="w-3.5 h-3.5" />
                {t("settings.lang.import")}
              </button>
            </div>
          </div>

          {customLocales.length > 0 ? (
            <div className="space-y-1.5">
              {customLocales.map((pack) => {
                const count = Object.keys(pack.messages || {}).length;
                const pct = Math.min(100, Math.round((count / Math.max(1, CANONICAL_KEY_COUNT)) * 100));
                const active = currentLang === pack.code;
                return (
                  <div
                    key={pack.code}
                    className="flex items-center justify-between px-3 py-2 rounded-xl bg-[#0B0F17] border border-white/[0.06]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-xs font-medium text-slate-100 truncate">
                        {pack.nativeName}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">{pack.code}</span>
                      <span className="text-[11px] text-slate-500">
                        {t("settings.lang.coverage", { pct })}
                      </span>
                      {pack.author && (
                        <span className="text-[11px] text-slate-600 truncate">· {pack.author}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!active && (
                        <button
                          type="button"
                          onClick={() => patch({ language: pack.code })}
                          className="px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-slate-200 transition"
                        >
                          {t("pet.models.use")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteLocale(pack.code)}
                        className="p-1.5 rounded-md text-slate-500 hover:text-rose-400 hover:bg-white/[0.05] transition"
                        title={t("card.delete")}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-xs text-slate-600">{t("settings.lang.customEmpty")}</div>
          )}
        </div>
      </section>

      {/* Sync & General */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#111622] divide-y divide-white/[0.06]">
        <div className="px-5 py-3.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            {t("settings.sync.title")}
          </h2>
        </div>

        <div className="px-5 py-3.5 flex items-center justify-between gap-4">
          <span className="text-sm text-slate-200">{t("settings.sync.displayMode")}</span>
          <div className="inline-flex p-0.5 rounded-lg bg-[#0B0F17] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => patch({ quotaDisplayMode: "remaining" })}
              className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                displayMode === "remaining"
                  ? "bg-white/[0.12] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t("settings.sync.remaining")}
            </button>
            <button
              type="button"
              onClick={() => patch({ quotaDisplayMode: "used" })}
              className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                displayMode === "used"
                  ? "bg-white/[0.12] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t("settings.sync.used")}
            </button>
          </div>
        </div>

        <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="space-y-1.5">
            <span className="block text-xs text-slate-400">{t("settings.sync.interval")}</span>
            <input
              type="number"
              min={1}
              max={240}
              value={settings.refreshIntervalMinutes}
              onChange={(e) =>
                patch({ refreshIntervalMinutes: Math.max(1, Number(e.target.value) || 15) })
              }
              className="w-full rounded-lg bg-[#0B0F17] border border-white/[0.1] px-3 py-1.5 text-sm text-slate-100 tabular-nums focus:outline-none focus:border-slate-500"
            />
          </label>
          <label className="space-y-1.5">
            <span className="block text-xs text-slate-400">{t("settings.sync.rate")}</span>
            <input
              type="number"
              step="0.01"
              value={settings.usdToCnyRate}
              onChange={(e) => patch({ usdToCnyRate: Number(e.target.value) || 7.25 })}
              className="w-full rounded-lg bg-[#0B0F17] border border-white/[0.1] px-3 py-1.5 text-sm text-slate-100 tabular-nums focus:outline-none focus:border-slate-500"
            />
          </label>
        </div>

        {[
          {
            key: "offlineMode" as const,
            label: t("settings.sync.offline"),
            desc: t("settings.sync.offlineDesc"),
          },
          {
            key: "enableOsNotifications" as const,
            label: t("settings.sync.osNotify"),
            desc: null,
          },
          {
            key: "enablePetBubbles" as const,
            label: t("settings.sync.petBubbles"),
            desc: null,
          },
          {
            key: "launchAtLogin" as const,
            label: t("settings.sync.launchAtLogin"),
            desc: null,
          },
        ].map((row) => (
          <label
            key={row.key}
            className="px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer hover:bg-white/[0.015] transition"
          >
            <div>
              <div className="text-sm text-slate-200">{row.label}</div>
              {row.desc && <div className="text-xs text-slate-500 mt-0.5">{row.desc}</div>}
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings[row.key])}
              onChange={(e) => patch({ [row.key]: e.target.checked } as Partial<AppSettings>)}
              className="w-4 h-4 accent-sky-500 rounded"
            />
          </label>
        ))}
      </section>

      {/* Local Bridge */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#111622] divide-y divide-white/[0.06]">
        <div className="px-5 py-3.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            {t("settings.bridge.title")}
          </h2>
        </div>

        <label className="px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <div className="text-sm text-slate-200">{t("settings.bridge.enable")}</div>
            <div className="text-xs text-slate-500 mt-0.5">{t("settings.bridge.desc")}</div>
          </div>
          <input
            type="checkbox"
            checked={settings.embedBridgeEnabled}
            onChange={(e) => patch({ embedBridgeEnabled: e.target.checked })}
            className="w-4 h-4 accent-sky-500 rounded"
          />
        </label>

        <div className="px-5 py-3.5 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-slate-300">{t("settings.bridge.port")}</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={settings.embedBridgePort}
              onChange={(e) =>
                patch({
                  embedBridgePort: Math.min(65535, Math.max(1024, Number(e.target.value) || 47821)),
                })
              }
              className="w-28 rounded-lg bg-[#0B0F17] border border-white/[0.1] px-2.5 py-1 text-sm font-mono text-slate-100 text-right focus:outline-none focus:border-slate-500"
            />
          </div>

          <div className="flex items-center gap-2 rounded-xl bg-[#0B0F17] border border-white/[0.07] px-3 py-2">
            <code className="text-[11px] font-mono text-slate-400 truncate flex-1">
              {bridgeSnippet}
            </code>
            <button
              type="button"
              onClick={handleCopyBridge}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-slate-200 shrink-0 transition"
            >
              {copiedBridge ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {copiedBridge ? t("settings.bridge.copied") : t("settings.bridge.copy")}
            </button>
          </div>
        </div>
      </section>

      {/* About */}
      <section className="rounded-2xl border border-white/[0.07] bg-[#111622] px-5 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>
          {t("settings.about.platform")}: {summary?.platform || "Desktop"}
        </span>
        <span>{t("settings.about.privacy")}</span>
      </section>
    </div>
  );
};
