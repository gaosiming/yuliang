import React, { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ListFilter,
  Pause,
  Play,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import * as PIXI from "pixi.js";
import {
  api,
  formatAccountCompactMetric,
  formatCountdown,
  getAccountUsedPct,
  isTauriRuntime,
  resolveDualQuotaWindows,
} from "../api";
import { CompactDualWindowPills } from "../components/QuotaDualWindowPanel";
import type { PetDebugPreviewPayload } from "../components/PetDebugStudio";
import {
  BUILTIN_STARFLEET_ID,
  resolveBuiltInMascotId,
  resolveQuotaEnergyProfile,
  type PetActionId,
  type QuotaEnergyProfile,
} from "../components/petMotion";
import { EdgePeekMascot } from "../components/EdgePeekMascot";
import { StarfleetMascot } from "../components/StarfleetMascot";
import { YuLiangMascot } from "../components/YuLiangMascot";
import { useI18n } from "../i18n";
import type {
  AccountRecord,
  AppSettings,
  CustomPetPackManifest,
  Live2DModelInfo,
  PendingPairingRequest,
  PetAlertEvent,
  PetBroadcastMessage,
  PetBroadcastOption,
  PetDockState,
  PetMood,
  PetStatePayload,
  QuotaDisplayMode,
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
            motion?: (group: string, index?: number) => Promise<boolean> | void;
            expression?: (id?: string | number) => Promise<boolean> | void;
          }>;
        };
      };
    };
  }
}

const DEFAULT_PET_STATE: PetStatePayload = {
  mood: "happy",
  headline: "余粮守护中",
  subtext: "双击打开总览 · 右键打开菜单",
  lowestAccountLabel: null,
  lowestPct: null,
  nextResetLabel: null,
  nextResetSeconds: null,
  offlineMode: false,
  activeModelId: null,
};

function accountHealthColor(health: AccountRecord["health"]): { dot: string; bar: string; text: string } {
  switch (health) {
    case "auth_error":
    case "critical":
      return { dot: "bg-rose-500 animate-pulse", bar: "bg-rose-500", text: "text-rose-300" };
    case "warning":
      return { dot: "bg-amber-400", bar: "bg-amber-400", text: "text-amber-300" };
    case "offline_cached":
      return { dot: "bg-slate-400", bar: "bg-slate-500", text: "text-slate-300" };
    case "healthy":
      return { dot: "bg-emerald-400", bar: "bg-emerald-500", text: "text-emerald-300" };
    default:
      return { dot: "bg-indigo-400", bar: "bg-indigo-500", text: "text-slate-200" };
  }
}

export const PetApp: React.FC = () => {
  const { t, locale } = useI18n();
  const [petState, setPetState] = useState<PetStatePayload>(DEFAULT_PET_STATE);
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [activeAlert, setActiveAlert] = useState<PetAlertEvent | null>(null);
  const [broadcastQueue, setBroadcastQueue] = useState<PetBroadcastMessage[]>([]);
  const [pairingQueue, setPairingQueue] = useState<PendingPairingRequest[]>([]);
  const [replyDraft, setReplyDraft] = useState("");
  const [broadcastPetAction, setBroadcastPetAction] = useState<PetActionId | null>(null);
  const [debugPreview, setDebugPreview] = useState<PetDebugPreviewPayload | null>(null);
  const [tickerHovered, setTickerHovered] = useState(false);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [carouselIndex, setCarouselIndex] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [activeModel, setActiveModel] = useState<Live2DModelInfo | null>(null);
  const [activePack, setActivePack] = useState<CustomPetPackManifest | null>(null);
  const [live2dLoaded, setLive2dLoaded] = useState(false);
  const [dockState, setDockState] = useState<PetDockState>({ edge: "none", peeking: false });
  const [popoutGreeting, setPopoutGreeting] = useState<string | null>(null);
  const [popoutAnimKey, setPopoutAnimKey] = useState(0);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const live2dModelRef = useRef<{
    motion?: (group: string, index?: number) => Promise<boolean> | void;
    expression?: (id?: string | number) => Promise<boolean> | void;
  } | null>(null);
  const alertTimerRef = useRef<number | null>(null);
  const broadcastActionTimerRef = useRef<number | null>(null);
  const greetingTimerRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const dragStepBusyRef = useRef(false);
  const suppressClickUntilRef = useRef(0);
  const activeMascotRef = useRef<"liangbao" | "starfleet">("liangbao");
  const prevDockRef = useRef<PetDockState>({ edge: "none", peeking: false });
  const tRef = useRef(t);
  tRef.current = t;
  const doubleClickIdxRef = useRef(0);
  const prevQuotaSnapshotRef = useRef<{ lowestPct: number | null; tier: string } | null>(null);

  const quotaProfile = useMemo(
    () => resolveQuotaEnergyProfile(petState, accounts),
    [petState, accounts]
  );
  const quotaProfileRef = useRef<QuotaEnergyProfile>(quotaProfile);
  quotaProfileRef.current = quotaProfile;

  const showGreetingPill = (text: string, durationMs = 1650) => {
    setPopoutGreeting(text);
    if (greetingTimerRef.current) window.clearTimeout(greetingTimerRef.current);
    greetingTimerRef.current = window.setTimeout(() => setPopoutGreeting(null), durationMs);
  };

  const pulseBroadcastAction = (rawAction: string | null | undefined, ms = 2400) => {
    const valid: PetActionId[] = [
      "idle",
      "wave",
      "scan",
      "boost",
      "charge",
      "poke",
      "happy_spin",
      "shield_alert",
    ];
    const picked = valid.includes(rawAction as PetActionId) ? (rawAction as PetActionId) : "wave";
    if (broadcastActionTimerRef.current) window.clearTimeout(broadcastActionTimerRef.current);
    setBroadcastPetAction(picked);
    broadcastActionTimerRef.current = window.setTimeout(() => {
      setBroadcastPetAction(null);
    }, ms);
  };

  const formatQuotaReactionPill = (profile: QuotaEnergyProfile): string => {
    const tr = tRef.current;
    const pct = profile.lowestPct !== null ? Math.round(profile.lowestPct) : null;
    const label = profile.lowestLabel || "";
    if (profile.tier === "offline") return tr("pet.react.offline");
    if (profile.tier === "recharged") return tr("pet.react.recharged");
    if (profile.tier === "critical") {
      if (profile.hasAuthError && label) return tr("pet.react.authError", { label });
      if (pct !== null && label) return tr("pet.react.critical", { label, pct });
      return tr("pet.react.lowSimple");
    }
    if (profile.tier === "low") {
      if (pct !== null && label) return tr("pet.react.low", { label, pct });
      return tr("pet.react.lowSimple");
    }
    if (profile.tier === "abundant") {
      return pct !== null ? tr("pet.react.abundant", { pct }) : tr("pet.react.abundantSimple");
    }
    return pct !== null ? tr("pet.react.steady", { pct }) : tr("pet.react.steadySimple");
  };

  const triggerQuotaAwareInteract = () => {
    const profile = quotaProfileRef.current;
    const actions = profile.doubleClickActions;
    const picked = actions[doubleClickIdxRef.current % actions.length] || "happy_spin";
    doubleClickIdxRef.current += 1;
    pulseBroadcastAction(picked, 2000);
    showGreetingPill(formatQuotaReactionPill(profile), 1850);
  };

  const loadPetAndModel = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [state, models, pack, accs, cfg, dock] = await Promise.all([
        api.getPetState(),
        api.listLive2dModels(),
        api.getActivePetPack(),
        api.listAccounts(),
        api.getSettings(),
        api.getPetDockState(),
      ]);
      setPetState(state);
      setAccounts(accs);
      setSettings(cfg);
      setDockState(dock);
      prevDockRef.current = dock;
      const selectedId = cfg.activeLive2dModelId ?? state.activeModelId;
      activeMascotRef.current = resolveBuiltInMascotId(selectedId);
      const found =
        selectedId && selectedId !== BUILTIN_STARFLEET_ID
          ? models.find((m) => m.id === selectedId) || null
          : null;
      setActiveModel(found);
      setActivePack(pack);
    } catch {
      // ignore startup race
    }
  };

  // Automatic quota-linked reactions when remaining balance jumps up or drops noticeably
  useEffect(() => {
    const prev = prevQuotaSnapshotRef.current;
    const curr = { lowestPct: quotaProfile.lowestPct, tier: quotaProfile.tier };
    prevQuotaSnapshotRef.current = curr;
    if (!prev) return;

    const tr = tRef.current;
    if (
      (prev.tier === "low" || prev.tier === "critical") &&
      (curr.tier === "abundant" || curr.tier === "steady" || curr.tier === "recharged")
    ) {
      pulseBroadcastAction("happy_spin", 2200);
      showGreetingPill(tr("pet.react.recharged"), 1900);
      return;
    }
    if (
      prev.lowestPct !== null &&
      curr.lowestPct !== null &&
      curr.lowestPct - prev.lowestPct >= 15
    ) {
      pulseBroadcastAction("boost", 2100);
      showGreetingPill(tr("pet.react.recharged"), 1900);
      return;
    }
    if (
      (prev.tier !== "critical" && curr.tier === "critical") ||
      (prev.tier !== "low" && prev.tier !== "critical" && curr.tier === "low")
    ) {
      pulseBroadcastAction(curr.tier === "critical" ? "shield_alert" : "charge", 2400);
      showGreetingPill(formatQuotaReactionPill(quotaProfile), 2100);
      return;
    }
    if (
      prev.lowestPct !== null &&
      curr.lowestPct !== null &&
      prev.lowestPct - curr.lowestPct >= 8
    ) {
      pulseBroadcastAction(curr.lowestPct < 20 ? "shield_alert" : "charge", 2000);
      showGreetingPill(tr("pet.react.dropped", { pct: Math.round(curr.lowestPct) }), 1800);
    }
  }, [quotaProfile.tier, quotaProfile.lowestPct]);

  useEffect(() => {
    loadPetAndModel();
    const clock = window.setInterval(() => setNowMs(Date.now()), 30_000);
    if (!isTauriRuntime()) {
      return () => window.clearInterval(clock);
    }

    const unsubs: Array<Promise<() => void>> = [
      listen<PetStatePayload>("pet://mood-update", (e) => {
        setPetState(e.payload);
      }),
      listen<AccountRecord[]>("accounts://updated", (e) => {
        setAccounts(e.payload);
      }),
      listen<AppSettings>("settings://updated", (e) => {
        setSettings(e.payload);
        activeMascotRef.current = resolveBuiltInMascotId(e.payload.activeLive2dModelId);
      }),
      listen("pet://trigger-interact", () => {
        triggerQuotaAwareInteract();
      }),
      listen<PetDockState>("pet://dock-changed", (e) => {
        const prev = prevDockRef.current;
        const next = e.payload;
        prevDockRef.current = next;
        setDockState(next);

        if (prev.peeking && !next.peeking && next.edge !== "none" && !next.dragging) {
          setPopoutAnimKey((k) => k + 1);
          if (next.triggeredBy === "hover") {
            const prof = quotaProfileRef.current;
            const wakeAction =
              prof.tier === "critical"
                ? "shield_alert"
                : prof.tier === "low"
                ? "charge"
                : "happy_spin";
            pulseBroadcastAction(wakeAction, 1700);
            showGreetingPill(
              activeMascotRef.current === "starfleet"
                ? tRef.current("pet.window.helloStarfleet")
                : tRef.current("pet.window.helloLiangbao"),
              1500
            );
          }
        } else if (next.triggeredBy === "snap" && next.edge !== "none" && !next.peeking) {
          pulseBroadcastAction("wave", 1400);
          showGreetingPill(tRef.current("pet.window.snapped"), 1750);
        }
      }),
      listen<PetAlertEvent>("pet://alert", (e) => {
        setActiveAlert(e.payload);
        if (alertTimerRef.current) window.clearTimeout(alertTimerRef.current);
        alertTimerRef.current = window.setTimeout(() => setActiveAlert(null), 9000);
      }),
      listen<PetBroadcastMessage>("pet://broadcast", (e) => {
        setBroadcastQueue((prev) => [...prev.filter((b) => b.id !== e.payload.id), e.payload]);
        pulseBroadcastAction(e.payload.petAction, 2600);
      }),
      listen<PetBroadcastMessage>("pet://broadcast-resolved", (e) => {
        setBroadcastQueue((prev) => prev.filter((b) => b.id !== e.payload.id));
      }),
      listen<PendingPairingRequest>("pet://pairing-request", (e) => {
        setPairingQueue((prev) => [...prev.filter((p) => p.pairId !== e.payload.pairId), e.payload]);
        pulseBroadcastAction("scan", 2600);
      }),
      listen<{ pairId: string }>("pet://pairing-resolved", (e) => {
        setPairingQueue((prev) => prev.filter((p) => p.pairId !== e.payload.pairId));
      }),
      listen<number>("pet://carousel-step", (e) => {
        const delta = typeof e.payload === "number" ? e.payload : 1;
        setCarouselIndex((prev) => prev + delta);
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
      listen<PetDebugPreviewPayload>("pet://debug-preview", (e) => {
        if (e.payload?.clear) {
          setDebugPreview(null);
        } else {
          setDebugPreview(e.payload);
          if (e.payload?.cubismMotion && live2dModelRef.current?.motion) {
            live2dModelRef.current.motion(
              e.payload.cubismMotion.group,
              e.payload.cubismMotion.index
            );
          }
          if (e.payload?.cubismExpression && live2dModelRef.current?.expression) {
            live2dModelRef.current.expression(e.payload.cubismExpression);
          }
        }
      }),
    ];

    return () => {
      window.clearInterval(clock);
      if (alertTimerRef.current) window.clearTimeout(alertTimerRef.current);
      if (broadcastActionTimerRef.current) window.clearTimeout(broadcastActionTimerRef.current);
      if (greetingTimerRef.current) window.clearTimeout(greetingTimerRef.current);
      if (dragRafRef.current) window.cancelAnimationFrame(dragRafRef.current);
      unsubs.forEach((p) => p.then((fn) => fn()));
    };
  }, []);

  // Build ordered rotating quota list based on user's carousel configuration ("all" vs "custom")
  const characterVisible = settings ? settings.petCharacterVisible !== false : true;
  const carouselEnabled = settings ? settings.petCarouselEnabled : true;
  const carouselMode = settings?.petCarouselMode || "all";
  const quotaDisplayMode: QuotaDisplayMode =
    settings?.quotaDisplayMode === "used" ? "used" : "remaining";
  const carouselIntervalMs = Math.max(2, settings?.petCarouselIntervalSeconds || 4) * 1000;

  const carouselAccounts = useMemo(() => {
    const enabledAccs = accounts.filter((a) => a.enabled);
    if (carouselMode === "custom") {
      const byId = new Map(enabledAccs.map((a) => [a.id, a]));
      const ids = settings?.petCarouselAccountIds || [];
      return ids
        .map((id) => byId.get(id))
        .filter((a): a is AccountRecord => Boolean(a));
    }
    return enabledAccs;
  }, [accounts, carouselMode, settings?.petCarouselAccountIds]);

  const normalizedCarouselIndex =
    carouselAccounts.length > 0
      ? ((carouselIndex % carouselAccounts.length) + carouselAccounts.length) %
        carouselAccounts.length
      : 0;

  // Auto-rotate timer (pauses cleanly while hovering the ticker or manually paused)
  useEffect(() => {
    if (!carouselEnabled || carouselAccounts.length <= 1 || carouselPaused || tickerHovered) {
      return;
    }
    const id = window.setInterval(() => {
      setCarouselIndex((prev) => (prev + 1) % carouselAccounts.length);
    }, carouselIntervalMs);
    return () => window.clearInterval(id);
  }, [carouselEnabled, carouselAccounts.length, carouselPaused, tickerHovered, carouselIntervalMs]);

  const currentCarouselAccount =
    carouselAccounts.length > 0 ? carouselAccounts[normalizedCarouselIndex] : null;

  const stepCarousel = (delta: number) => {
    if (carouselAccounts.length <= 1) return;
    setCarouselIndex(
      (prev) =>
        (((prev + delta) % carouselAccounts.length) + carouselAccounts.length) %
        carouselAccounts.length
    );
  };

  // Attempt to render user-imported Live2D Cubism model when runtime is present,
  // skipping when the active model is a generated Custom Asset Pet Pack.
  useEffect(() => {
    setLive2dLoaded(false);
    live2dModelRef.current = null;
    if (
      !characterVisible ||
      !activeModel ||
      activeModel.cubismVersion === "custom_pack" ||
      !canvasHostRef.current
    ) {
      return;
    }

    let app: PIXI.Application | null = null;
    let cancelled = false;

    const mountLive2D = async () => {
      if (!window.PIXI?.live2d?.Live2DModel) {
        return;
      }
      try {
        app = new PIXI.Application({
          width: 190,
          height: 190,
          backgroundAlpha: 0,
          antialias: true,
        });
        if (!canvasHostRef.current || cancelled) return;
        canvasHostRef.current.innerHTML = "";
        canvasHostRef.current.appendChild(app.view as HTMLCanvasElement);

        const src = isTauriRuntime()
          ? convertFileSrc(activeModel.modelJsonPath)
          : activeModel.modelJsonPath;
        const model = await window.PIXI.live2d.Live2DModel.from(src);
        if (cancelled || !app) return;

        const scale = Math.min(180 / Math.max(model.width, 1), 180 / Math.max(model.height, 1));
        model.scale.set(scale);
        model.x = 95 - (model.width * scale) / 2;
        model.y = 95 - (model.height * scale) / 2;
        app.stage.addChild(model);
        live2dModelRef.current = model;
        setLive2dLoaded(true);
      } catch {
        setLive2dLoaded(false);
      }
    };

    mountLive2D();
    return () => {
      cancelled = true;
      live2dModelRef.current = null;
      if (app) app.destroy(true);
    };
  }, [activeModel, characterVisible]);

  const handleMouseEnterInteractive = () => {
    if (isTauriRuntime()) {
      api.setPetIgnoreCursor(false).catch(() => {});
    }
  };

  // True OS-cursor-driven drag with pointer capture on the persistent root container.
  // Eliminates macOS startDragging() early-resolve snap-back, mid-drag Moved resize jumps,
  // and ensures smooth dragging straight out of stealth-peek mode without losing capture.
  const startPointerDrag = (e: React.PointerEvent, thresholdPx: number) => {
    if (e.button !== 0 || !isTauriRuntime()) return;
    if ((e.target as HTMLElement | null)?.closest("button, input, textarea, a")) return;

    const pointerId = e.pointerId;
    const startX = e.screenX;
    const startY = e.screenY;
    let dragStarted = false;
    let finished = false;
    let captureTarget: HTMLElement | null = null;

    const scheduleStep = () => {
      if (finished || !dragStarted || dragRafRef.current !== null) return;
      dragRafRef.current = window.requestAnimationFrame(async () => {
        dragRafRef.current = null;
        if (finished || !dragStarted || dragStepBusyRef.current) return;
        dragStepBusyRef.current = true;
        try {
          await api.stepPetDrag();
        } catch {
          // ignore transient cursor read error
        } finally {
          dragStepBusyRef.current = false;
        }
      });
    };

    const cleanupAndFinish = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("blur", onUp, true);
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      if (captureTarget) {
        try {
          if (captureTarget.hasPointerCapture(pointerId)) {
            captureTarget.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }
      }
      if (dragStarted) {
        suppressClickUntilRef.current = Date.now() + 260;
        api
          .endPetDrag()
          .then((next) => {
            prevDockRef.current = next;
            setDockState(next);
          })
          .catch(() => {});
      }
    };

    const activateDrag = () => {
      if (dragStarted || finished) return;
      dragStarted = true;
      captureTarget = rootRef.current;
      try {
        captureTarget?.setPointerCapture(pointerId);
      } catch {
        // ignore if unsupported
      }
      api
        .beginPetDrag()
        .then((next) => {
          prevDockRef.current = next;
          setDockState(next);
          if (!finished) scheduleStep();
        })
        .catch(() => {});
    };

    const onMove = (ev: PointerEvent) => {
      if (finished) return;
      if ((ev.buttons & 1) === 0) {
        cleanupAndFinish();
        return;
      }
      if (!dragStarted) {
        const dx = Math.abs(ev.screenX - startX);
        const dy = Math.abs(ev.screenY - startY);
        if (dx >= thresholdPx || dy >= thresholdPx) {
          activateDrag();
        }
        return;
      }
      scheduleStep();
    };

    const onUp = () => {
      cleanupAndFinish();
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("blur", onUp, true);

    if (thresholdPx <= 0) {
      activateDrag();
    }
  };

  const handleOpenDashboard = () => {
    if (Date.now() < suppressClickUntilRef.current) return;
    if (isTauriRuntime()) {
      api.showMainWindow().catch(() => {});
    }
  };

  // Double-click mascot defaults to interactive quota-aware play;
  // only opens main window if user explicitly configured petDoubleClickAction === "open_dashboard".
  const handleMascotDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (Date.now() < suppressClickUntilRef.current) return;
    if (settings?.petDoubleClickAction === "open_dashboard") {
      handleOpenDashboard();
      return;
    }
    triggerQuotaAwareInteract();
  };

  const handleOpenCarouselConfig = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriRuntime()) {
      api.openPetCarouselSettings().catch(() => {});
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isTauriRuntime()) {
      api.showPetContextMenu().catch(() => {});
    }
  };

  const activePairing = pairingQueue[0] || null;
  const activeBroadcast = !activePairing ? broadcastQueue[0] || null : null;
  const hasInteractiveBubble = Boolean(activePairing || activeBroadcast);

  // Inform native OS-cursor hover watchdog whether alerts/bubbles/debug require staying popped out.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const needsVisible = hasInteractiveBubble || Boolean(activeAlert) || Boolean(debugPreview);
    api.setPetDockHold(needsVisible).catch(() => {});
    if (needsVisible && dockState.edge !== "none" && dockState.peeking) {
      setPopoutAnimKey((k) => k + 1);
      api
        .setPetDockPopout(true)
        .then((next) => {
          prevDockRef.current = next;
          setDockState(next);
        })
        .catch(() => {});
    }
  }, [hasInteractiveBubble, activeAlert, debugPreview, dockState.edge, dockState.peeking]);

  // Dynamically expand pet window upward when an interactive dialogue bubble arrives,
  // and restore ultra-tight top-flush geometry immediately after dismissal.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!hasInteractiveBubble) {
      api.setPetBubbleExpanded(false).catch(() => {});
      return;
    }
    const extra = activePairing
      ? 196
      : activeBroadcast?.allowReply
      ? 226
      : activeBroadcast && activeBroadcast.options.length > 0
      ? 192
      : 158;
    api.setPetBubbleExpanded(true, extra).catch(() => {});
  }, [hasInteractiveBubble, activePairing, activeBroadcast]);

  const handleBroadcastOptionClick = async (opt: PetBroadcastOption) => {
    if (!activeBroadcast) return;
    const id = activeBroadcast.id;
    if (opt.petAction) {
      pulseBroadcastAction(opt.petAction, 1800);
    }
    setBroadcastQueue((prev) => prev.filter((b) => b.id !== id));
    setReplyDraft("");
    if (isTauriRuntime()) {
      await api
        .respondPetBroadcast({
          broadcastId: id,
          outcome: "action_clicked",
          actionId: opt.id,
        })
        .catch(() => {});
    }
  };

  const handleBubbleBodyClick = async () => {
    if (!activeBroadcast || !activeBroadcast.onBubbleClick) return;
    const id = activeBroadcast.id;
    pulseBroadcastAction("boost", 1400);
    setBroadcastQueue((prev) => prev.filter((b) => b.id !== id));
    setReplyDraft("");
    if (isTauriRuntime()) {
      await api
        .respondPetBroadcast({
          broadcastId: id,
          outcome: "bubble_clicked",
        })
        .catch(() => {});
    }
  };

  const handleBroadcastReplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBroadcast || !replyDraft.trim()) return;
    const id = activeBroadcast.id;
    const text = replyDraft.trim();
    pulseBroadcastAction("wave", 1500);
    setBroadcastQueue((prev) => prev.filter((b) => b.id !== id));
    setReplyDraft("");
    if (isTauriRuntime()) {
      await api
        .respondPetBroadcast({
          broadcastId: id,
          outcome: "replied",
          replyText: text,
        })
        .catch(() => {});
    }
  };

  const handleDismissBroadcast = async () => {
    if (!activeBroadcast) return;
    const id = activeBroadcast.id;
    setBroadcastQueue((prev) => prev.filter((b) => b.id !== id));
    setReplyDraft("");
    if (isTauriRuntime()) {
      await api
        .respondPetBroadcast({
          broadcastId: id,
          outcome: "dismissed",
        })
        .catch(() => {});
    }
  };

  const handleRespondPairing = async (approved: boolean) => {
    if (!activePairing) return;
    const pairId = activePairing.pairId;
    pulseBroadcastAction(approved ? "happy_spin" : "shield_alert", 1600);
    setPairingQueue((prev) => prev.filter((p) => p.pairId !== pairId));
    if (isTauriRuntime()) {
      await api.respondPairingRequest(pairId, approved).catch(() => {});
    }
  };

  const effectiveMood: PetMood =
    debugPreview?.mood || activeBroadcast?.mood || activeAlert?.mood || petState.mood;
  const forceBuiltInPreview = Boolean(debugPreview?.mascot);
  const effectiveBuiltInMascot =
    debugPreview?.mascot ||
    resolveBuiltInMascotId(settings?.activeLive2dModelId ?? petState.activeModelId);
  const debugAction = debugPreview
    ? debugPreview.action === "idle" && !debugPreview.lockAction
      ? null
      : debugPreview.action
    : broadcastPetAction;
  const debugSpeedScale = debugPreview?.speedScale ?? 1;
  const showCarouselArea = carouselEnabled || !characterVisible;

  const isStealthPeeking =
    dockState.edge !== "none" &&
    dockState.peeking &&
    !dockState.dragging &&
    !hasInteractiveBubble &&
    !activeAlert &&
    !debugPreview;

  const dockPopClass =
    dockState.edge !== "none" && !dockState.peeking && !dockState.dragging && popoutAnimKey > 0
      ? `animate-dock-pop-${dockState.edge}`
      : "";

  const previewEdge =
    dockState.dragging && dockState.previewEdge && dockState.previewEdge !== "none"
      ? dockState.previewEdge
      : null;

  const previewLabel =
    previewEdge === "left"
      ? t("pet.window.previewLeft")
      : previewEdge === "right"
      ? t("pet.window.previewRight")
      : previewEdge === "top"
      ? t("pet.window.previewTop")
      : previewEdge === "bottom"
      ? t("pet.window.previewBottom")
      : null;

  return (
    <div
      ref={rootRef}
      onClickCapture={(e) => {
        if (Date.now() < suppressClickUntilRef.current) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
      onMouseEnter={handleMouseEnterInteractive}
      onContextMenu={handleContextMenu}
      className="w-screen h-screen bg-transparent overflow-hidden relative"
    >
      {isStealthPeeking && dockState.edge !== "none" ? (
        <EdgePeekMascot
          edge={dockState.edge}
          mascot={effectiveBuiltInMascot}
          mood={effectiveMood}
          customPack={!live2dLoaded && !forceBuiltInPreview ? activePack : null}
          unreadCount={broadcastQueue.length + pairingQueue.length}
          onMouseEnter={() => {
            handleMouseEnterInteractive();
            if (isTauriRuntime()) {
              api.setPetDockPopout(true).catch(() => {});
            }
          }}
          onPointerDown={(e) => startPointerDrag(e, 5)}
          onContextMenu={handleContextMenu}
        />
      ) : (
        <div
          className={`w-full h-full bg-transparent flex flex-col items-center px-1.5 overflow-hidden relative ${dockPopClass} ${
            hasInteractiveBubble
              ? "justify-end pb-1"
              : characterVisible
              ? "justify-start"
              : "justify-center"
          }`}
        >
          {/* Live Magnetic Edge-Snap Preview Rail & Pill while dragging near any of the 4 screen edges */}
          {previewEdge && (
            <>
              <div
                className={`pointer-events-none absolute z-30 bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.95)] rounded-full transition-opacity ${
                  previewEdge === "left"
                    ? "left-0.5 top-4 bottom-4 w-1"
                    : previewEdge === "right"
                    ? "right-0.5 top-4 bottom-4 w-1"
                    : previewEdge === "top"
                    ? "top-0.5 left-6 right-6 h-1"
                    : "bottom-0.5 left-6 right-6 h-1"
                }`}
              />
              {previewLabel && (
                <div className="pointer-events-none absolute top-1.5 left-1/2 -translate-x-1/2 z-30 px-2.5 py-0.5 rounded-full bg-slate-950/92 border border-cyan-400/75 shadow-[0_4px_14px_rgba(0,0,0,0.7)] text-[11px] font-bold text-cyan-200 whitespace-nowrap">
                  {previewLabel}
                </div>
              )}
            </>
          )}

          {/* Joyful Greeting Pill when popping out from stealth edge-dock */}
          {popoutGreeting && !previewEdge && !hasInteractiveBubble && !activeAlert && (
            <div className="pointer-events-none absolute top-1 left-1/2 z-30 px-2.5 py-0.5 rounded-full bg-slate-950/92 border border-cyan-400/55 shadow-[0_4px_14px_rgba(0,0,0,0.65)] text-[11px] font-bold text-cyan-200 whitespace-nowrap animate-pet-greeting">
              {popoutGreeting}
            </div>
          )}

      {/* Interactive Pairing Approval Bubble (Zero Silent Trust!) */}
      {activePairing && (
        <div
          onMouseEnter={handleMouseEnterInteractive}
          className="relative z-20 w-[280px] mb-1.5 rounded-2xl bg-gradient-to-b from-[#17223B] to-[#080D1A] border border-amber-400/60 shadow-[0_8px_18px_rgba(0,0,0,0.78),0_0_0_1.5px_rgba(2,6,23,0.96),inset_0_1px_0_rgba(255,255,255,0.18)] p-2.5 text-slate-100 pointer-events-auto animate-bubble-in"
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-[10px] font-semibold text-amber-200">
              <ShieldCheck className="w-3 h-3" /> 新应用接入授权请求
            </span>
            <button
              type="button"
              onClick={() => handleRespondPairing(false)}
              className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800"
              title="拒绝"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-xs font-bold text-white">
            「{activePairing.name}」({activePairing.appId}) 请求通过桌宠向你广播提示
          </div>
          {activePairing.reason && (
            <div className="text-[11px] text-slate-300 mt-0.5 line-clamp-2">
              {activePairing.reason}
            </div>
          )}
          <div className="text-[10px] text-slate-400 mt-1 space-y-0.5 font-mono">
            {activePairing.requestedApps.length > 0 && (
              <div className="truncate">允许唤起应用: {activePairing.requestedApps.join(", ")}</div>
            )}
            {activePairing.requestedSchemes.length > 0 && (
              <div className="truncate">
                允许跳转协议: {activePairing.requestedSchemes.map((s) => `${s}://`).join(", ")}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-2">
            <button
              type="button"
              onClick={() => handleRespondPairing(true)}
              className="flex-1 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-white transition"
            >
              批准并签发 Token
            </button>
            <button
              type="button"
              onClick={() => handleRespondPairing(false)}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-[11px] text-slate-200 transition"
            >
              拒绝
            </button>
          </div>
          <div className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 bg-[#080D1A] border-r border-b border-amber-400/60" />
        </div>
      )}

      {/* Interactive Service Broadcast Dialogue Bubble (Termexo / External App -> Pet -> User -> Callback + Next Action) */}
      {activeBroadcast && (
        <div
          onMouseEnter={handleMouseEnterInteractive}
          className="relative z-20 w-[280px] mb-1.5 rounded-2xl bg-gradient-to-b from-[#131E36] to-[#080D1A] border border-cyan-400/55 shadow-[0_8px_18px_rgba(0,0,0,0.78),0_0_0_1.5px_rgba(2,6,23,0.96),inset_0_1px_0_rgba(255,255,255,0.18)] p-2.5 text-slate-100 pointer-events-auto animate-bubble-in"
        >
          {/* Verified Origin Header (Tamper-proof server-stamped appName) */}
          <div className="flex items-center justify-between gap-2 mb-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-cyan-500/20 border border-cyan-400/40 text-[10px] font-semibold text-cyan-200 shrink-0">
                <ShieldCheck className="w-3 h-3" />
                {activeBroadcast.appName}
              </span>
              {broadcastQueue.length > 1 && (
                <span className="text-[9px] font-mono text-slate-400">
                  +{broadcastQueue.length - 1} 待看
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleDismissBroadcast}
              className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800 shrink-0"
              title="忽略关闭"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Clickable Dialogue Content (Can trigger safe next-level app activation / deep-link!) */}
          <div
            onClick={activeBroadcast.onBubbleClick ? handleBubbleBodyClick : undefined}
            className={`rounded-xl px-2 py-1.5 transition ${
              activeBroadcast.onBubbleClick
                ? "bg-[#0D1A2E] hover:bg-[#132642] border border-cyan-500/25 cursor-pointer"
                : ""
            }`}
            title={
              activeBroadcast.onBubbleClick
                ? activeBroadcast.onBubbleClick.label ||
                  `点击执行：${activeBroadcast.onBubbleClick.kind}`
                : undefined
            }
          >
            <div className="text-xs font-bold text-white leading-snug">
              {activeBroadcast.title}
            </div>
            <div className="text-[11px] text-slate-200 leading-relaxed mt-0.5 whitespace-pre-wrap break-words max-h-[62px] overflow-y-auto">
              {activeBroadcast.message}
            </div>
            {activeBroadcast.onBubbleClick && (
              <div className="mt-1 inline-flex items-center gap-1 text-[10px] text-cyan-300 font-medium">
                <ExternalLink className="w-2.5 h-2.5" />
                <span>
                  {activeBroadcast.onBubbleClick.label ||
                    (activeBroadcast.onBubbleClick.kind === "activate_app"
                      ? `点击唤起 ${activeBroadcast.onBubbleClick.target || activeBroadcast.appName}`
                      : activeBroadcast.onBubbleClick.kind === "open_url"
                      ? "点击跳转处理"
                      : "点击确认")}
                </span>
              </div>
            )}
          </div>

          {/* Interactive Action Buttons */}
          {activeBroadcast.options.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              {activeBroadcast.options.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleBroadcastOptionClick(opt)}
                  className={`flex-1 min-w-[72px] px-2 py-1 rounded-lg text-[11px] font-semibold transition truncate ${
                    opt.style === "primary"
                      ? "bg-cyan-600 hover:bg-cyan-500 text-white"
                      : opt.style === "danger"
                      ? "bg-rose-600/90 hover:bg-rose-500 text-white"
                      : "bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {/* Optional Quick-Reply Input */}
          {activeBroadcast.allowReply && (
            <form onSubmit={handleBroadcastReplySubmit} className="flex items-center gap-1.5 mt-2">
              <input
                type="text"
                value={replyDraft}
                onChange={(e) => setReplyDraft(e.target.value)}
                placeholder={activeBroadcast.replyPlaceholder || "直接回复给发起应用..."}
                className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-[#090F1E] border border-slate-700 focus:border-cyan-400 outline-none text-[11px] text-white placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={!replyDraft.trim()}
                className="p-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white shrink-0"
                title="发送回复"
              >
                <Send className="w-3 h-3" />
              </button>
            </form>
          )}

          {/* Speech Bubble Pointer Tail */}
          <div className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 bg-[#080D1A] border-r border-b border-cyan-400/55" />
        </div>
      )}

      {/* Interactive Live2D / Custom Asset Pack / Mascot Body (hideable for ticker-only mode) */}
      {characterVisible && (
        <div
          onMouseEnter={handleMouseEnterInteractive}
          onPointerDown={(e) => startPointerDrag(e, 5)}
          onDoubleClick={handleMascotDoubleClick}
          onContextMenu={handleContextMenu}
          className={`relative w-[204px] h-[184px] flex items-center justify-center overflow-visible cursor-grab active:cursor-grabbing shrink-0 ${
            showCarouselArea ? "-mb-3" : ""
          }`}
          title={t("pet.window.dragHint")}
        >
          {/* Custom Live2D PixiJS Host */}
          <div
            ref={canvasHostRef}
            className={`absolute inset-0 flex items-center justify-center ${
              live2dLoaded && !forceBuiltInPreview ? "opacity-100" : "opacity-0 pointer-events-none"
            }`}
          />

          {/* Custom Generated Asset Pet Pack Renderer */}
          {!live2dLoaded && activePack && !forceBuiltInPreview && (
            <CustomPackRenderer pack={activePack} mood={effectiveMood} />
          )}

          {/* Built-in Interactive Mascot: Starfleet Nova-7 OR LiangBao */}
          {((!live2dLoaded && !activePack) || forceBuiltInPreview) &&
            (effectiveBuiltInMascot === "starfleet" ? (
              <StarfleetMascot
                mood={effectiveMood}
                quotaTier={quotaProfile.tier}
                sizeClass="w-[196px] h-[184px]"
                interactive
                autoIdleActions={!debugPreview?.lockAction && !hasInteractiveBubble}
                action={debugAction}
                speedScale={debugPreview ? debugSpeedScale : quotaProfile.speedScale}
              />
            ) : (
              <YuLiangMascot
                mood={effectiveMood}
                quotaTier={quotaProfile.tier}
                sizeClass="w-[196px] h-[184px]"
                interactive
                autoIdleActions={!debugPreview?.lockAction && !hasInteractiveBubble}
                action={debugAction}
                speedScale={debugPreview ? debugSpeedScale : quotaProfile.speedScale}
              />
            ))}
        </div>
      )}

      {/* Optional Bottom Quota Carousel Area (button-driven switching; no accidental wheel scroll) */}
      {showCarouselArea && currentCarouselAccount ? (
        <div
          onMouseEnter={() => {
            setTickerHovered(true);
            handleMouseEnterInteractive();
          }}
          onMouseLeave={() => setTickerHovered(false)}
          onPointerDown={(e) => startPointerDrag(e, 3)}
          onContextMenu={handleContextMenu}
          className="relative z-10 w-[260px] rounded-2xl bg-gradient-to-b from-[#131C31] to-[#080D1A] border border-slate-300/35 shadow-[0_6px_14px_rgba(0,0,0,0.72),0_0_0_1.5px_rgba(2,6,23,0.96),inset_0_1px_0_rgba(255,255,255,0.18)] px-2.5 py-1.5 pointer-events-auto select-none cursor-grab active:cursor-grabbing"
          title={t("pet.window.dragHint")}
        >
          <div
            key={`${currentCarouselAccount.id}-${normalizedCarouselIndex}`}
            className="animate-ticker-in space-y-1"
          >
            {/* Row 1: Health dot + Account label + Live quota figure */}
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    accountHealthColor(currentCarouselAccount.health).dot
                  }`}
                />
                <span className="text-[11px] font-semibold text-white truncate">
                  {currentCarouselAccount.label}
                </span>
              </div>
              <span
                className={`text-xs font-bold shrink-0 tabular-nums ${
                  accountHealthColor(currentCarouselAccount.health).text
                }`}
              >
                {formatAccountCompactMetric(currentCarouselAccount, quotaDisplayMode)}
              </span>
            </div>

            {/* Row 2: Dual 5h + 1w mini pills OR single progress bar */}
            {(() => {
              const dual = resolveDualQuotaWindows(currentCarouselAccount);
              if (dual.fiveHour || dual.weekly) {
                return (
                  <CompactDualWindowPills
                    account={currentCarouselAccount}
                    nowMs={nowMs}
                    size="pet"
                    displayMode={quotaDisplayMode}
                  />
                );
              }
              const barPct =
                quotaDisplayMode === "used"
                  ? getAccountUsedPct(currentCarouselAccount)
                  : currentCarouselAccount.remainingPct;
              return barPct !== null ? (
                <div className="h-1.5 w-full rounded-full bg-[#182238] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      accountHealthColor(currentCarouselAccount.health).bar
                    }`}
                    style={{
                      width: `${Math.max(3, Math.min(100, barPct))}%`,
                    }}
                  />
                </div>
              ) : null;
            })()}

            {/* Row 3: Secondary detail (reset countdown / pool note) + Button Carousel Controls */}
            <div className="flex items-center justify-between gap-1 text-[10px] text-slate-300">
              <span className="truncate flex-1">
                {currentCarouselAccount.nextResetAt
                  ? `↻ ${formatCountdown(currentCarouselAccount.nextResetAt, nowMs, locale)}`
                  : currentCarouselAccount.notes
                  ? currentCarouselAccount.notes
                  : currentCarouselAccount.providerName}
              </span>

              <div className="flex items-center gap-0.5 shrink-0">
                {carouselAccounts.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        stepCarousel(-1);
                      }}
                      className="p-1 rounded-md hover:bg-slate-800 text-slate-300 hover:text-white transition"
                      title={t("overview.carousel.prev")}
                    >
                      <ChevronLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCarouselPaused((p) => !p);
                      }}
                      className="p-1 rounded-md hover:bg-slate-800 text-slate-300 hover:text-cyan-300 transition"
                      title={
                        carouselPaused
                          ? t("overview.carousel.resume")
                          : t("overview.carousel.pause")
                      }
                    >
                      {carouselPaused ? (
                        <Play className="w-2.5 h-2.5" />
                      ) : (
                        <Pause className="w-2.5 h-2.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        stepCarousel(1);
                      }}
                      className="p-1 rounded-md hover:bg-slate-800 text-slate-300 hover:text-white transition"
                      title={t("overview.carousel.next")}
                    >
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </>
                )}

                {carouselAccounts.length > 1 && carouselAccounts.length <= 5 ? (
                  <div className="flex items-center gap-0.5 px-0.5">
                    {carouselAccounts.map((a, idx) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCarouselIndex(idx);
                        }}
                        className={`h-1.5 rounded-full transition-all ${
                          idx === normalizedCarouselIndex
                            ? "w-3 bg-cyan-400"
                            : "w-1.5 bg-slate-500 hover:bg-slate-300"
                        }`}
                        title={a.label}
                      />
                    ))}
                  </div>
                ) : (
                  carouselAccounts.length > 1 && (
                    <span className="text-[9px] font-mono text-slate-300 px-0.5">
                      {normalizedCarouselIndex + 1}/{carouselAccounts.length}
                    </span>
                  )
                )}

                <button
                  type="button"
                  onClick={handleOpenCarouselConfig}
                  className="p-1 rounded-md hover:bg-slate-800 text-slate-300 hover:text-cyan-300 transition"
                  title={t("overview.carousel.config")}
                >
                  <ListFilter className="w-2.5 h-2.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : showCarouselArea && (!characterVisible || (carouselMode === "custom" && accounts.length > 0)) ? (
        <div
          onPointerDown={(e) => startPointerDrag(e, 3)}
          onContextMenu={handleContextMenu}
          className="relative z-10 w-[260px] rounded-2xl bg-gradient-to-b from-[#131C31] to-[#080D1A] border border-slate-300/35 shadow-[0_6px_14px_rgba(0,0,0,0.72),0_0_0_1.5px_rgba(2,6,23,0.96),inset_0_1px_0_rgba(255,255,255,0.18)] px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-slate-100 pointer-events-auto cursor-grab active:cursor-grabbing"
        >
          <span className="truncate font-medium">
            {accounts.length === 0 ? t("pet.window.noAccounts") : t("pet.window.noCarousel")}
          </span>
          <button
            type="button"
            onClick={accounts.length === 0 ? handleOpenDashboard : handleOpenCarouselConfig}
            className="px-2 py-0.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-[10px] font-medium text-white shrink-0"
          >
            {accounts.length === 0 ? t("pet.window.open") : t("pet.window.configure")}
          </button>
        </div>
      ) : null}
        </div>
      )}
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

export default PetApp;
