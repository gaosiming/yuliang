import React, { useId } from "react";
import { CalendarClock, Infinity as InfinityIcon, RotateCw, Zap } from "lucide-react";
import {
  formatMoney,
  formatResetClock,
  formatShortCountdown,
  formatWindowValue,
  getAccountUsedPct,
  getEffectiveUsedAmount,
  getWindowUsedPct,
  resolveDualQuotaWindows,
} from "../api";
import type { AccountRecord, QuotaDisplayMode, QuotaWindow } from "../types";

interface RingGaugeProps {
  /** Arc fill percentage (0-100) for the active display dimension */
  fillPct: number | null;
  /** Remaining percentage (0-100) used to evaluate health severity consistently */
  remainingPct: number | null;
  variant: "5h" | "1w";
  warnThreshold: number;
  unlimited?: boolean;
  centerText: string;
}

const RingGauge: React.FC<RingGaugeProps> = ({
  fillPct,
  remainingPct,
  variant,
  warnThreshold,
  unlimited = false,
  centerText,
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `ring-${variant}-${uid}`;

  const size = 46;
  const stroke = 4.2;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const isCritical = remainingPct !== null && remainingPct <= Math.min(10, warnThreshold * 0.5);
  const isWarning = remainingPct !== null && !isCritical && remainingPct <= warnThreshold;

  const [stopA, stopB] = isCritical
    ? ["#fb7185", "#e11d48"]
    : isWarning
    ? ["#fcd34d", "#f59e0b"]
    : variant === "5h"
    ? ["#22d3ee", "#34d399"]
    : ["#818cf8", "#38bdf8"];

  const clamped = fillPct !== null ? Math.max(0, Math.min(100, fillPct)) : 0;
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <div className="relative w-[46px] h-[46px] shrink-0 flex items-center justify-center">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={stopA} />
            <stop offset="100%" stopColor={stopB} />
          </linearGradient>
        </defs>
        {/* Track */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeDasharray={unlimited || fillPct === null ? "3 3" : undefined}
          className={unlimited ? "text-slate-700/60" : "text-slate-800/90"}
        />
        {/* Active Progress Arc */}
        {!unlimited && fillPct !== null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="transition-all duration-500 ease-out"
          />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        {unlimited ? (
          <InfinityIcon className="w-4 h-4 text-slate-500" />
        ) : (
          <span
            className={`text-[10px] font-bold font-mono tabular-nums leading-none ${
              isCritical
                ? "text-rose-300"
                : isWarning
                ? "text-amber-300"
                : variant === "5h"
                ? "text-cyan-200"
                : "text-indigo-200"
            }`}
          >
            {centerText}
          </span>
        )}
      </div>
    </div>
  );
};

interface WindowTileProps {
  variant: "5h" | "1w";
  window: QuotaWindow | null;
  warnThreshold: number;
  nowMs: number;
  displayMode: QuotaDisplayMode;
  fallbackHint: string;
  fallbackSub: string;
}

const WindowBentoTile: React.FC<WindowTileProps> = ({
  variant,
  window: win,
  warnThreshold,
  nowMs,
  displayMode,
  fallbackHint,
  fallbackSub,
}) => {
  const is5h = variant === "5h";
  const isUsed = displayMode === "used";

  if (!win) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800/90 bg-slate-950/45 p-2.5 flex items-center gap-2.5 min-w-0">
        <RingGauge
          fillPct={null}
          remainingPct={null}
          variant={variant}
          warnThreshold={warnThreshold}
          unlimited
          centerText="∞"
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1 text-[10px] font-medium text-slate-500">
            {is5h ? (
              <Zap className="w-3 h-3 text-slate-500 shrink-0" />
            ) : (
              <CalendarClock className="w-3 h-3 text-slate-500 shrink-0" />
            )}
            <span className="truncate">{is5h ? "5h 窗口" : "1w 周窗口"}</span>
          </div>
          <div className="text-xs font-semibold text-slate-400 truncate">{fallbackHint}</div>
          <div className="text-[10px] text-slate-500 truncate">{fallbackSub}</div>
        </div>
      </div>
    );
  }

  const remPct = win.remainingPct;
  const usedPct = getWindowUsedPct(win);
  const fillPct = isUsed ? usedPct : remPct;
  const isCritical = remPct !== null && remPct <= Math.min(10, warnThreshold * 0.5);
  const isWarning = remPct !== null && !isCritical && remPct <= warnThreshold;

  const borderTone = isCritical
    ? "border-rose-500/45 bg-gradient-to-br from-rose-500/15 via-slate-950/85 to-slate-950/90"
    : isWarning
    ? "border-amber-500/40 bg-gradient-to-br from-amber-500/10 via-slate-950/85 to-slate-950/90"
    : is5h
    ? "border-cyan-500/25 bg-gradient-to-br from-cyan-500/10 via-slate-950/85 to-emerald-500/5"
    : "border-indigo-500/25 bg-gradient-to-br from-indigo-500/10 via-slate-950/85 to-sky-500/5";

  const shortCd = formatShortCountdown(win.resetAt, nowMs);
  const clockStr = formatResetClock(win.resetAt, nowMs);

  const ringText = isUsed
    ? usedPct !== null
      ? `${usedPct.toFixed(0)}%`
      : win.used !== null
      ? `$${win.used < 10 ? win.used.toFixed(1) : win.used.toFixed(0)}`
      : "--"
    : remPct !== null
    ? `${remPct.toFixed(0)}%`
    : win.used !== null
    ? `$${win.used < 10 ? win.used.toFixed(1) : win.used.toFixed(0)}`
    : "--";

  const mainValue = formatWindowValue(win, displayMode);
  const secondaryChip = isUsed
    ? remPct !== null
      ? `剩${remPct.toFixed(0)}%`
      : win.remaining !== null
      ? `剩${win.unit === "USD" || win.unit === "CNY" ? formatMoney(win.remaining, win.unit) : win.remaining}`
      : null
    : usedPct !== null
    ? `用${usedPct.toFixed(0)}%`
    : win.used !== null
    ? `用${win.unit === "USD" || win.unit === "CNY" ? formatMoney(win.used, win.unit) : win.used}`
    : null;

  return (
    <div
      className={`rounded-xl border ${borderTone} p-2.5 flex items-center gap-2.5 min-w-0 transition`}
      title={win.detail ? `${win.label} · ${win.detail}` : win.label}
    >
      <RingGauge
        fillPct={fillPct}
        remainingPct={remPct}
        variant={variant}
        warnThreshold={warnThreshold}
        centerText={ringText}
      />

      <div className="min-w-0 flex-1 space-y-1">
        {/* Window tag + opposite dimension micro-chip */}
        <div className="flex items-center justify-between gap-1">
          <span
            className={`inline-flex items-center gap-1 text-[10px] font-semibold tracking-wide ${
              isCritical
                ? "text-rose-300"
                : isWarning
                ? "text-amber-300"
                : is5h
                ? "text-cyan-300"
                : "text-indigo-300"
            }`}
          >
            {is5h ? <Zap className="w-3 h-3 shrink-0" /> : <CalendarClock className="w-3 h-3 shrink-0" />}
            {is5h ? (isUsed ? "5h 用量" : "5h 余量") : isUsed ? "1w 用量" : "1w 余量"}
          </span>
          {secondaryChip && (
            <span className="text-[9px] text-slate-400 font-mono shrink-0">{secondaryChip}</span>
          )}
        </div>

        <div className="text-sm font-bold text-white leading-tight truncate tabular-nums">
          {mainValue}
        </div>

        {/* Reset countdown + exact clock pill */}
        <div className="flex items-center gap-1 text-[10px] leading-none min-w-0">
          <RotateCw
            className={`w-2.5 h-2.5 shrink-0 ${
              shortCd ? (is5h ? "text-cyan-400/80" : "text-indigo-400/80") : "text-slate-600"
            }`}
          />
          {shortCd ? (
            <span className="truncate text-slate-300 font-mono" title={clockStr || undefined}>
              {shortCd}
              {clockStr && <span className="text-slate-500 font-sans ml-1">({clockStr})</span>}
            </span>
          ) : (
            <span className="text-slate-500 truncate">
              {remPct !== null && remPct >= 99.5
                ? isUsed
                  ? "暂未消耗"
                  : "满血待机"
                : "待记录刷新"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

function formatPoolChipText(raw: string, displayMode: QuotaDisplayMode): string {
  if (displayMode !== "used" || raw.includes("已用") || raw.includes("用")) {
    return raw;
  }
  return raw.replace(/(\d+(?:\.\d+)?)%/g, (_m, numStr: string) => {
    const num = Number(numStr);
    if (!Number.isFinite(num)) return `${numStr}%`;
    const used = Math.max(0, Math.min(100, 100 - num));
    return `用${used % 1 === 0 ? used.toFixed(0) : used.toFixed(1)}%`;
  });
}

interface QuotaDualWindowPanelProps {
  account: AccountRecord;
  nowMs: number;
  displayMode?: QuotaDisplayMode;
}

/**
 * Designed Dual-Window Quota Telemetry Panel for account cards.
 * - Supports both `remaining` (余额/余量) and `used` (用量/已用) perspectives seamlessly.
 * - Always presents both 5h burst window & 1w weekly window with circular ring gauges,
 *   countdowns, and exact local refresh clock times.
 */
export const QuotaDualWindowPanel: React.FC<QuotaDualWindowPanelProps> = ({
  account,
  nowMs,
  displayMode = "remaining",
}) => {
  const isUsed = displayMode === "used";
  const { fiveHour, weekly } = resolveDualQuotaWindows(account);
  const hasAnyWindow = Boolean(fiveHour || weekly);

  const remPct = account.remainingPct;
  const usedPct = getAccountUsedPct(account);
  const effUsed = getEffectiveUsedAmount(account.used, account.total, account.remaining);
  const barPct = isUsed ? usedPct : remPct;
  const barColor =
    account.health === "auth_error" || account.health === "critical"
      ? "bg-rose-500"
      : account.health === "warning"
      ? "bg-amber-400"
      : account.health === "offline_cached"
      ? "bg-slate-500"
      : isUsed
      ? "bg-cyan-500"
      : "bg-emerald-500";

  // Show top balance/usage hero when account is monetary/local/tokens OR doesn't have dual percentage windows
  const showBalanceHero =
    !hasAnyWindow ||
    account.quotaMode === "currency" ||
    account.quotaMode === "unlimited_local" ||
    account.quotaMode === "tokens" ||
    account.quotaMode === "requests";

  // Parse model-pool breakdown chips from window detail (e.g. "Gemini 92% · Claude/GPT 80%")
  const poolChips: Array<{ windowTag: string; text: string }> = [];
  if (fiveHour?.detail) {
    for (const part of fiveHour.detail.split("·").map((s) => s.trim()).filter(Boolean)) {
      poolChips.push({ windowTag: "5h", text: formatPoolChipText(part, displayMode) });
    }
  }
  if (weekly?.detail) {
    for (const part of weekly.detail.split("·").map((s) => s.trim()).filter(Boolean)) {
      poolChips.push({ windowTag: "1w", text: formatPoolChipText(part, displayMode) });
    }
  }

  const fiveHourFallbackSub =
    account.quotaMode === "unlimited_local"
      ? "本地推理不限速"
      : account.quotaMode === "currency"
      ? "按余额扣费"
      : "无短时限流";

  const weeklyFallbackHint =
    account.resetPolicy === "monthly"
      ? "按月重置"
      : account.resetPolicy === "daily"
      ? "每日重置"
      : "无 1w 限制";

  const weeklyFallbackSub =
    account.nextResetAt && (account.resetPolicy === "monthly" || account.resetPolicy === "daily")
      ? `↻ ${formatShortCountdown(account.nextResetAt, nowMs) || "即将刷新"}`
      : account.quotaMode === "currency"
      ? "余额长期有效"
      : "不限周总量";

  const formatMetricFigure = (val: number | null, mode: AccountRecord["quotaMode"]) => {
    if (val === null) return "--";
    if (mode === "currency") return formatMoney(val, account.currency);
    if (mode === "percentage") return `${val.toFixed(1)}%`;
    return `${val.toLocaleString()} ${account.currency}`;
  };

  const heroTitle =
    account.quotaMode === "unlimited_local"
      ? "已装载本地模型"
      : isUsed
      ? account.quotaMode === "currency"
        ? "当前累计用量"
        : "已消耗额度"
      : account.quotaMode === "currency"
      ? "账户可用余额"
      : "当前可用余量";

  const heroValue =
    account.quotaMode === "unlimited_local"
      ? `${account.remaining ?? 0} 个模型`
      : isUsed
      ? account.quotaMode === "percentage"
        ? usedPct !== null
          ? `${usedPct.toFixed(1)}%`
          : "--"
        : effUsed !== null
        ? formatMetricFigure(effUsed, account.quotaMode)
        : account.remaining !== null
        ? "--"
        : "--"
      : account.quotaMode === "percentage"
      ? `${account.remaining?.toFixed(1) ?? "--"}%`
      : account.remaining !== null
      ? formatMetricFigure(account.remaining, account.quotaMode)
      : "--";

  return (
    <div className="space-y-2.5">
      {/* Monetary / Local / Primary Balance or Usage Strip */}
      {showBalanceHero && (
        <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-3 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <div className="text-[11px] text-slate-400">{heroTitle}</div>
              <div className="text-xl font-bold text-white mt-0.5 tabular-nums">{heroValue}</div>
            </div>

            <div className="text-right text-[11px] text-slate-400 space-y-0.5 tabular-nums">
              {account.total !== null && (
                <div>
                  总额:{" "}
                  {account.quotaMode === "currency"
                    ? formatMoney(account.total, account.currency)
                    : account.quotaMode === "percentage"
                    ? `${account.total.toFixed(0)}%`
                    : account.total.toLocaleString()}
                </div>
              )}
              {isUsed ? (
                account.remaining !== null && account.quotaMode !== "unlimited_local" && (
                  <div className="text-emerald-300/90">
                    剩余: {formatMetricFigure(account.remaining, account.quotaMode)}
                  </div>
                )
              ) : (
                effUsed !== null &&
                account.quotaMode !== "unlimited_local" && (
                  <div className="text-cyan-300/90">
                    已用: {formatMetricFigure(effUsed, account.quotaMode)}
                  </div>
                )
              )}
            </div>
          </div>

          {barPct !== null && (
            <div className="space-y-1">
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${barColor}`}
                  style={{ width: `${Math.max(2, Math.min(100, barPct))}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] text-slate-400">
                {isUsed ? (
                  <>
                    <span>已用 {barPct.toFixed(1)}%</span>
                    <span>
                      预警线 {(100 - account.warnThresholdPct).toFixed(0)}%
                    </span>
                  </>
                ) : (
                  <>
                    <span>剩余 {barPct.toFixed(1)}%</span>
                    <span>预警线 {account.warnThresholdPct}%</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Dual-Window Telemetry Bento Stage: 5h Burst + 1w Weekly */}
      <div className="grid grid-cols-2 gap-2">
        <WindowBentoTile
          variant="5h"
          window={fiveHour}
          warnThreshold={account.warnThresholdPct}
          nowMs={nowMs}
          displayMode={displayMode}
          fallbackHint="无 5h 限制"
          fallbackSub={fiveHourFallbackSub}
        />
        <WindowBentoTile
          variant="1w"
          window={weekly}
          warnThreshold={account.warnThresholdPct}
          nowMs={nowMs}
          displayMode={displayMode}
          fallbackHint={weeklyFallbackHint}
          fallbackSub={weeklyFallbackSub}
        />
      </div>

      {/* Model Pool Breakdown Micro-Chips (e.g. Antigravity Gemini / Claude / Argon) */}
      {poolChips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {poolChips.slice(0, 6).map((chip, idx) => (
            <span
              key={`${chip.windowTag}-${idx}`}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] border ${
                chip.windowTag === "5h"
                  ? "border-cyan-500/20 bg-cyan-500/10 text-cyan-200/90"
                  : "border-indigo-500/20 bg-indigo-500/10 text-indigo-200/90"
              }`}
            >
              <span className="opacity-70 font-mono">{chip.windowTag}</span>
              <span>{chip.text}</span>
            </span>
          ))}
        </div>
      )}

      {/* Additional notes (only when not redundant with poolChips) & rate limits */}
      {account.notes && poolChips.length === 0 && (
        <div
          className="text-[11px] text-slate-300/90 px-2.5 py-1.5 rounded-lg bg-slate-950/50 border border-slate-800/60 leading-relaxed break-words"
          title={account.notes}
        >
          {account.notes}
        </div>
      )}

      {(account.rateLimitRemainingReq !== null || account.rateLimitRemainingTok !== null) && (
        <div className="text-[11px] text-cyan-300/90 flex flex-wrap gap-2 px-2.5 py-1 rounded-lg bg-cyan-500/5 border border-cyan-500/15">
          {account.rateLimitRemainingReq !== null && (
            <span>RPM余量: {account.rateLimitRemainingReq}</span>
          )}
          {account.rateLimitRemainingTok !== null && (
            <span>TPM余量: {account.rateLimitRemainingTok.toLocaleString()}</span>
          )}
        </div>
      )}
    </div>
  );
};

interface CompactDualWindowPillsProps {
  account: AccountRecord;
  nowMs: number;
  size?: "topbar" | "pet";
  displayMode?: QuotaDisplayMode;
}

/**
 * Compact dual-window (5h + 1w) mini pill badges for Top Header Carousel & Live2D Pet Ticker.
 */
export const CompactDualWindowPills: React.FC<CompactDualWindowPillsProps> = ({
  account,
  nowMs,
  size = "topbar",
  displayMode = "remaining",
}) => {
  const isUsed = displayMode === "used";
  const { fiveHour, weekly } = resolveDualQuotaWindows(account);
  if (!fiveHour && !weekly) {
    return null;
  }

  const renderPill = (variant: "5h" | "1w", w: QuotaWindow | null) => {
    const is5h = variant === "5h";
    const isPet = size === "pet";
    if (!w) {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-md border border-dashed ${
            isPet
              ? "border-slate-600 bg-[#12192A] text-slate-300 px-1.5 py-0.5 text-[9px] flex-1 justify-center"
              : "border-slate-700/80 bg-slate-900/60 text-slate-500 px-2 py-0.5 text-[10px]"
          }`}
        >
          <span className="font-mono">{variant}</span>
          <span>无限</span>
        </span>
      );
    }
    const remPct = w.remainingPct;
    const usedPct = getWindowUsedPct(w);
    const barPct = isUsed ? usedPct : remPct;
    const isCrit = remPct !== null && remPct <= 10;
    const isWarn = remPct !== null && !isCrit && remPct <= account.warnThresholdPct;
    const cd = formatShortCountdown(w.resetAt, nowMs);
    const clk = formatResetClock(w.resetAt, nowMs);
    const val = formatWindowValue(w, displayMode);

    const tone = isPet
      ? isCrit
        ? "border-rose-400/75 bg-[#2F101E] text-rose-100"
        : isWarn
        ? "border-amber-400/75 bg-[#2D1F0B] text-amber-100"
        : is5h
        ? "border-cyan-400/55 bg-[#0D2537] text-cyan-100"
        : "border-indigo-400/55 bg-[#191D3D] text-indigo-100"
      : isCrit
      ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
      : isWarn
      ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
      : is5h
      ? "border-cyan-500/30 bg-cyan-500/15 text-cyan-200"
      : "border-indigo-500/30 bg-indigo-500/15 text-indigo-200";

    const barTone = isCrit
      ? "bg-rose-400"
      : isWarn
      ? "bg-amber-400"
      : is5h
      ? "bg-cyan-400"
      : "bg-indigo-400";

    const modeHint = isUsed ? "已用" : "剩余";
    return (
      <span
        className={`relative overflow-hidden inline-flex items-center gap-1 rounded-md border font-mono tabular-nums ${tone} ${
          isPet ? "px-1.5 py-0.5 text-[9px] flex-1 justify-between" : "px-2 py-0.5 text-[10px]"
        }`}
        title={clk ? `${w.label} · ${modeHint} ${val} · ${clk} 刷新` : `${w.label} · ${modeHint} ${val}`}
      >
        <span className="inline-flex items-center gap-0.5 shrink-0">
          {is5h ? <Zap className="w-2.5 h-2.5" /> : <CalendarClock className="w-2.5 h-2.5" />}
          <span className={isPet ? "opacity-90" : "opacity-80"}>{variant}</span>
          <strong className="font-semibold text-white">
            {isUsed && val !== "--" && !val.startsWith("剩") ? `用${val}` : val}
          </strong>
        </span>
        {cd && <span className={`${isPet ? "opacity-90" : "opacity-75"} text-[9px] truncate`}>↻{cd}</span>}
        {barPct !== null && (
          <span
            className={`absolute bottom-0 left-0 h-[2px] ${barTone} transition-all duration-300`}
            style={{ width: `${Math.max(4, Math.min(100, barPct))}%` }}
          />
        )}
      </span>
    );
  };

  return (
    <div className={`flex items-center gap-1.5 ${size === "pet" ? "w-full" : "shrink-0"}`}>
      {renderPill("5h", fiveHour)}
      {renderPill("1w", weekly)}
    </div>
  );
};
