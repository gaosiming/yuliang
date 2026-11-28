import React, { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { EyeOff, LayoutDashboard, RefreshCw, Sparkles } from "lucide-react";
import * as PIXI from "pixi.js";
import { api, isTauriRuntime } from "../api";
import type {
  CustomPetPackManifest,
  Live2DModelInfo,
  PetAlertEvent,
  PetMood,
  PetStatePayload,
} from "../types";

declare global {
  interface Window {
    PIXI?: typeof PIXI & {
      live2d?: {
        Live2DModel: {
          from: (src: string) => Promise<PIXI.DisplayObject & {
            scale: { set: (n: number) => void };
            anchor?: { set: (x: number, y: number) => void };
            x: number;
            y: number;
            width: number;
            height: number;
          }>;
        };
      };
    };
  }
}

const DEFAULT_PET_STATE: PetStatePayload = {
  mood: "happy",
  headline: "LLM Dock 守护中",
  subtext: "双击我打开大模型账号总览",
  lowestAccountLabel: null,
  lowestPct: null,
  nextResetLabel: null,
  nextResetSeconds: null,
  offlineMode: false,
  activeModelId: null,
};

export const PetApp: React.FC = () => {
  const [petState, setPetState] = useState<PetStatePayload>(DEFAULT_PET_STATE);
  const [activeAlert, setActiveAlert] = useState<PetAlertEvent | null>(null);
  const [hovered, setHovered] = useState(false);
  const [activeModel, setActiveModel] = useState<Live2DModelInfo | null>(null);
  const [activePack, setActivePack] = useState<CustomPetPackManifest | null>(null);
  const [live2dLoaded, setLive2dLoaded] = useState(false);
  const [live2dNotice, setLive2dNotice] = useState<string | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const alertTimerRef = useRef<number | null>(null);

  const loadPetAndModel = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [state, models, pack] = await Promise.all([
        api.getPetState(),
        api.listLive2dModels(),
        api.getActivePetPack(),
      ]);
      setPetState(state);
      const found = state.activeModelId
        ? models.find((m) => m.id === state.activeModelId) || null
        : null;
      setActiveModel(found);
      setActivePack(pack);
    } catch {
      // ignore startup race
    }
  };

  useEffect(() => {
    loadPetAndModel();
    if (!isTauriRuntime()) return;

    const unsubs: Array<Promise<() => void>> = [
      listen<PetStatePayload>("pet://mood-update", (e) => {
        setPetState(e.payload);
      }),
      listen<PetAlertEvent>("pet://alert", (e) => {
        setActiveAlert(e.payload);
        if (alertTimerRef.current) window.clearTimeout(alertTimerRef.current);
        alertTimerRef.current = window.setTimeout(() => setActiveAlert(null), 9000);
      }),
      listen<Live2DModelInfo>("pet://model-changed", (e) => {
        setActiveModel(e.payload);
        api.getActivePetPack().then(setActivePack).catch(() => {});
      }),
      listen<CustomPetPackManifest>("pet://pack-updated", (e) => {
        setActivePack(e.payload);
      }),
      listen<string | null>("pet://model-selected", () => {
        loadPetAndModel();
      }),
    ];

    return () => {
      if (alertTimerRef.current) window.clearTimeout(alertTimerRef.current);
      unsubs.forEach((p) => p.then((fn) => fn()));
    };
  }, []);

  // Attempt to render user-imported Live2D Cubism model when runtime is present,
  // skipping when the active model is a generated Custom Asset Pet Pack.
  useEffect(() => {
    setLive2dLoaded(false);
    setLive2dNotice(null);
    if (!activeModel || activeModel.cubismVersion === "custom_pack" || !canvasHostRef.current) {
      return;
    }

    let app: PIXI.Application | null = null;
    let cancelled = false;

    const mountLive2D = async () => {
      if (!window.PIXI?.live2d?.Live2DModel) {
        setLive2dNotice(
          `已加载模型清单「${activeModel.name}」(${activeModel.cubismVersion})，当前使用内置守护形象渲染`
        );
        return;
      }
      try {
        const assetUrl = convertFileSrc(activeModel.modelJsonPath);
        app = new PIXI.Application({
          width: 220,
          height: 220,
          backgroundAlpha: 0,
          antialias: true,
        });
        if (cancelled || !canvasHostRef.current) return;
        canvasHostRef.current.innerHTML = "";
        canvasHostRef.current.appendChild(app.view as HTMLCanvasElement);

        const model = await window.PIXI.live2d.Live2DModel.from(assetUrl);
        if (cancelled) return;
        const scale = Math.min(200 / Math.max(model.width, 1), 200 / Math.max(model.height, 1));
        model.scale.set(scale);
        model.x = 110;
        model.y = 110;
        model.anchor?.set(0.5, 0.5);
        app.stage.addChild(model);
        setLive2dLoaded(true);
      } catch {
        setLive2dNotice(`模型「${activeModel.name}」加载回退至内置形象`);
      }
    };

    mountLive2D();
    return () => {
      cancelled = true;
      if (app) app.destroy(true);
    };
  }, [activeModel]);

  const handleMouseEnterBody = () => {
    setHovered(true);
    if (isTauriRuntime()) {
      api.setPetIgnoreCursor(false).catch(() => {});
    }
  };

  const handleMouseLeaveBody = () => {
    setHovered(false);
  };

  const handleStartDrag = async (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if (isTauriRuntime()) {
      try {
        await getCurrentWindow().startDragging();
      } catch {
        // ignore drag cancel
      }
    }
  };

  const handleOpenDashboard = () => {
    if (isTauriRuntime()) {
      api.showMainWindow().catch(() => {});
    }
  };

  const handleQuickRefresh = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriRuntime()) {
      api.refreshAllAccounts().catch(() => {});
    }
  };

  const handleHidePet = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriRuntime()) {
      api.togglePetWindow().catch(() => {});
    }
  };

  const effectiveMood: PetMood = activeAlert?.mood || petState.mood;

  const customLineForMood = activePack
    ? effectiveMood === "alert"
      ? activePack.lines.alert
      : effectiveMood === "sleepy"
      ? activePack.lines.sleepy
      : effectiveMood === "celebrate"
      ? activePack.lines.celebrate
      : effectiveMood === "offline"
      ? activePack.lines.offline
      : activePack.lines.happy
    : null;

  return (
    <div className="w-[280px] h-[340px] bg-transparent flex flex-col items-center justify-end pb-2 px-2 relative">
      {/* Floating Speech Bubble (Alerts or Hover Status) */}
      {(activeAlert || hovered) && (
        <div
          onMouseEnter={handleMouseEnterBody}
          className="animate-bubble-in mb-2 w-full rounded-2xl border border-slate-700/80 bg-slate-900/92 backdrop-blur-md px-3.5 py-2.5 shadow-xl text-left pointer-events-auto"
        >
          {activeAlert ? (
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-amber-300 flex items-center justify-between gap-1">
                <span className="truncate">{activeAlert.title}</span>
                <button
                  onClick={() => setActiveAlert(null)}
                  className="text-[10px] text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <p className="text-[11px] text-slate-200 leading-relaxed">{activeAlert.message}</p>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="text-xs font-semibold text-white truncate">
                {customLineForMood || petState.headline}
              </div>
              <div className="text-[11px] text-slate-300 truncate">{petState.subtext}</div>
              {live2dNotice && (
                <div className="text-[10px] text-cyan-300/90 truncate">{live2dNotice}</div>
              )}
              <div className="flex items-center gap-1.5 pt-1">
                <button
                  onClick={handleOpenDashboard}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 text-[10px] font-medium text-white"
                >
                  <LayoutDashboard className="w-3 h-3" /> 总览
                </button>
                <button
                  onClick={handleQuickRefresh}
                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200"
                  title="刷新额度"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
                <button
                  onClick={handleHidePet}
                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300"
                  title="隐藏桌宠"
                >
                  <EyeOff className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Interactive Live2D / Custom Asset Pack / Mascot Body */}
      <div
        onMouseEnter={handleMouseEnterBody}
        onMouseLeave={handleMouseLeaveBody}
        onMouseDown={handleStartDrag}
        onDoubleClick={handleOpenDashboard}
        className="relative w-[196px] h-[196px] flex items-center justify-center cursor-grab active:cursor-grabbing"
        title="拖拽移动 · 双击打开 LLM Dock 总览"
      >
        {/* Custom Live2D PixiJS Host */}
        <div
          ref={canvasHostRef}
          className={`absolute inset-0 flex items-center justify-center ${
            live2dLoaded ? "opacity-100" : "opacity-0 pointer-events-none"
          }`}
        />

        {/* Custom Generated Asset Pet Pack Renderer */}
        {!live2dLoaded && activePack && (
          <CustomPackRenderer pack={activePack} mood={effectiveMood} />
        )}

        {/* Built-in Interactive Mascot Dockie (always ready out of the box) */}
        {!live2dLoaded && !activePack && <BuiltinDockieMascot mood={effectiveMood} />}

        {/* Compact Status Pill Under Pet */}
        <div className="absolute -bottom-1 px-2.5 py-0.5 rounded-full bg-slate-900/90 border border-slate-700/80 shadow-lg flex items-center gap-1.5 text-[10px] text-slate-200">
          <MoodDot mood={effectiveMood} />
          <span className="font-medium max-w-[130px] truncate">
            {petState.lowestPct !== null
              ? `最低 ${petState.lowestPct.toFixed(0)}%`
              : activePack
              ? activePack.name
              : activeModel
              ? activeModel.name
              : "LLM Dock"}
          </span>
          {(activeModel || activePack) && <Sparkles className="w-2.5 h-2.5 text-cyan-400" />}
        </div>
      </div>
    </div>
  );
};

const CustomPackRenderer: React.FC<{ pack: CustomPetPackManifest; mood: PetMood }> = ({
  pack,
  mood,
}) => {
  const [frameIdx, setFrameIdx] = useState(0);
  const frames = pack.spriteSheet?.frames || 1;
  const fps = pack.spriteSheet?.fps || 6;

  useEffect(() => {
    if (pack.packType !== "sprite_sheet" || frames <= 1) return;
    const ms = Math.max(33, Math.floor(1000 / Math.max(1, fps)));
    const id = window.setInterval(() => {
      setFrameIdx((f) => (f + 1) % frames);
    }, ms);
    return () => window.clearInterval(id);
  }, [pack.packType, frames, fps]);

  const rawPath =
    (mood === "alert" && pack.states.alert) ||
    (mood === "sleepy" && pack.states.sleepy) ||
    (mood === "celebrate" && pack.states.celebrate) ||
    (mood === "offline" && pack.states.offline) ||
    (mood === "happy" && pack.states.happy) ||
    pack.states.idle;

  const imgSrc = isTauriRuntime() ? convertFileSrc(rawPath) : rawPath;
  const animCls =
    mood === "celebrate"
      ? "animate-pet-bounce"
      : pack.animation === "bounce"
      ? "animate-pet-bounce"
      : pack.animation === "sway"
      ? "animate-pet-sway"
      : pack.animation === "none"
      ? ""
      : "animate-pet-float";

  if (pack.packType === "sprite_sheet" && frames > 1) {
    const posPct = frames > 1 ? (frameIdx / (frames - 1)) * 100 : 0;
    return (
      <div
        className={`w-40 h-40 flex items-center justify-center ${animCls}`}
        style={{ transform: `scale(${pack.scale || 1})` }}
      >
        <div
          className="w-36 h-36 drop-shadow-[0_10px_22px_rgba(15,23,42,0.55)]"
          style={{
            backgroundImage: `url("${imgSrc}")`,
            backgroundRepeat: "no-repeat",
            backgroundSize: `${frames * 100}% 100%`,
            backgroundPosition: `${posPct}% 0%`,
          }}
        />
      </div>
    );
  }

  return (
    <div
      className={`w-40 h-40 flex items-center justify-center ${animCls}`}
      style={{ transform: `scale(${pack.scale || 1})` }}
    >
      <img
        src={imgSrc}
        alt={pack.name}
        draggable={false}
        className="max-w-[152px] max-h-[152px] object-contain drop-shadow-[0_10px_22px_rgba(15,23,42,0.55)] pointer-events-none"
      />
    </div>
  );
};

const MoodDot: React.FC<{ mood: PetMood }> = ({ mood }) => {
  const color =
    mood === "alert"
      ? "bg-rose-500 animate-pulse"
      : mood === "sleepy"
      ? "bg-amber-400"
      : mood === "celebrate"
      ? "bg-cyan-400 animate-ping"
      : mood === "offline"
      ? "bg-slate-400"
      : "bg-emerald-400";
  return <span className={`w-2 h-2 rounded-full ${color}`} />;
};

const BuiltinDockieMascot: React.FC<{ mood: PetMood }> = ({ mood }) => {
  const auraColor =
    mood === "alert"
      ? "from-rose-500/35 to-orange-500/20"
      : mood === "sleepy"
      ? "from-amber-400/30 to-indigo-500/20"
      : mood === "celebrate"
      ? "from-cyan-400/40 to-emerald-400/25"
      : mood === "offline"
      ? "from-slate-400/25 to-slate-600/20"
      : "from-indigo-500/35 to-cyan-400/25";

  const animClass = mood === "celebrate" ? "animate-pet-bounce" : "animate-pet-float";

  return (
    <div className={`relative w-40 h-40 flex items-center justify-center ${animClass}`}>
      {/* Ambient Aura */}
      <div
        className={`absolute inset-4 rounded-full bg-gradient-to-tr ${auraColor} blur-xl`}
      />
      <svg
        viewBox="0 0 180 180"
        className="w-36 h-36 drop-shadow-[0_10px_22px_rgba(15,23,42,0.55)]"
      >
        <defs>
          <linearGradient id="bodyGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#6366f1" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
          <linearGradient id="faceGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0f172a" />
            <stop offset="100%" stopColor="#1e293b" />
          </linearGradient>
        </defs>

        {/* Cat-bot Ears */}
        <path d="M44 58 L34 22 L70 42 Z" fill="url(#bodyGrad)" />
        <path d="M136 58 L146 22 L110 42 Z" fill="url(#bodyGrad)" />
        <path d="M46 52 L41 31 L63 43 Z" fill="#a5f3fc" opacity="0.6" />
        <path d="M134 52 L139 31 L117 43 Z" fill="#a5f3fc" opacity="0.6" />

        {/* Main Rounded Head/Body */}
        <rect x="26" y="42" width="128" height="106" rx="44" fill="url(#bodyGrad)" />
        {/* Screen Faceplate */}
        <rect
          x="40"
          y="58"
          width="100"
          height="70"
          rx="26"
          fill="url(#faceGrad)"
          stroke="#38bdf8"
          strokeOpacity="0.45"
          strokeWidth="2"
        />

        {/* Eyes & Mouth by Mood */}
        {mood === "happy" || mood === "normal" ? (
          <>
            <circle cx="70" cy="88" r="8" fill="#38bdf8" />
            <circle cx="110" cy="88" r="8" fill="#38bdf8" />
            <circle cx="73" cy="85" r="2.6" fill="#ffffff" />
            <circle cx="113" cy="85" r="2.6" fill="#ffffff" />
            <path
              d="M80 105 Q90 114 100 105"
              fill="none"
              stroke="#67e8f9"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
          </>
        ) : mood === "celebrate" ? (
          <>
            <path
              d="M62 90 Q70 78 78 90"
              fill="none"
              stroke="#34d399"
              strokeWidth="4"
              strokeLinecap="round"
            />
            <path
              d="M102 90 Q110 78 118 90"
              fill="none"
              stroke="#34d399"
              strokeWidth="4"
              strokeLinecap="round"
            />
            <path
              d="M78 103 Q90 118 102 103"
              fill="none"
              stroke="#fde047"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </>
        ) : mood === "sleepy" || mood === "offline" ? (
          <>
            <line
              x1="62"
              y1="90"
              x2="78"
              y2="90"
              stroke="#fbbf24"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
            <line
              x1="102"
              y1="90"
              x2="118"
              y2="90"
              stroke="#fbbf24"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
            <circle cx="90" cy="107" r="4" fill="#94a3b8" />
          </>
        ) : (
          /* alert */
          <>
            <circle cx="70" cy="88" r="9" fill="#fb7185" />
            <circle cx="110" cy="88" r="9" fill="#fb7185" />
            <path
              d="M80 110 Q90 100 100 110"
              fill="none"
              stroke="#fda4af"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
          </>
        )}

        {/* Blush Cheeks */}
        <ellipse cx="55" cy="102" rx="6" ry="3.5" fill="#f472b6" opacity="0.45" />
        <ellipse cx="125" cy="102" rx="6" ry="3.5" fill="#f472b6" opacity="0.45" />

        {/* Little Paws */}
        <ellipse cx="64" cy="148" rx="14" ry="8" fill="#4f46e5" />
        <ellipse cx="116" cy="148" rx="14" ry="8" fill="#0891b2" />
      </svg>
    </div>
  );
};

export default PetApp;
