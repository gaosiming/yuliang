import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountRecord, PetMood, PetStatePayload } from "../types";

export const BUILTIN_STARFLEET_ID = "builtin:starfleet";

export type BuiltInMascotId = "liangbao" | "starfleet";

export type QuotaEnergyTier =
  | "abundant"
  | "steady"
  | "low"
  | "critical"
  | "recharged"
  | "offline";

export interface QuotaEnergyProfile {
  tier: QuotaEnergyTier;
  speedScale: number;
  lowestPct: number | null;
  lowestLabel: string | null;
  hasAuthError: boolean;
  clickActions: PetActionId[];
  doubleClickActions: PetActionId[];
  idleActions: PetActionId[];
  idleIntervalMs: number;
}

export type PetActionId =
  | "idle"
  | "wave"
  | "scan"
  | "boost"
  | "charge"
  | "poke"
  | "happy_spin"
  | "shield_alert";

export interface PetActionMeta {
  id: PetActionId;
  label: string;
  shortLabel: string;
  description: string;
  durationMs: number;
}

export const PET_ACTIONS: PetActionMeta[] = [
  {
    id: "idle",
    label: "待机 (Idle)",
    shortLabel: "待机",
    description: "自然呼吸、眨眼与视线跟随",
    durationMs: 0,
  },
  {
    id: "wave",
    label: "挥手 (Wave)",
    shortLabel: "挥手",
    description: "招手打招呼",
    durationMs: 2200,
  },
  {
    id: "scan",
    label: "巡检 (Scan)",
    shortLabel: "巡检",
    description: "检查当前额度状态",
    durationMs: 2600,
  },
  {
    id: "boost",
    label: "加速 (Boost)",
    shortLabel: "加速",
    description: "充沛状态跃动",
    durationMs: 2200,
  },
  {
    id: "charge",
    label: "充能 (Charge)",
    shortLabel: "充能",
    description: "补充能量 / 囤粮",
    durationMs: 2400,
  },
  {
    id: "poke",
    label: "轻戳 (Poke)",
    shortLabel: "轻戳",
    description: "弹性弹跳回应",
    durationMs: 950,
  },
  {
    id: "happy_spin",
    label: "转圈 (Spin)",
    shortLabel: "转圈",
    description: "开心旋转",
    durationMs: 1350,
  },
  {
    id: "shield_alert",
    label: "警戒 (Alert)",
    shortLabel: "警戒",
    description: "低额或异常提醒",
    durationMs: 2800,
  },
];

export const PET_MOODS: Array<{ id: PetMood; label: string; hint: string }> = [
  { id: "happy", label: "充裕", hint: "余额充足" },
  { id: "normal", label: "平稳", hint: "日常状态" },
  { id: "sleepy", label: "偏低", hint: "余量偏低" },
  { id: "alert", label: "告急", hint: "耗尽或异常" },
  { id: "celebrate", label: "重置", hint: "额度已恢复" },
  { id: "offline", label: "离线", hint: "离线待机" },
];

export function resolveBuiltInMascotId(modelId: string | null | undefined): BuiltInMascotId {
  return modelId === BUILTIN_STARFLEET_ID ? "starfleet" : "liangbao";
}

export function resolveQuotaEnergyProfile(
  petState: PetStatePayload,
  accounts: AccountRecord[]
): QuotaEnergyProfile {
  const enabled = accounts.filter((a) => a.enabled);
  const hasAuthError = enabled.some((a) => a.health === "auth_error");
  const hasCritical = enabled.some((a) => a.health === "critical");
  const hasWarning = enabled.some((a) => a.health === "warning");

  let lowestPct: number | null = petState.lowestPct ?? null;
  let lowestLabel: string | null = petState.lowestAccountLabel ?? null;
  for (const acc of enabled) {
    if (acc.remainingPct !== null && acc.remainingPct !== undefined) {
      if (lowestPct === null || acc.remainingPct < lowestPct) {
        lowestPct = acc.remainingPct;
        lowestLabel = acc.label;
      }
    }
  }
  if (hasAuthError) {
    const errAcc = enabled.find((a) => a.health === "auth_error");
    if (errAcc) lowestLabel = errAcc.label;
  }

  let tier: QuotaEnergyTier;
  if (petState.offlineMode || petState.mood === "offline") {
    tier = "offline";
  } else if (petState.mood === "celebrate") {
    tier = "recharged";
  } else if (hasAuthError || hasCritical || petState.mood === "alert" || (lowestPct !== null && lowestPct < 15)) {
    tier = "critical";
  } else if (hasWarning || petState.mood === "sleepy" || (lowestPct !== null && lowestPct < 35)) {
    tier = "low";
  } else if (lowestPct !== null && lowestPct >= 75) {
    tier = "abundant";
  } else if (petState.mood === "happy" && enabled.length > 0 && (lowestPct === null || lowestPct >= 65)) {
    tier = "abundant";
  } else {
    tier = "steady";
  }

  switch (tier) {
    case "abundant":
      return {
        tier,
        speedScale: 1.12,
        lowestPct,
        lowestLabel,
        hasAuthError,
        clickActions: ["poke", "happy_spin", "boost", "wave"],
        doubleClickActions: ["happy_spin", "boost"],
        idleActions: ["wave", "boost", "happy_spin", "scan"],
        idleIntervalMs: 6800,
      };
    case "recharged":
      return {
        tier,
        speedScale: 1.24,
        lowestPct,
        lowestLabel,
        hasAuthError,
        clickActions: ["happy_spin", "boost", "wave"],
        doubleClickActions: ["happy_spin", "boost"],
        idleActions: ["happy_spin", "boost", "wave"],
        idleIntervalMs: 5600,
      };
    case "low":
      return {
        tier,
        speedScale: 0.78,
        lowestPct,
        lowestLabel,
        hasAuthError,
        clickActions: ["charge", "poke", "scan"],
        doubleClickActions: ["charge", "scan"],
        idleActions: ["charge", "scan"],
        idleIntervalMs: 9500,
      };
    case "critical":
      return {
        tier,
        speedScale: 1.18,
        lowestPct,
        lowestLabel,
        hasAuthError,
        clickActions: ["shield_alert", "scan", "charge"],
        doubleClickActions: ["shield_alert"],
        idleActions: ["shield_alert", "scan"],
        idleIntervalMs: 6200,
      };
    case "offline":
      return {
        tier,
        speedScale: 0.72,
        lowestPct,
        lowestLabel,
        hasAuthError,
        clickActions: ["wave", "poke"],
        doubleClickActions: ["wave"],
        idleActions: ["idle"],
        idleIntervalMs: 12000,
      };
    default:
      return {
        tier: "steady",
        speedScale: 1.0,
        lowestPct,
        lowestLabel,
        hasAuthError,
        clickActions: ["poke", "wave", "scan", "charge"],
        doubleClickActions: ["wave", "scan", "happy_spin"],
        idleActions: ["scan", "wave", "charge"],
        idleIntervalMs: 8200,
      };
  }
}

export interface UsePetMotionRigOptions {
  mood: PetMood;
  quotaTier?: QuotaEnergyTier;
  animated?: boolean;
  interactive?: boolean;
  autoIdleActions?: boolean;
  externalAction?: PetActionId | null;
  lookOverride?: { x: number; y: number } | null;
  onActionTriggered?: (action: PetActionId) => void;
}

const CLICK_ACTION_BY_TIER: Record<QuotaEnergyTier, PetActionId[]> = {
  abundant: ["poke", "happy_spin", "boost", "wave"],
  recharged: ["happy_spin", "boost", "wave"],
  steady: ["poke", "wave", "scan", "charge"],
  low: ["charge", "poke", "scan"],
  critical: ["shield_alert", "scan", "charge"],
  offline: ["wave", "poke"],
};

export function usePetMotionRig({
  mood,
  quotaTier,
  animated = true,
  interactive = true,
  autoIdleActions = true,
  externalAction = null,
  lookOverride = null,
  onActionTriggered,
}: UsePetMotionRigOptions) {
  const [look, setLook] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isBlinking, setIsBlinking] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [internalAction, setInternalAction] = useState<PetActionId>("idle");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const actionTimerRef = useRef<number | null>(null);
  const clickIdxRef = useRef(0);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const triggerAction = useCallback(
    (action: PetActionId, customDurationMs?: number) => {
      if (actionTimerRef.current) {
        window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = null;
      }
      setInternalAction(action);
      onActionTriggered?.(action);
      if (action !== "idle") {
        const meta = PET_ACTIONS.find((a) => a.id === action);
        const ms = customDurationMs ?? meta?.durationMs ?? 2000;
        if (ms > 0) {
          actionTimerRef.current = window.setTimeout(() => {
            setInternalAction("idle");
            actionTimerRef.current = null;
          }, ms);
        }
      }
    },
    [onActionTriggered]
  );

  // Clean up action timer on unmount
  useEffect(() => {
    return () => {
      if (actionTimerRef.current) window.clearTimeout(actionTimerRef.current);
    };
  }, []);

  // Natural random eye blinking (with occasional double-blink)
  useEffect(() => {
    if (!animated || mood === "offline") {
      setIsBlinking(false);
      return;
    }
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    let t3: number | null = null;

    const scheduleBlink = () => {
      const delay = 2200 + Math.random() * 2800;
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setIsBlinking(true);
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setIsBlinking(false);
          // 24% chance of cute double-blink
          if (Math.random() < 0.24) {
            t3 = window.setTimeout(() => {
              if (!alive) return;
              setIsBlinking(true);
              window.setTimeout(() => {
                if (alive) setIsBlinking(false);
                if (alive) scheduleBlink();
              }, 115);
            }, 140);
          } else {
            scheduleBlink();
          }
        }, 125);
      }, delay);
    };

    scheduleBlink();
    return () => {
      alive = false;
      if (t1) window.clearTimeout(t1);
      if (t2) window.clearTimeout(t2);
      if (t3) window.clearTimeout(t3);
    };
  }, [animated, mood]);

  const resolvedTier: QuotaEnergyTier =
    quotaTier ??
    (mood === "alert"
      ? "critical"
      : mood === "celebrate"
      ? "recharged"
      : mood === "sleepy"
      ? "low"
      : mood === "offline"
      ? "offline"
      : mood === "happy"
      ? "abundant"
      : "steady");

  // Autonomous lively idle gestures adapted to real quota level
  useEffect(() => {
    if (!animated || !autoIdleActions || externalAction) return;
    let alive = true;
    let timer: number | null = null;

    const scheduleIdleGesture = () => {
      const baseDelay =
        resolvedTier === "recharged"
          ? 5600
          : resolvedTier === "critical"
          ? 6200
          : resolvedTier === "abundant"
          ? 6800
          : resolvedTier === "low"
          ? 9600
          : 8200;
      const delay = baseDelay + Math.random() * 5500;
      timer = window.setTimeout(() => {
        if (!alive) return;
        const pool: PetActionId[] =
          resolvedTier === "critical"
            ? ["shield_alert", "scan"]
            : resolvedTier === "recharged"
            ? ["boost", "happy_spin", "wave"]
            : resolvedTier === "abundant"
            ? ["wave", "boost", "happy_spin", "scan"]
            : resolvedTier === "low"
            ? ["charge", "scan"]
            : resolvedTier === "offline"
            ? ["idle"]
            : ["scan", "wave", "charge"];
        const picked = pool[Math.floor(Math.random() * pool.length)];
        if (picked !== "idle") {
          triggerAction(picked);
        }
        scheduleIdleGesture();
      }, delay);
    };

    scheduleIdleGesture();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [animated, autoIdleActions, externalAction, resolvedTier, triggerAction]);

  // Global/container smooth cursor gaze tracking (Live2D LookAt simulation)
  useEffect(() => {
    if (!interactive || !animated || lookOverride) return;

    const onPointerMove = (e: MouseEvent) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const nx = Math.max(-1, Math.min(1, (e.clientX - cx) / Math.max(rect.width * 0.9, 120)));
      const ny = Math.max(-1, Math.min(1, (e.clientY - cy) / Math.max(rect.height * 0.9, 120)));
      setLook({ x: nx, y: ny });
    };

    const onPointerLeaveWindow = () => {
      setLook({ x: 0, y: 0 });
    };

    window.addEventListener("mousemove", onPointerMove, { passive: true });
    window.addEventListener("mouseleave", onPointerLeaveWindow);
    return () => {
      window.removeEventListener("mousemove", onPointerMove);
      window.removeEventListener("mouseleave", onPointerLeaveWindow);
    };
  }, [interactive, animated, lookOverride]);

  const effectiveLook = lookOverride ?? look;
  const effectiveAction: PetActionId = externalAction ?? internalAction;

  const handleMouseEnter = () => {
    if (!interactive) return;
    setIsHovered(true);
  };

  const handleMouseLeave = () => {
    if (!interactive) return;
    setIsHovered(false);
    if (!lookOverride) {
      setLook({ x: 0, y: 0 });
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!interactive || e.button !== 0) return;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    if (!interactive || e.button !== 0 || !pointerDownPosRef.current) return;
    const dx = Math.abs(e.clientX - pointerDownPosRef.current.x);
    const dy = Math.abs(e.clientY - pointerDownPosRef.current.y);
    pointerDownPosRef.current = null;
    // Only trigger playful click reaction if user clicked (not dragged the window)
    if (dx <= 5 && dy <= 5) {
      const cycle = CLICK_ACTION_BY_TIER[resolvedTier] || CLICK_ACTION_BY_TIER.steady;
      const next = cycle[clickIdxRef.current % cycle.length];
      clickIdxRef.current += 1;
      triggerAction(next);
    }
  };

  return {
    containerRef,
    lookX: effectiveLook.x,
    lookY: effectiveLook.y,
    isBlinking,
    isHovered,
    activeAction: effectiveAction,
    triggerAction,
    handlers: {
      onMouseEnter: handleMouseEnter,
      onMouseLeave: handleMouseLeave,
      onMouseDown: handleMouseDown,
      onMouseUp: handleMouseUp,
    },
  };
}
