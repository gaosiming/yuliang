import React, { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import * as PIXI from "pixi.js";
import {
  Check,
  Copy,
  Eye,
  FlaskConical,
  Gauge,
  ImagePlus,
  Layers,
  Lock,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Sparkles,
  Unlock,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import {
  BUILTIN_STARFLEET_ID,
  PET_ACTIONS,
  PET_MOODS,
  resolveBuiltInMascotId,
  type BuiltInMascotId,
  type PetActionId,
} from "./petMotion";
import { BroadcastDebugPanel } from "./BroadcastDebugPanel";
import { StarfleetMascot } from "./StarfleetMascot";
import { YuLiangMascot } from "./YuLiangMascot";
import type { CustomPetPackManifest, Live2DModelInfo, PetMood } from "../types";

export interface PetDebugPreviewPayload {
  mascot?: BuiltInMascotId;
  modelId?: string | null;
  mood: PetMood;
  action: PetActionId;
  lockAction: boolean;
  speedScale: number;
  cubismMotion?: { group: string; index: number } | null;
  cubismExpression?: string | null;
  clear?: boolean;
}

interface PetDebugStudioProps {
  standalone?: boolean;
  initialMascot?: BuiltInMascotId;
  initialTab?: "motion" | "broadcast";
  onClose?: () => void;
  onAppliedModelId?: (modelId: string | null) => void;
}

type BackdropMode = "ide_dark" | "web_light" | "checker" | "space";
type DebugTarget =
  | { kind: "builtin"; mascot: BuiltInMascotId }
  | { kind: "imported"; model: Live2DModelInfo }
  | { kind: "browser_local"; name: string; objectUrl: string; frames: number; fps: number };

interface ParsedCubismMeta {
  motions: Array<{ group: string; count: number }>;
  expressions: string[];
  hitAreas: string[];
}

type DebugLive2DModelHandle = PIXI.DisplayObject & {
  width: number;
  height: number;
  motion?: (group: string, index?: number) => Promise<boolean> | void;
  expression?: (id?: string | number) => Promise<boolean> | void;
  focus?: (x: number, y: number) => void;
};

const BACKDROP_MODES: Array<{ id: BackdropMode; label: string }> = [
  { id: "ide_dark", label: "深色 IDE 代码墙" },
  { id: "web_light", label: "白色文档网页墙" },
  { id: "checker", label: "透明棋盘格" },
  { id: "space", label: "深空星舰底" },
];

const STANDALONE_DEBUG_URL = "http://localhost:1420/pet-debug.html";

export const PetDebugStudio: React.FC<PetDebugStudioProps> = ({
  standalone = false,
  initialMascot = "starfleet",
  initialTab = "motion",
  onClose,
  onAppliedModelId,
}) => {
  const [studioTab, setStudioTab] = useState<"motion" | "broadcast">(initialTab);
  const [target, setTarget] = useState<DebugTarget>({ kind: "builtin", mascot: initialMascot });
  const [importedModels, setImportedModels] = useState<Live2DModelInfo[]>([]);
  const [selectedPack, setSelectedPack] = useState<CustomPetPackManifest | null>(null);
  const [cubismMeta, setCubismMeta] = useState<ParsedCubismMeta>({
    motions: [],
    expressions: [],
    hitAreas: [],
  });
  const [cubismRuntimeReady, setCubismRuntimeReady] = useState(false);
  const [cubismLoadError, setCubismLoadError] = useState<string | null>(null);

  const [mood, setMood] = useState<PetMood>("happy");
  const [action, setAction] = useState<PetActionId>("idle");
  const [lockAction, setLockAction] = useState(false);
  const [autoIdleActions, setAutoIdleActions] = useState(true);
  const [showAura, setShowAura] = useState(true);
  const [showMockTicker, setShowMockTicker] = useState(true);
  const [animated, setAnimated] = useState(true);
  const [speedScale, setSpeedScale] = useState(1.0);
  const [customScale, setCustomScale] = useState(1.0);
  const [customAnimOverride, setCustomAnimOverride] = useState<
    "pack" | "float" | "bounce" | "sway" | "none"
  >("pack");
  const [spritePaused, setSpritePaused] = useState(false);
  const [spriteFrame, setSpriteFrame] = useState(0);

  const [backdrop, setBackdrop] = useState<BackdropMode>("ide_dark");
  const [manualLook, setManualLook] = useState(false);
  const [lookX, setLookX] = useState(0);
  const [lookY, setLookY] = useState(0);
  const [liveSync, setLiveSync] = useState(false);
  const [lastTriggered, setLastTriggered] = useState<string>("idle");
  const [toast, setToast] = useState<string | null>(null);

  const cubismHostRef = useRef<HTMLDivElement | null>(null);
  const cubismModelRef = useRef<DebugLive2DModelHandle | null>(null);
  const localFileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 2400);
  };

  // Load imported Live2D / Custom Pack models when running inside Tauri
  useEffect(() => {
    if (!isTauriRuntime()) return;
    api
      .listLive2dModels()
      .then(setImportedModels)
      .catch(() => {});
  }, []);

  // Load custom pack manifest OR parse Cubism .model3.json + mount PixiJS when an imported model is chosen
  useEffect(() => {
    setSelectedPack(null);
    setCubismMeta({ motions: [], expressions: [], hitAreas: [] });
    setCubismRuntimeReady(false);
    setCubismLoadError(null);
    cubismModelRef.current = null;

    if (target.kind !== "imported") return;
    const model = target.model;

    if (model.cubismVersion === "custom_pack") {
      if (isTauriRuntime()) {
        api
          .getPetPackById(model.id)
          .then((pack) => {
            setSelectedPack(pack);
            setCustomScale(pack?.scale || 1.0);
            setSpriteFrame(0);
            setSpritePaused(false);
          })
          .catch(() => {});
      }
      return;
    }

    let cancelled = false;
    let app: PIXI.Application | null = null;

    const loadCubism = async () => {
      const src = isTauriRuntime() ? convertFileSrc(model.modelJsonPath) : model.modelJsonPath;

      // 1. Parse .model3.json / .model.json metadata for Motions, Expressions & HitAreas
      try {
        const res = await fetch(src);
        if (res.ok) {
          const json = await res.json();
          const refs = json?.FileReferences || json || {};
          const motionsRaw = refs.Motions || json?.motions || {};
          const motions: Array<{ group: string; count: number }> = Object.entries(motionsRaw).map(
            ([group, arr]) => ({
              group,
              count: Array.isArray(arr) ? arr.length : 1,
            })
          );
          const exprRaw = refs.Expressions || json?.expressions || [];
          const expressions: string[] = Array.isArray(exprRaw)
            ? exprRaw
                .map((e: { Name?: string; name?: string } | string) =>
                  typeof e === "string" ? e : e.Name || e.name || ""
                )
                .filter(Boolean)
            : [];
          const hitRaw = json?.HitAreas || json?.hit_areas || [];
          const hitAreas: string[] = Array.isArray(hitRaw)
            ? hitRaw
                .map((h: { Name?: string; name?: string; Id?: string } | string) =>
                  typeof h === "string" ? h : h.Name || h.name || h.Id || ""
                )
                .filter(Boolean)
            : [];
          if (!cancelled) {
            setCubismMeta({ motions, expressions, hitAreas });
          }
        }
      } catch {
        // ignore JSON inspect error if asset scope unavailable
      }

      // 2. Mount live PixiJS Live2DModel when runtime is injected
      const live2dNs = (
        window as unknown as {
          PIXI?: typeof PIXI & {
            live2d?: {
              Live2DModel: {
                from: (url: string) => Promise<DebugLive2DModelHandle>;
              };
            };
          };
        }
      ).PIXI?.live2d;

      if (!live2dNs?.Live2DModel || !cubismHostRef.current) {
        if (!cancelled) {
          setCubismLoadError(
            "未检测到 window.PIXI.live2d 运行时（Cubism Core SDK），已解析模型动作清单，引入 pixi-live2d-display 后即可直接实时渲染与触发动作。"
          );
        }
        return;
      }

      try {
        app = new PIXI.Application({
          width: 210,
          height: 210,
          backgroundAlpha: 0,
          antialias: true,
        });
        if (cancelled || !cubismHostRef.current) return;
        cubismHostRef.current.innerHTML = "";
        cubismHostRef.current.appendChild(app.view as HTMLCanvasElement);

        const liveModel = await live2dNs.Live2DModel.from(src);
        if (cancelled || !app) return;
        const baseScale = Math.min(
          190 / Math.max(liveModel.width, 1),
          190 / Math.max(liveModel.height, 1)
        );
        liveModel.scale.set(baseScale * customScale);
        liveModel.x = 105 - (liveModel.width * baseScale * customScale) / 2;
        liveModel.y = 105 - (liveModel.height * baseScale * customScale) / 2;
        app.stage.addChild(liveModel);
        cubismModelRef.current = liveModel;
        setCubismRuntimeReady(true);
      } catch (err) {
        if (!cancelled) {
          setCubismLoadError(`Live2D 模型加载失败：${String(err)}`);
        }
      }
    };

    loadCubism();
    return () => {
      cancelled = true;
      cubismModelRef.current = null;
      if (app) app.destroy(true);
    };
  }, [target, customScale]);

  // Apply LookAt focus to mounted Cubism model when manual sliders change
  useEffect(() => {
    if (!cubismModelRef.current?.focus) return;
    cubismModelRef.current.focus(105 + lookX * 90, 105 + lookY * 90);
  }, [lookX, lookY]);

  // Sprite sheet auto-advance for custom packs or local browser sprite sheet preview
  const activeSpriteFrames = useMemo(() => {
    if (target.kind === "browser_local") return target.frames;
    if (selectedPack?.packType === "sprite_sheet") {
      return selectedPack.spriteSheet?.frames || 1;
    }
    return 1;
  }, [target, selectedPack]);

  const activeSpriteFps = useMemo(() => {
    if (target.kind === "browser_local") return target.fps;
    if (selectedPack?.packType === "sprite_sheet") {
      return selectedPack.spriteSheet?.fps || 6;
    }
    return 6;
  }, [target, selectedPack]);

  useEffect(() => {
    if (!animated || spritePaused || activeSpriteFrames <= 1) return;
    const ms = Math.max(24, Math.floor(1000 / Math.max(1, activeSpriteFps * speedScale)));
    const id = window.setInterval(() => {
      setSpriteFrame((f) => (f + 1) % activeSpriteFrames);
    }, ms);
    return () => window.clearInterval(id);
  }, [animated, spritePaused, activeSpriteFrames, activeSpriteFps, speedScale]);

  const pushToLivePet = async (payload: PetDebugPreviewPayload) => {
    if (!isTauriRuntime()) return;
    try {
      await emit("pet://debug-preview", payload);
    } catch {
      // ignore if pet window is closed
    }
  };

  useEffect(() => {
    if (!liveSync) return;
    if (target.kind === "builtin") {
      pushToLivePet({ mascot: target.mascot, mood, action, lockAction, speedScale });
    } else if (target.kind === "imported") {
      pushToLivePet({ modelId: target.model.id, mood, action, lockAction, speedScale });
    }
  }, [liveSync, target, mood, action, lockAction, speedScale]);

  // Clear live debug override when unmounting if liveSync was active
  useEffect(() => {
    return () => {
      if (liveSync && isTauriRuntime()) {
        emit("pet://debug-preview", {
          mood: "happy",
          action: "idle",
          lockAction: false,
          speedScale: 1,
          clear: true,
        }).catch(() => {});
      }
    };
  }, [liveSync]);

  const handleSelectAction = (nextAction: PetActionId) => {
    setAction(nextAction);
    setLastTriggered(nextAction);
    if (isTauriRuntime() && liveSync && target.kind === "builtin") {
      pushToLivePet({
        mascot: target.mascot,
        mood,
        action: nextAction,
        lockAction,
        speedScale,
      });
    }
    if (!lockAction && nextAction !== "idle") {
      const meta = PET_ACTIONS.find((a) => a.id === nextAction);
      const ms = Math.round((meta?.durationMs ?? 2000) / Math.max(0.4, speedScale));
      window.setTimeout(() => {
        setAction((cur) => (cur === nextAction ? "idle" : cur));
      }, ms);
    }
  };

  const handleTriggerCubismMotion = (group: string, index: number) => {
    setLastTriggered(`motion:${group}#${index}`);
    cubismModelRef.current?.motion?.(group, index);
    if (isTauriRuntime() && liveSync && target.kind === "imported") {
      pushToLivePet({
        modelId: target.model.id,
        mood,
        action: "idle",
        lockAction,
        speedScale,
        cubismMotion: { group, index },
      });
    }
  };

  const handleTriggerCubismExpression = (expr: string) => {
    setLastTriggered(`expr:${expr}`);
    cubismModelRef.current?.expression?.(expr);
    if (isTauriRuntime() && liveSync && target.kind === "imported") {
      pushToLivePet({
        modelId: target.model.id,
        mood,
        action: "idle",
        lockAction,
        speedScale,
        cubismExpression: expr,
      });
    }
  };

  const handleApplyToRealPet = async () => {
    if (target.kind === "browser_local") return;
    const modelId =
      target.kind === "builtin"
        ? target.mascot === "starfleet"
          ? BUILTIN_STARFLEET_ID
          : null
        : target.model.id;
    if (isTauriRuntime()) {
      await api.selectLive2dModel(modelId);
    }
    onAppliedModelId?.(modelId);
    const name =
      target.kind === "builtin"
        ? target.mascot === "starfleet"
          ? "星巡机甲 Nova-7"
          : "粮宝"
        : target.model.name;
    showToast(`已切换桌面桌宠为「${name}」`);
  };

  const handleCopyStandaloneUrl = async () => {
    try {
      await navigator.clipboard.writeText(STANDALONE_DEBUG_URL);
      showToast(`已复制独立调试地址：${STANDALONE_DEBUG_URL}`);
    } catch {
      showToast(`浏览器访问：${STANDALONE_DEBUG_URL}`);
    }
  };

  const handlePickLocalBrowserImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setTarget({
      kind: "browser_local",
      name: file.name,
      objectUrl: url,
      frames: 1,
      fps: 6,
    });
    setSpriteFrame(0);
    setSpritePaused(false);
    setCustomScale(1.0);
    showToast(`已载入本地预览素材：${file.name}`);
  };

  const handleReset = () => {
    setMood("happy");
    setAction("idle");
    setLockAction(false);
    setSpeedScale(1);
    setCustomScale(1);
    setCustomAnimOverride("pack");
    setSpritePaused(false);
    setSpriteFrame(0);
    setManualLook(false);
    setLookX(0);
    setLookY(0);
    setAnimated(true);
    setShowAura(true);
    if (liveSync) {
      pushToLivePet({
        mood: "happy",
        action: "idle",
        lockAction: false,
        speedScale: 1,
        clear: true,
      });
      setLiveSync(false);
    }
  };

  const activeTargetLabel =
    target.kind === "builtin"
      ? target.mascot === "starfleet"
        ? "Nova-7 星巡机甲"
        : "LiangBao 粮宝"
      : target.kind === "imported"
      ? `${target.model.name} (${target.model.cubismVersion})`
      : `本地素材: ${target.name}`;

  const renderCustomPackPreview = () => {
    if (!selectedPack) return null;
    const rawPath =
      (mood === "alert" && selectedPack.states.alert) ||
      (mood === "sleepy" && selectedPack.states.sleepy) ||
      (mood === "celebrate" && selectedPack.states.celebrate) ||
      (mood === "offline" && selectedPack.states.offline) ||
      (mood === "happy" && selectedPack.states.happy) ||
      selectedPack.states.idle;
    const imgSrc = isTauriRuntime() ? convertFileSrc(rawPath) : rawPath;
    const effAnim =
      customAnimOverride === "pack" ? selectedPack.animation : customAnimOverride;
    const animCls = !animated
      ? ""
      : effAnim === "bounce"
      ? "animate-pet-bounce"
      : effAnim === "sway"
      ? "animate-pet-sway"
      : effAnim === "none"
      ? ""
      : "animate-pet-float";

    if (selectedPack.packType === "sprite_sheet" && activeSpriteFrames > 1) {
      const posPct = (spriteFrame / (activeSpriteFrames - 1)) * 100;
      return (
        <div
          style={{
            transform: `scale(${customScale})`,
            ["--pet-speed" as string]: String(speedScale),
          }}
          className={`w-40 h-40 flex items-center justify-center ${animCls}`}
        >
          <div
            className="w-36 h-36"
            style={{
              backgroundImage: `url("${imgSrc}")`,
              backgroundRepeat: "no-repeat",
              backgroundSize: `${activeSpriteFrames * 100}% 100%`,
              backgroundPosition: `${posPct}% 0%`,
            }}
          />
        </div>
      );
    }

    return (
      <div
        style={{
          transform: `scale(${customScale})`,
          ["--pet-speed" as string]: String(speedScale),
        }}
        className={`w-40 h-40 flex items-center justify-center ${animCls}`}
      >
        <img
          src={imgSrc}
          alt={selectedPack.name}
          draggable={false}
          className="max-w-[152px] max-h-[152px] object-contain pointer-events-none"
        />
      </div>
    );
  };

  const renderBrowserLocalPreview = () => {
    if (target.kind !== "browser_local") return null;
    const effAnim = customAnimOverride === "pack" ? "float" : customAnimOverride;
    const animCls = !animated
      ? ""
      : effAnim === "bounce"
      ? "animate-pet-bounce"
      : effAnim === "sway"
      ? "animate-pet-sway"
      : effAnim === "none"
      ? ""
      : "animate-pet-float";

    if (target.frames > 1) {
      const posPct = (spriteFrame / (target.frames - 1)) * 100;
      return (
        <div
          style={{
            transform: `scale(${customScale})`,
            ["--pet-speed" as string]: String(speedScale),
          }}
          className={`w-40 h-40 flex items-center justify-center ${animCls}`}
        >
          <div
            className="w-36 h-36"
            style={{
              backgroundImage: `url("${target.objectUrl}")`,
              backgroundRepeat: "no-repeat",
              backgroundSize: `${target.frames * 100}% 100%`,
              backgroundPosition: `${posPct}% 0%`,
            }}
          />
        </div>
      );
    }

    return (
      <div
        style={{
          transform: `scale(${customScale})`,
          ["--pet-speed" as string]: String(speedScale),
        }}
        className={`w-40 h-40 flex items-center justify-center ${animCls}`}
      >
        <img
          src={target.objectUrl}
          alt={target.name}
          draggable={false}
          className="max-w-[152px] max-h-[152px] object-contain pointer-events-none"
        />
      </div>
    );
  };

  const stageContent = (
    <div
      className={`bg-slate-950 border border-slate-800 shadow-2xl flex flex-col overflow-hidden ${
        standalone ? "w-full min-h-screen" : "rounded-2xl w-full max-w-5xl max-h-[90vh]"
      }`}
    >
      {/* Top Dev Studio Header */}
      <div className="px-5 py-3.5 border-b border-slate-800/90 bg-slate-900/80 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center text-cyan-300">
            <FlaskConical className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-white">
                余粮 Live2D / 桌宠动作预览调试器
              </h2>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-amber-500/20 text-amber-300 border border-amber-400/40">
                {standalone ? "STANDALONE DEV" : "IN-APP DEV"}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              主面板联调 & 浏览器独立热更新双入口 · 支持内置双形象、导入 Cubism 模型与自定义精灵表逐帧调试
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {toast && (
            <span className="text-xs text-emerald-300 bg-emerald-500/15 border border-emerald-400/30 px-2.5 py-1 rounded-lg flex items-center gap-1">
              <Check className="w-3.5 h-3.5" />
              {toast}
            </span>
          )}
          {!standalone && (
            <button
              type="button"
              onClick={handleCopyStandaloneUrl}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
              title="复制独立浏览器热更新调试页 URL"
            >
              <Copy className="w-3.5 h-3.5 text-cyan-300" />
              复制 /pet-debug.html
            </button>
          )}
          <button
            type="button"
            onClick={handleReset}
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            重置状态
          </button>
          {isTauriRuntime() && target.kind !== "browser_local" && (
            <button
              type="button"
              onClick={handleApplyToRealPet}
              className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              设为当前桌宠
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white"
              title="关闭调试器"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Studio Sub-Navigation Tabs */}
      <div className="px-5 py-2 border-b border-slate-800/80 bg-slate-900/50 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setStudioTab("motion")}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
            studioTab === "motion"
              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/50"
              : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/70"
          }`}
        >
          🎭 桌宠动作与 Live2D 调试
        </button>
        <button
          type="button"
          onClick={() => setStudioTab("broadcast")}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
            studioTab === "broadcast"
              ? "bg-amber-500/20 text-amber-200 border border-amber-400/50"
              : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/70"
          }`}
        >
          📡 服务广播与安全调试（鉴权 / 交互回执 / 下一级跳转）
        </button>
      </div>

      {/* Main Split Workspace */}
      {studioTab === "broadcast" ? (
        <BroadcastDebugPanel />
      ) : (
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-y-auto">
        {/* Left: Interactive Live Preview Stage */}
        <div className="lg:col-span-6 p-4 flex flex-col gap-3 border-b lg:border-b-0 lg:border-r border-slate-800/80">
          {/* Backdrop Switcher */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              置顶背景模拟
            </span>
            <div className="flex items-center gap-1 flex-wrap">
              {BACKDROP_MODES.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setBackdrop(b.id)}
                  className={`px-2 py-1 rounded-md text-[11px] transition ${
                    backdrop === b.id
                      ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/50"
                      : "bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200"
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          {/* Simulated Always-On-Top Stage Canvas */}
          <div
            className={`relative flex-1 min-h-[370px] rounded-2xl border border-slate-700/80 overflow-hidden flex flex-col items-center justify-center p-4 ${
              backdrop === "web_light"
                ? "bg-white text-slate-900"
                : backdrop === "ide_dark"
                ? "bg-[#111521] text-slate-300"
                : backdrop === "space"
                ? "bg-gradient-to-br from-[#020617] via-[#0F172A] to-[#1E1B4B] text-slate-200"
                : "bg-slate-900"
            }`}
            style={
              backdrop === "checker"
                ? {
                    backgroundImage:
                      "linear-gradient(45deg, #1e293b 25%, transparent 25%), linear-gradient(-45deg, #1e293b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1e293b 75%), linear-gradient(-45deg, transparent 75%, #1e293b 75%)",
                    backgroundSize: "20px 20px",
                    backgroundPosition: "0 0, 0 10px, 10px -10px, -10px 0px",
                  }
                : undefined
            }
          >
            {/* Background Dense Text Simulation */}
            {backdrop === "ide_dark" && (
              <pre
                aria-hidden="true"
                className="pointer-events-none select-none absolute inset-0 p-4 text-[11px] leading-5 font-mono text-slate-400/75 overflow-hidden whitespace-pre-wrap"
              >
{`pub async fn refresh_all_quotas(state: &AppState) -> Result<Vec<QuotaSnapshot>> {
  let accounts = state.storage.list_accounts()?; // Claude Code / Codex / Antigravity
  for acc in accounts.iter().filter(|a| a.enabled) {
    let dual = resolve_dual_quota_windows(acc); // 5h rolling + 1w weekly window
    tracing::info!(account = %acc.label, rem = ?dual.five_hour, "synced");
  }
  // Verify always-on-top mascot & ticker contrast over dense dark syntax text
  let summary = compute_dashboard_summary(&accounts, &settings);
  bridge_hub.publish("quotas-updated", &summary);
  Ok(accounts)
}
const PetStage = () => <StarfleetMascot mood="happy" interactive autoIdleActions />;
// 0x22D3EE | 0x38BDF8 | 5h: 88% (↻3h12m) | 1w: 74% (↻4d8h) | Tokens: 1.42M`}
              </pre>
            )}
            {backdrop === "web_light" && (
              <div
                aria-hidden="true"
                className="pointer-events-none select-none absolute inset-0 p-5 text-xs leading-6 text-slate-800/80 overflow-hidden space-y-2"
              >
                <div className="font-bold text-base text-slate-900">
                  浅色文档 / 网页密集文字背景测试（验证置顶贴纸边与轮播窗零透字）
                </div>
                <p>
                  当余粮桌宠与底部额度轮播窗处于始终置顶状态时，即使覆盖在纯白网页、飞书文档、Notion
                  或 Markdown 阅读器的高密度黑色文字上方，双层模切贴纸轮廓与 100% 不透明深色卡片也应当保持清晰边界，不与背后正文重叠混杂。
                </p>
                <p className="font-mono text-[11px] text-slate-700">
                  Claude Code Max 5h 剩余 86% · OpenAI Codex 1w 剩余 72% · Antigravity Gemini/Claude 100% · DeepSeek ¥48.20 · Kimi ¥31.50
                </p>
                <p>
                  移动鼠标观察桌宠实时视线跟随（LookAt），点击桌宠本身也可直接触发趣味互动动作，或在右侧控制台锁定任意动作逐帧微调。
                </p>
              </div>
            )}

            {/* Status Pill Overlay */}
            <div className="absolute top-3 left-3 z-20 flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-950/90 text-cyan-300 border border-slate-700/90">
                {activeTargetLabel} · {mood} · {lastTriggered}
              </span>
            </div>

            {/* Interactive Pet Widget (Exact 1:1 Desktop Floating Proportions) */}
            <div className="relative z-10 flex flex-col items-center">
              <div className="w-[210px] h-[196px] flex items-center justify-center cursor-pointer relative">
                {target.kind === "builtin" &&
                  (target.mascot === "starfleet" ? (
                    <StarfleetMascot
                      mood={mood}
                      sizeClass="w-[196px] h-[184px]"
                      showAura={showAura}
                      animated={animated}
                      interactive={!manualLook}
                      autoIdleActions={autoIdleActions && !lockAction}
                      action={action === "idle" && !lockAction ? null : action}
                      lookOverride={manualLook ? { x: lookX, y: lookY } : null}
                      speedScale={speedScale}
                      onActionTriggered={(a) => setLastTriggered(a)}
                    />
                  ) : (
                    <YuLiangMascot
                      mood={mood}
                      sizeClass="w-[196px] h-[184px]"
                      showAura={showAura}
                      animated={animated}
                      interactive={!manualLook}
                      autoIdleActions={autoIdleActions && !lockAction}
                      action={action === "idle" && !lockAction ? null : action}
                      lookOverride={manualLook ? { x: lookX, y: lookY } : null}
                      speedScale={speedScale}
                      onActionTriggered={(a) => setLastTriggered(a)}
                    />
                  ))}

                {target.kind === "imported" && target.model.cubismVersion === "custom_pack" && (
                  renderCustomPackPreview()
                )}

                {target.kind === "imported" && target.model.cubismVersion !== "custom_pack" && (
                  <div className="w-full h-full flex items-center justify-center relative">
                    <div
                      ref={cubismHostRef}
                      className={`w-[210px] h-[210px] flex items-center justify-center ${
                        cubismRuntimeReady ? "opacity-100" : "opacity-0 pointer-events-none"
                      }`}
                    />
                    {!cubismRuntimeReady && (
                      <div className="absolute inset-2 rounded-xl bg-slate-950/90 border border-slate-700 p-3 flex flex-col items-center justify-center text-center gap-1.5">
                        <div className="text-xs font-semibold text-cyan-300">
                          Cubism 模型：{target.model.name}
                        </div>
                        <div className="text-[10px] text-slate-300 leading-relaxed">
                          {cubismLoadError || "正在解析 .model3.json..."}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {target.kind === "browser_local" && renderBrowserLocalPreview()}
              </div>

              {showMockTicker && (
                <div className="-mt-3 w-[260px] rounded-2xl bg-gradient-to-b from-[#131C31] to-[#080D1A] border border-slate-300/35 shadow-[0_6px_14px_rgba(0,0,0,0.72),0_0_0_1.5px_rgba(2,6,23,0.96),inset_0_1px_0_rgba(255,255,255,0.18)] px-2.5 py-1.5 select-none">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            mood === "alert"
                              ? "bg-rose-500 animate-pulse"
                              : mood === "sleepy"
                              ? "bg-amber-400"
                              : mood === "offline"
                              ? "bg-slate-400"
                              : "bg-emerald-400"
                          }`}
                        />
                        <span className="text-[11px] font-semibold text-white truncate">
                          Claude Code Max (预览模拟)
                        </span>
                      </div>
                      <span className="text-xs font-bold tabular-nums text-emerald-300">
                        {mood === "alert" ? "4%" : mood === "sleepy" ? "18%" : "88%"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="flex-1 px-1.5 py-0.5 rounded-md border border-cyan-400/55 bg-[#0D2537] text-cyan-100 text-[9px] font-mono flex justify-between">
                        <span>
                          ⚡5h <strong className="text-white">88%</strong>
                        </span>
                        <span>↻3h12m</span>
                      </span>
                      <span className="flex-1 px-1.5 py-0.5 rounded-md border border-indigo-400/55 bg-[#191D3D] text-indigo-100 text-[9px] font-mono flex justify-between">
                        <span>
                          📅1w <strong className="text-white">74%</strong>
                        </span>
                        <span>↻4d8h</span>
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="absolute bottom-2.5 right-3 z-20 text-[10px] px-2 py-0.5 rounded bg-slate-950/85 text-slate-300 border border-slate-700/80">
              提示：移动鼠标可测视线追踪 · 点击内置角色触发随机动作
            </div>
          </div>
        </div>

        {/* Right: Controls Panel */}
        <div className="lg:col-span-6 p-4 space-y-4 overflow-y-auto">
          {/* 1. Mascot / Imported Live2D Model Selector */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                1. 选择调试形象 / 导入模型
              </span>
              <button
                type="button"
                onClick={() => localFileInputRef.current?.click()}
                className="px-2 py-1 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[10px] text-cyan-300 flex items-center gap-1"
                title="直接在浏览器中载入任意本地透明图 / 精灵表进行预览调试"
              >
                <ImagePlus className="w-3 h-3" />
                载入本地图片试看
              </button>
              <input
                ref={localFileInputRef}
                type="file"
                accept="image/png,image/webp,image/gif,image/svg+xml,image/jpeg"
                onChange={handlePickLocalBrowserImage}
                className="hidden"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTarget({ kind: "builtin", mascot: "starfleet" })}
                className={`p-2.5 rounded-xl border text-left transition ${
                  target.kind === "builtin" && target.mascot === "starfleet"
                    ? "border-cyan-400/70 bg-cyan-500/15"
                    : "border-slate-800 bg-slate-900/70 hover:border-slate-700"
                }`}
              >
                <div className="text-xs font-bold text-white flex items-center justify-between">
                  <span>🚀 星巡机甲 · Nova-7</span>
                  {target.kind === "builtin" && target.mascot === "starfleet" && (
                    <span className="text-[10px] text-cyan-300">调试中</span>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  星际战队战术机甲 · 翼展推进 + 全息环 + OLED
                </div>
              </button>

              <button
                type="button"
                onClick={() => setTarget({ kind: "builtin", mascot: "liangbao" })}
                className={`p-2.5 rounded-xl border text-left transition ${
                  target.kind === "builtin" && target.mascot === "liangbao"
                    ? "border-amber-400/70 bg-amber-500/15"
                    : "border-slate-800 bg-slate-900/70 hover:border-slate-700"
                }`}
              >
                <div className="text-xs font-bold text-white flex items-center justify-between">
                  <span>🐹 粮宝 · LiangBao</span>
                  {target.kind === "builtin" && target.mascot === "liangbao" && (
                    <span className="text-[10px] text-amber-300">调试中</span>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  囤 Token 仓鼠 · 独立抖耳 + 弹性稻穗 + 炫饭
                </div>
              </button>
            </div>

            {/* Imported Live2D Cubism & Custom Pet Packs (Tauri Dev Mode) */}
            {importedModels.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] text-slate-400">
                  已导入的 Live2D 模型 / 自定义素材包（{importedModels.length}）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {importedModels.map((m) => {
                    const active = target.kind === "imported" && target.model.id === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setTarget({ kind: "imported", model: m })}
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center gap-1.5 transition ${
                          active
                            ? "border-indigo-400/75 bg-indigo-500/20 text-white"
                            : "border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700"
                        }`}
                      >
                        <span className="font-medium">{m.name}</span>
                        <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-slate-800 text-cyan-300">
                          {m.cubismVersion === "custom_pack" ? "素材包" : m.cubismVersion}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 2. Action Trigger Matrix (Adapts to Built-in vs Cubism vs Custom Pack/Sprite Sheet) */}
          {target.kind === "builtin" ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Play className="w-3.5 h-3.5 text-cyan-400" />
                  2. 动作触发器（8 种内置动态）
                </span>
                <button
                  type="button"
                  onClick={() => setLockAction((v) => !v)}
                  className={`px-2 py-0.5 rounded-md text-[11px] flex items-center gap-1 border transition ${
                    lockAction
                      ? "bg-amber-500/20 text-amber-200 border-amber-400/50"
                      : "bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200"
                  }`}
                  title="锁定后动作将持续循环播放，方便逐帧调试"
                >
                  {lockAction ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  {lockAction ? "已锁定循环" : "单次播放"}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {PET_ACTIONS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => handleSelectAction(a.id)}
                    title={a.description}
                    className={`px-2.5 py-2 rounded-xl border text-left transition ${
                      action === a.id
                        ? "border-cyan-400/75 bg-cyan-500/20 text-white"
                        : "border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700 hover:text-white"
                    }`}
                  >
                    <div className="text-[11px] font-semibold truncate">{a.shortLabel}</div>
                    <div className="text-[9px] font-mono text-slate-400 truncate mt-0.5">{a.id}</div>
                  </button>
                ))}
              </div>
            </div>
          ) : target.kind === "imported" && target.model.cubismVersion !== "custom_pack" ? (
            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
              <div className="text-xs font-semibold text-cyan-200">
                2. Live2D Cubism 动作与表情调试器
              </div>
              {cubismMeta.motions.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">Motion 动作分组</div>
                  <div className="flex flex-wrap gap-1.5">
                    {cubismMeta.motions.flatMap((m) =>
                      Array.from({ length: Math.min(m.count, 8) }, (_, idx) => (
                        <button
                          key={`${m.group}-${idx}`}
                          type="button"
                          onClick={() => handleTriggerCubismMotion(m.group, idx)}
                          className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-cyan-500/20 border border-slate-700 hover:border-cyan-400/50 text-[11px] text-slate-200 font-mono"
                        >
                          {m.group} #{idx}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500">未在该模型清单中检测到 Motion 分组</div>
              )}

              {cubismMeta.expressions.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">Expression 表情切换</div>
                  <div className="flex flex-wrap gap-1.5">
                    {cubismMeta.expressions.map((expr) => (
                      <button
                        key={expr}
                        type="button"
                        onClick={() => handleTriggerCubismExpression(expr)}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-indigo-500/20 border border-slate-700 hover:border-indigo-400/50 text-[11px] text-indigo-200"
                      >
                        {expr}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {cubismMeta.hitAreas.length > 0 && (
                <div className="text-[11px] text-slate-400">
                  HitAreas：{cubismMeta.hitAreas.join(" · ")}
                </div>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
              <div className="text-xs font-semibold text-cyan-200">
                2. 自定义素材包 / 精灵表调试控制
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {(["pack", "float", "bounce", "sway", "none"] as const).map((anim) => (
                  <button
                    key={anim}
                    type="button"
                    onClick={() => setCustomAnimOverride(anim)}
                    className={`px-2 py-1 rounded-lg text-[11px] border ${
                      customAnimOverride === anim
                        ? "border-cyan-400/70 bg-cyan-500/20 text-white"
                        : "border-slate-700 bg-slate-800 text-slate-300"
                    }`}
                  >
                    {anim === "pack" ? "跟随素材默认" : anim}
                  </button>
                ))}
              </div>

              {target.kind === "browser_local" && (
                <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-300">
                  <label className="space-y-1">
                    <div>水平精灵帧数：{target.frames}</div>
                    <input
                      type="range"
                      min={1}
                      max={16}
                      value={target.frames}
                      onChange={(e) => {
                        const frames = Number(e.target.value);
                        setTarget({ ...target, frames });
                        setSpriteFrame(0);
                      }}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="space-y-1">
                    <div>帧率 FPS：{target.fps}</div>
                    <input
                      type="range"
                      min={1}
                      max={24}
                      value={target.fps}
                      onChange={(e) => setTarget({ ...target, fps: Number(e.target.value) })}
                      className="w-full accent-cyan-400"
                    />
                  </label>
                </div>
              )}

              {activeSpriteFrames > 1 && (
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSpritePaused((p) => !p)}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-cyan-300 flex items-center gap-1 shrink-0"
                  >
                    {spritePaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                    {spritePaused ? "继续" : "暂停逐帧"}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={activeSpriteFrames - 1}
                    value={spriteFrame}
                    onChange={(e) => {
                      setSpritePaused(true);
                      setSpriteFrame(Number(e.target.value));
                    }}
                    className="flex-1 accent-cyan-400"
                  />
                  <span className="text-[11px] font-mono text-slate-300 shrink-0">
                    {spriteFrame + 1}/{activeSpriteFrames}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* 3. Mood Switcher */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-200">3. 额度情绪状态（6 种）</div>
            <div className="grid grid-cols-3 gap-1.5">
              {PET_MOODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMood(m.id)}
                  title={m.hint}
                  className={`px-2.5 py-1.5 rounded-xl border text-left transition ${
                    mood === m.id
                      ? "border-emerald-400/70 bg-emerald-500/15 text-emerald-100"
                      : "border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="text-[11px] font-semibold">{m.label}</div>
                  <div className="text-[9px] text-slate-400 truncate">{m.id}</div>
                </button>
              ))}
            </div>
          </div>

          {/* 4. Rig, Gaze, Scale & Speed Sliders */}
          <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-300 flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-cyan-400" />
                动画倍速：<strong className="font-mono text-cyan-300">{speedScale.toFixed(1)}x</strong>
              </span>
              <input
                type="range"
                min={0.4}
                max={2.0}
                step={0.1}
                value={speedScale}
                onChange={(e) => setSpeedScale(Number(e.target.value))}
                className="w-40 accent-cyan-400"
              />
            </div>

            {target.kind !== "builtin" && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-slate-300">
                  模型缩放：<strong className="font-mono text-cyan-300">{customScale.toFixed(2)}x</strong>
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={1.8}
                  step={0.05}
                  value={customScale}
                  onChange={(e) => setCustomScale(Number(e.target.value))}
                  className="w-40 accent-cyan-400"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="text-xs text-slate-300 flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualLook}
                  onChange={(e) => setManualLook(e.target.checked)}
                  className="accent-cyan-400"
                />
                <Eye className="w-3.5 h-3.5 text-cyan-400" />
                手动控制视线 LookAt（取消则鼠标跟随）
              </label>
            </div>

            {manualLook && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <label className="text-[11px] text-slate-400 space-y-1">
                  <div>
                    水平 X: <span className="font-mono text-cyan-300">{lookX.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={lookX}
                    onChange={(e) => setLookX(Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="text-[11px] text-slate-400 space-y-1">
                  <div>
                    垂直 Y: <span className="font-mono text-cyan-300">{lookY.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={lookY}
                    onChange={(e) => setLookY(Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </label>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] text-slate-300">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAura}
                  onChange={(e) => setShowAura(e.target.checked)}
                  className="accent-cyan-400"
                />
                光晕 + 模切贴纸描边
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showMockTicker}
                  onChange={(e) => setShowMockTicker(e.target.checked)}
                  className="accent-cyan-400"
                />
                显示模拟余粮轮播窗
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={animated}
                  onChange={(e) => setAnimated(e.target.checked)}
                  className="accent-cyan-400"
                />
                启用骨骼与粒子动画
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoIdleActions}
                  onChange={(e) => setAutoIdleActions(e.target.checked)}
                  className="accent-cyan-400"
                />
                自动待机随机微动作
              </label>
            </div>
          </div>

          {/* 5. Live Desktop Sync (Tauri Dev Mode) */}
          {isTauriRuntime() && target.kind !== "browser_local" && (
            <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-cyan-200 flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5" />
                  实时联调桌面悬浮窗（Live Sync）
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  开启后，情绪、动作、Cubism Motion/Expression 会实时同步到桌面置顶桌宠窗口
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = !liveSync;
                  setLiveSync(next);
                  if (!next) {
                    pushToLivePet({
                      mood: "happy",
                      action: "idle",
                      lockAction: false,
                      speedScale: 1,
                      clear: true,
                    });
                  }
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition ${
                  liveSync
                    ? "bg-emerald-500 text-slate-950"
                    : "bg-slate-800 hover:bg-slate-700 text-cyan-200 border border-cyan-500/40"
                }`}
              >
                {liveSync ? "联调中 · 点击停止" : "开启实时同步"}
              </button>
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  );

  if (standalone) {
    return stageContent;
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-5xl">
        {stageContent}
      </div>
    </div>
  );
};

export { resolveBuiltInMascotId };
