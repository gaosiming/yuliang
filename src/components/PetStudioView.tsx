import React, { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  FolderUp,
  Search,
  Square,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { api, formatAccountCompactMetric, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import {
  BUILTIN_STARFLEET_ID,
  resolveBuiltInMascotId,
  type PetActionId,
  type QuotaEnergyTier,
} from "./petMotion";
import { StarfleetMascot } from "./StarfleetMascot";
import { YuLiangMascot } from "./YuLiangMascot";
import type { AccountRecord, AppSettings, Live2DModelInfo, PetDockEdge, PetMood } from "../types";

interface PetStudioViewProps {
  settings: AppSettings;
  accounts: AccountRecord[];
  initialSubTab?: "appearance" | "carousel";
  onSettingsChange: (next: AppSettings) => Promise<void>;
  onOpenCustomGenerator: () => void;
}

const PREVIEW_STATES: Array<{ tier: QuotaEnergyTier; mood: PetMood; speed: number; key: string }> = [
  { tier: "abundant", mood: "happy", speed: 1.12, key: "pet.stage.mood.abundant" },
  { tier: "steady", mood: "normal", speed: 1.0, key: "pet.stage.mood.steady" },
  { tier: "low", mood: "sleepy", speed: 0.78, key: "pet.stage.mood.low" },
  { tier: "critical", mood: "alert", speed: 1.18, key: "pet.stage.mood.critical" },
  { tier: "recharged", mood: "celebrate", speed: 1.24, key: "pet.stage.mood.recharged" },
  { tier: "offline", mood: "offline", speed: 0.72, key: "pet.stage.mood.offline" },
];

export const PetStudioView: React.FC<PetStudioViewProps> = ({
  settings,
  accounts,
  initialSubTab = "appearance",
  onSettingsChange,
  onOpenCustomGenerator,
}) => {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<"appearance" | "carousel">(initialSubTab);
  const [models, setModels] = useState<Live2DModelInfo[]>([]);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [previewAction, setPreviewAction] = useState<PetActionId | null>(null);
  const [carouselSearch, setCarouselSearch] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadModels = async () => {
    if (!isTauriRuntime()) return;
    try {
      setModels(await api.listLive2dModels());
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadModels();
  }, []);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2400);
  };

  const patch = async (partial: Partial<AppSettings>) => {
    const next: AppSettings = { ...settings, ...partial };
    await onSettingsChange(next);
  };

  const selectModel = async (modelId: string | null) => {
    if (isTauriRuntime()) {
      await api.selectLive2dModel(modelId);
    }
    await patch({ activeLive2dModelId: modelId, petCharacterVisible: true });
    flashNotice(t("settings.saved"));
  };

  const handleImportZip = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      multiple: false,
      filters: [{ name: "Pet / Live2D Pack", extensions: ["zip", "json"] }],
    });
    if (typeof picked === "string") {
      try {
        const imported = await api.importLive2dModel(picked);
        await loadModels();
        await patch({ activeLive2dModelId: imported.id, petCharacterVisible: true });
        flashNotice(imported.name);
      } catch (e) {
        flashNotice(String(e));
      }
    }
  };

  const handleImportFolder = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string") {
      try {
        const imported = await api.importLive2dModel(picked);
        await loadModels();
        await patch({ activeLive2dModelId: imported.id, petCharacterVisible: true });
        flashNotice(imported.name);
      } catch (e) {
        flashNotice(String(e));
      }
    }
  };

  const handleDeleteModel = async (id: string) => {
    if (!isTauriRuntime()) return;
    await api.deleteLive2dModel(id);
    await loadModels();
    if (settings.activeLive2dModelId === id) {
      await patch({ activeLive2dModelId: null });
    }
  };

  const handleDockNow = async (edge: PetDockEdge) => {
    if (!isTauriRuntime()) return;
    if (edge !== "none" && settings.petEdgeDockEnabled === false) {
      await patch({ petEdgeDockEnabled: true });
    }
    await api.dockPetToEdge(edge);
  };

  const activePreview = PREVIEW_STATES[previewIdx] || PREVIEW_STATES[0];
  const builtInMascot = resolveBuiltInMascotId(settings.activeLive2dModelId);
  const doubleClickAction = settings.petDoubleClickAction || "interact";

  const triggerStageDoubleClick = () => {
    const act: PetActionId =
      activePreview.tier === "critical"
        ? "shield_alert"
        : activePreview.tier === "low"
        ? "charge"
        : activePreview.tier === "abundant" || activePreview.tier === "recharged"
        ? "happy_spin"
        : "wave";
    setPreviewAction(act);
    window.setTimeout(() => setPreviewAction(null), 1800);
  };

  const enabledAccounts = useMemo(() => accounts.filter((a) => a.enabled), [accounts]);
  const selectedIds = settings.petCarouselAccountIds || [];

  const filteredCarouselAccounts = useMemo(() => {
    const q = carouselSearch.trim().toLowerCase();
    if (!q) return enabledAccounts;
    return enabledAccounts.filter((a) =>
      `${a.label} ${a.providerName} ${a.accountGroup || ""}`.toLowerCase().includes(q)
    );
  }, [enabledAccounts, carouselSearch]);

  const toggleCarouselId = (id: string) => {
    const exists = selectedIds.includes(id);
    const next = exists ? selectedIds.filter((x) => x !== id) : [...selectedIds, id];
    patch({ petCarouselMode: "custom", petCarouselAccountIds: next });
  };

  const moveCarouselId = (id: string, delta: number) => {
    const idx = selectedIds.indexOf(id);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= selectedIds.length) return;
    const copy = [...selectedIds];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    patch({ petCarouselAccountIds: copy });
  };

  return (
    <div className="max-w-4xl space-y-5 pb-10">
      {/* Header & Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-semibold tracking-tight text-slate-100">{t("pet.title")}</h1>
          <div className="inline-flex p-0.5 rounded-lg bg-[#111622] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setSubTab("appearance")}
              className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                subTab === "appearance"
                  ? "bg-white/[0.12] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t("pet.tab.appearance")}
            </button>
            <button
              type="button"
              onClick={() => setSubTab("carousel")}
              className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                subTab === "carousel"
                  ? "bg-white/[0.12] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {t("pet.tab.carousel")}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {notice && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/12 text-emerald-300 text-xs">
              <Check className="w-3.5 h-3.5" />
              {notice}
            </span>
          )}
          <button
            type="button"
            onClick={onOpenCustomGenerator}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] text-xs font-medium text-slate-200 transition"
          >
            <Wand2 className="w-3.5 h-3.5 text-slate-400" />
            {t("pet.tab.custom")}
          </button>
        </div>
      </div>

      {subTab === "appearance" ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Interactive Quota-Reactive Stage */}
          <div className="lg:col-span-5 rounded-2xl border border-white/[0.07] bg-[#111622] p-5 flex flex-col items-center justify-between gap-4">
            <div
              onDoubleClick={triggerStageDoubleClick}
              className="w-full h-56 rounded-xl bg-[#0B0F17] border border-white/[0.05] flex items-center justify-center cursor-pointer select-none"
            >
              {builtInMascot === "starfleet" ? (
                <StarfleetMascot
                  mood={activePreview.mood}
                  quotaTier={activePreview.tier}
                  action={previewAction}
                  speedScale={activePreview.speed}
                  sizeClass="w-44 h-44"
                  interactive
                />
              ) : (
                <YuLiangMascot
                  mood={activePreview.mood}
                  quotaTier={activePreview.tier}
                  action={previewAction}
                  speedScale={activePreview.speed}
                  sizeClass="w-44 h-44"
                  interactive
                />
              )}
            </div>

            <div className="w-full space-y-2.5">
              <div className="flex flex-wrap justify-center gap-1.5">
                {PREVIEW_STATES.map((st, idx) => (
                  <button
                    key={st.tier}
                    type="button"
                    onClick={() => setPreviewIdx(idx)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                      previewIdx === idx
                        ? "bg-white/[0.14] text-white"
                        : "bg-white/[0.03] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {t(st.key)}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-center text-slate-500">{t("pet.stage.hint")}</p>
            </div>
          </div>

          {/* Right: Model Selection + Behavior Controls */}
          <div className="lg:col-span-7 space-y-5">
            {/* Mascot Selector */}
            <section className="rounded-2xl border border-white/[0.07] bg-[#111622] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {t("pet.models.title")}
                </h2>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleImportZip}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-slate-200 transition"
                  >
                    <Upload className="w-3 h-3" />
                    {t("pet.models.importZip")}
                  </button>
                  <button
                    type="button"
                    onClick={handleImportFolder}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-slate-200 transition"
                  >
                    <FolderUp className="w-3 h-3" />
                    {t("pet.models.importFolder")}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {[
                  {
                    id: null as string | null,
                    name: t("pet.models.liangbao"),
                    tag: t("pet.models.liangbaoTag"),
                    isStarfleet: false,
                  },
                  {
                    id: BUILTIN_STARFLEET_ID,
                    name: t("pet.models.starfleet"),
                    tag: t("pet.models.starfleetTag"),
                    isStarfleet: true,
                  },
                ].map((item) => {
                  const active = (settings.activeLive2dModelId ?? null) === item.id;
                  return (
                    <button
                      key={item.id ?? "liangbao"}
                      type="button"
                      onClick={() => selectModel(item.id)}
                      className={`p-3 rounded-xl border text-left flex items-center gap-3 transition ${
                        active
                          ? "border-sky-400/50 bg-sky-500/[0.08]"
                          : "border-white/[0.07] bg-[#0B0F17] hover:border-white/[0.14]"
                      }`}
                    >
                      <div className="w-11 h-11 rounded-lg bg-white/[0.04] flex items-center justify-center shrink-0 overflow-hidden">
                        {item.isStarfleet ? (
                          <StarfleetMascot
                            mood="happy"
                            sizeClass="w-11 h-11"
                            showAura={false}
                            animated={false}
                            interactive={false}
                            autoIdleActions={false}
                          />
                        ) : (
                          <YuLiangMascot
                            mood="happy"
                            sizeClass="w-11 h-11"
                            showAura={false}
                            animated={false}
                            interactive={false}
                            autoIdleActions={false}
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-slate-100 truncate">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {active ? t("pet.models.active") : item.tag}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {models.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {models.map((m) => {
                    const active = settings.activeLive2dModelId === m.id;
                    return (
                      <div
                        key={m.id}
                        className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 ${
                          active
                            ? "border-sky-400/50 bg-sky-500/[0.08]"
                            : "border-white/[0.06] bg-[#0B0F17]"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-100 truncate">{m.name}</div>
                          <div className="text-[10px] text-slate-500">{m.cubismVersion}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!active && (
                            <button
                              type="button"
                              onClick={() => selectModel(m.id)}
                              className="px-2 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.12] text-[11px] text-slate-200"
                            >
                              {t("pet.models.use")}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteModel(m.id)}
                            className="p-1 rounded-md text-slate-500 hover:text-rose-400"
                            title={t("pet.models.delete")}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Display & Interaction */}
            <section className="rounded-2xl border border-white/[0.07] bg-[#111622] divide-y divide-white/[0.06]">
              <div className="px-4 py-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {t("pet.behavior.title")}
                </h2>
              </div>

              {/* Double-click action */}
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <span className="text-sm text-slate-200">{t("pet.behavior.doubleClick")}</span>
                <div className="inline-flex p-0.5 rounded-lg bg-[#0B0F17] border border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => patch({ petDoubleClickAction: "interact" })}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                      doubleClickAction !== "open_dashboard"
                        ? "bg-white/[0.12] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {t("pet.behavior.doubleClickInteract")}
                  </button>
                  <button
                    type="button"
                    onClick={() => patch({ petDoubleClickAction: "open_dashboard" })}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition ${
                      doubleClickAction === "open_dashboard"
                        ? "bg-white/[0.12] text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {t("pet.behavior.doubleClickDashboard")}
                  </button>
                </div>
              </div>

              {/* Quick Toggles */}
              {[
                { key: "petVisible" as const, label: t("pet.behavior.visible"), desc: null },
                {
                  key: "petCharacterVisible" as const,
                  label: t("pet.behavior.character"),
                  desc: null,
                },
                {
                  key: "petCarouselEnabled" as const,
                  label: t("pet.behavior.carouselBar"),
                  desc: null,
                },
                {
                  key: "petAlwaysOnTop" as const,
                  label: t("pet.behavior.alwaysOnTop"),
                  desc: null,
                },
                {
                  key: "petEdgeDockEnabled" as const,
                  label: t("pet.behavior.edgeDock"),
                  desc: t("pet.behavior.edgeDockDesc"),
                },
              ].map((row) => {
                const checked =
                  row.key === "petCharacterVisible"
                    ? settings.petCharacterVisible !== false
                    : row.key === "petEdgeDockEnabled"
                    ? settings.petEdgeDockEnabled !== false
                    : Boolean(settings[row.key]);
                return (
                  <label
                    key={row.key}
                    className="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-white/[0.015] transition"
                  >
                    <div>
                      <div className="text-sm text-slate-200">{row.label}</div>
                      {row.desc && <div className="text-xs text-slate-500 mt-0.5">{row.desc}</div>}
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const val = e.target.checked;
                        if (row.key === "petCharacterVisible" && !val) {
                          patch({ petCharacterVisible: false, petCarouselEnabled: true });
                        } else if (row.key === "petCarouselEnabled" && !val && settings.petCharacterVisible === false) {
                          patch({ petCarouselEnabled: false, petCharacterVisible: true });
                        } else {
                          patch({ [row.key]: val } as Partial<AppSettings>);
                        }
                      }}
                      className="w-4 h-4 accent-sky-500 rounded"
                    />
                  </label>
                );
              })}

              {/* Quick Edge Snap Controls */}
              <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-400">{t("pet.behavior.dockNow")}</span>
                <div className="flex items-center gap-1">
                  {(
                    [
                      ["left", t("pet.behavior.dockLeft")],
                      ["right", t("pet.behavior.dockRight")],
                      ["top", t("pet.behavior.dockTop")],
                      ["bottom", t("pet.behavior.dockBottom")],
                      ["none", t("pet.behavior.undock")],
                    ] as Array<[PetDockEdge, string]>
                  ).map(([edge, label]) => (
                    <button
                      key={edge}
                      type="button"
                      onClick={() => handleDockNow(edge)}
                      className="px-2.5 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.11] text-[11px] text-slate-200 transition"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </div>
      ) : (
        /* Carousel Configuration Tab */
        <div className="space-y-4">
          <div className="rounded-2xl border border-white/[0.07] bg-[#111622] p-4 grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-sm text-slate-200">{t("pet.carousel.petBar")}</span>
              <input
                type="checkbox"
                checked={settings.petCarouselEnabled}
                onChange={(e) => patch({ petCarouselEnabled: e.target.checked })}
                className="w-4 h-4 accent-sky-500 rounded"
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-sm text-slate-200">{t("pet.carousel.trayBar")}</span>
              <input
                type="checkbox"
                checked={settings.trayCarouselEnabled}
                onChange={(e) => patch({ trayCarouselEnabled: e.target.checked })}
                className="w-4 h-4 accent-sky-500 rounded"
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span className="text-xs text-slate-400">{t("pet.carousel.interval")}</span>
              <input
                type="number"
                min={2}
                max={60}
                value={settings.petCarouselIntervalSeconds || 4}
                onChange={(e) =>
                  patch({
                    petCarouselIntervalSeconds: Math.min(
                      60,
                      Math.max(2, Number(e.target.value) || 4)
                    ),
                  })
                }
                className="w-20 rounded-lg bg-[#0B0F17] border border-white/[0.1] px-2.5 py-1 text-sm text-slate-100 text-right tabular-nums"
              />
            </label>
          </div>

          <div className="rounded-2xl border border-white/[0.07] bg-[#111622] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex p-0.5 rounded-lg bg-[#0B0F17] border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => patch({ petCarouselMode: "all" })}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                    settings.petCarouselMode !== "custom"
                      ? "bg-white/[0.12] text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {t("pet.carousel.modeAll")}
                </button>
                <button
                  type="button"
                  onClick={() => patch({ petCarouselMode: "custom" })}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition ${
                    settings.petCarouselMode === "custom"
                      ? "bg-white/[0.12] text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {t("pet.carousel.modeCustom")} ({selectedIds.length})
                </button>
              </div>

              {settings.petCarouselMode === "custom" && (
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={carouselSearch}
                      onChange={(e) => setCarouselSearch(e.target.value)}
                      placeholder={t("pet.carousel.search")}
                      className="pl-8 pr-2.5 py-1 rounded-lg bg-[#0B0F17] border border-white/[0.09] text-xs text-slate-100 w-44 focus:outline-none focus:border-slate-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      patch({ petCarouselAccountIds: enabledAccounts.map((a) => a.id) })
                    }
                    className="px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.1] text-xs text-slate-300"
                  >
                    {t("pet.carousel.selectAll")}
                  </button>
                  <button
                    type="button"
                    onClick={() => patch({ petCarouselAccountIds: [] })}
                    className="px-2 py-1 rounded-md bg-white/[0.04] hover:bg-white/[0.09] text-xs text-slate-400"
                  >
                    {t("pet.carousel.clear")}
                  </button>
                </div>
              )}
            </div>

            {settings.petCarouselMode === "custom" && (
              <div className="space-y-1.5 max-h-[380px] overflow-y-auto pr-1">
                {filteredCarouselAccounts.map((acc) => {
                  const idx = selectedIds.indexOf(acc.id);
                  const checked = idx >= 0;
                  return (
                    <div
                      key={acc.id}
                      className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 transition ${
                        checked
                          ? "border-sky-400/40 bg-sky-500/[0.06]"
                          : "border-white/[0.06] bg-[#0B0F17]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleCarouselId(acc.id)}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                      >
                        {checked ? (
                          <CheckSquare className="w-4 h-4 text-sky-400 shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-600 shrink-0" />
                        )}
                        <span className="text-xs font-medium text-slate-100 truncate">
                          {acc.label}
                        </span>
                        <span className="text-[11px] text-slate-500 shrink-0">
                          {acc.providerName}
                        </span>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-mono text-slate-300 tabular-nums">
                          {formatAccountCompactMetric(acc, settings.quotaDisplayMode)}
                        </span>
                        {checked && (
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => moveCarouselId(acc.id, -1)}
                              disabled={idx === 0}
                              className="p-1 rounded hover:bg-white/[0.08] text-slate-400 disabled:opacity-30"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveCarouselId(acc.id, 1)}
                              disabled={idx === selectedIds.length - 1}
                              className="p-1 rounded hover:bg-white/[0.08] text-slate-400 disabled:opacity-30"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
