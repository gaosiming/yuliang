import { useCallback, useEffect, useRef, useState } from "react";
import type { PetMood } from "../types";

export const BUILTIN_STARFLEET_ID = "builtin:starfleet";

export type BuiltInMascotId = "liangbao" | "starfleet";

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
    label: "待机巡航 (Idle)",
    shortLabel: "待机",
    description: "自然呼吸悬浮 + 自主眨眼 + 视线追踪",
    durationMs: 0,
  },
  {
    id: "wave",
    label: "打招呼 / 敬礼 (Wave)",
    shortLabel: "挥手敬礼",
    description: "粮宝招手抖耳 / 星巡机甲举臂星际敬礼",
    durationMs: 2200,
  },
  {
    id: "scan",
    label: "全息雷达扫描 (Scan)",
    shortLabel: "雷达巡检",
    description: "护目镜/目镜释放青色扫描光束巡检额度",
    durationMs: 2600,
  },
  {
    id: "boost",
    label: "跃迁加速爆发 (Boost)",
    shortLabel: "跃迁加速",
    description: "离子推进器加力 / 饭碗金豆泉涌冲刺",
    durationMs: 2200,
  },
  {
    id: "charge",
    label: "能量充能 / 炫饭 (Charge)",
    shortLabel: "充能炫饭",
    description: "胸口方舟反应堆吸能 / 鼓腮帮子大口囤粮",
    durationMs: 2400,
  },
  {
    id: "poke",
    label: "戳一戳弹跳 (Poke)",
    shortLabel: "戳一戳",
    description: "果冻弹性挤压反馈 + 惊喜表情",
    durationMs: 950,
  },
  {
    id: "happy_spin",
    label: "开心翻滚转圈 (Spin)",
    shortLabel: "开心转圈",
    description: "360° 空中回旋特技 + 礼花星光",
    durationMs: 1350,
  },
  {
    id: "shield_alert",
    label: "紧急警戒护盾 (Shield)",
    shortLabel: "警戒护盾",
    description: "展开六边形全息能量盾 / 红色警报频闪",
    durationMs: 2800,
  },
];

export const PET_MOODS: Array<{ id: PetMood; label: string; hint: string }> = [
  { id: "happy", label: "充裕开心", hint: "余粮充足 · 满能量态" },
  { id: "normal", label: "平稳巡航", hint: "日常守护 · 柔和呼吸" },
  { id: "sleepy", label: "偏低预警", hint: "余量偏低 · 节能提醒" },
  { id: "alert", label: "告急警报", hint: "耗尽或鉴权异常 · 紧急告警" },
  { id: "celebrate", label: "重置狂欢", hint: "窗口刚刷新 · 满血复活" },
  { id: "offline", label: "离线休眠", hint: "离线守护 · 低功耗待机" },
];

export function resolveBuiltInMascotId(modelId: string | null | undefined): BuiltInMascotId {
  return modelId === BUILTIN_STARFLEET_ID ? "starfleet" : "liangbao";
}

export interface UsePetMotionRigOptions {
  mood: PetMood;
  animated?: boolean;
  interactive?: boolean;
  autoIdleActions?: boolean;
  externalAction?: PetActionId | null;
  lookOverride?: { x: number; y: number } | null;
  onActionTriggered?: (action: PetActionId) => void;
}

const CLICK_ACTION_CYCLE: PetActionId[] = ["poke", "wave", "scan", "boost", "charge", "happy_spin"];

export function usePetMotionRig({
  mood,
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

  // Autonomous lively idle gestures so the pet feels genuinely alive even when untouched
  useEffect(() => {
    if (!animated || !autoIdleActions || externalAction) return;
    let alive = true;
    let timer: number | null = null;

    const scheduleIdleGesture = () => {
      const delay = 7000 + Math.random() * 6500;
      timer = window.setTimeout(() => {
        if (!alive) return;
        const pool: PetActionId[] =
          mood === "alert"
            ? ["shield_alert", "scan"]
            : mood === "celebrate"
            ? ["boost", "happy_spin", "wave"]
            : mood === "sleepy"
            ? ["charge", "scan"]
            : mood === "offline"
            ? ["idle"]
            : ["scan", "wave", "charge", "boost"];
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
  }, [animated, autoIdleActions, externalAction, mood, triggerAction]);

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
      const next = CLICK_ACTION_CYCLE[clickIdxRef.current % CLICK_ACTION_CYCLE.length];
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
