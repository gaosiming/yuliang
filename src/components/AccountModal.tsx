import React, { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ChevronDown,
  ChevronRight,
  CopyPlus,
  FileCode2,
  FolderOpen,
  KeyRound,
  Loader2,
  PlusCircle,
  Sparkles,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type {
  AccountRecord,
  CreateAccountInput,
  ProviderSpec,
  QuotaMode,
  QuotaWindow,
  ResetPolicy,
} from "../types";

function isoToDatetimeLocal(iso?: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours()
  )}:${pad(dt.getMinutes())}`;
}

function datetimeLocalToIso(val: string): string | null {
  if (!val.trim()) return null;
  const dt = new Date(val);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

interface AccountModalProps {
  providers: ProviderSpec[];
  editing?: AccountRecord | null;
  cloningFrom?: AccountRecord | null;
  initialProviderId?: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  providers,
  editing,
  cloningFrom,
  initialProviderId,
  onClose,
  onSaved,
}) => {
  const seed = editing || cloningFrom;
  const defaultPid = seed?.providerId || initialProviderId || "deepseek";
  const matchedSpec = providers.find((p) => p.id === defaultPid);

  const [providerId, setProviderId] = useState(defaultPid);
  const [customProviderName, setCustomProviderName] = useState(seed?.providerName || "");
  const [label, setLabel] = useState(
    editing
      ? editing.label
      : cloningFrom
      ? `${cloningFrom.label} (分身)`
      : matchedSpec?.name || ""
  );
  const [accountGroup, setAccountGroup] = useState(
    editing?.accountGroup || (cloningFrom ? "多账号分身" : "主号")
  );
  const [profileDir, setProfileDir] = useState(
    editing?.profileDir || ""
  );
  const [secretToken, setSecretToken] = useState("");
  const [baseUrl, setBaseUrl] = useState(
    seed?.baseUrl || matchedSpec?.defaultBaseUrl || ""
  );
  const [tagsText, setTagsText] = useState(
    (editing?.tags || (cloningFrom ? [...cloningFrom.tags, "分身"] : ["主力"])).join(", ")
  );
  const [quotaMode, setQuotaMode] = useState<QuotaMode>(
    seed?.quotaMode || (defaultPid === "antigravity" || defaultPid === "github_copilot" ? "percentage" : "currency")
  );
  const [currency, setCurrency] = useState(
    seed?.currency || matchedSpec?.defaultCurrency || "USD"
  );
  const [total, setTotal] = useState(seed?.total?.toString() || "");
  const [remaining, setRemaining] = useState(editing?.remaining?.toString() || "");
  const [resetPolicy, setResetPolicy] = useState<ResetPolicy>(
    seed?.resetPolicy ||
      (defaultPid === "antigravity" || defaultPid === "claude_code" || defaultPid === "codex_cli"
        ? "rolling_hours"
        : defaultPid === "github_copilot"
        ? "monthly"
        : "none")
  );
  const [resetHours, setResetHours] = useState(
    (seed?.resetIntervalHours || 5).toString()
  );
  const [resetDay, setResetDay] = useState((seed?.resetDayOfMonth || 1).toString());
  const [warnPct, setWarnPct] = useState((seed?.warnThresholdPct || 20).toString());
  const [remindMins, setRemindMins] = useState(
    (seed?.remindBeforeMinutes || 15).toString()
  );
  const [notes, setNotes] = useState(editing?.notes || "");

  // Dual-window (5h + 1w) optional manual calibration
  const existing5h = seed?.quotaWindows?.find((w) => w.kind === "5h" || w.windowId === "5h");
  const existing1w = seed?.quotaWindows?.find((w) => w.kind === "1w" || w.windowId === "1w");
  const [showDualWindows, setShowDualWindows] = useState(Boolean(existing5h || existing1w));
  const [win5hPct, setWin5hPct] = useState(
    existing5h?.remainingPct !== null && existing5h?.remainingPct !== undefined
      ? String(existing5h.remainingPct)
      : ""
  );
  const [win5hReset, setWin5hReset] = useState(isoToDatetimeLocal(existing5h?.resetAt));
  const [win1wPct, setWin1wPct] = useState(
    existing1w?.remainingPct !== null && existing1w?.remainingPct !== undefined
      ? String(existing1w.remainingPct)
      : ""
  );
  const [win1wReset, setWin1wReset] = useState(isoToDatetimeLocal(existing1w?.resetAt));

  // Tier 4 Custom JSONPath Probe
  const [showProbe, setShowProbe] = useState(!!seed?.customProbe);
  const [probeUrl, setProbeUrl] = useState(seed?.customProbe?.url || "");
  const [probeMethod, setProbeMethod] = useState(seed?.customProbe?.method || "GET");
  const [probeHeaders, setProbeHeaders] = useState(
    seed?.customProbe?.headersJson ||
      '{\n  "Authorization": "Bearer {{api_key}}"\n}'
  );
  const [probeRemPath, setProbeRemPath] = useState(
    seed?.customProbe?.remainingPath || "$.data.balance"
  );
  const [probeTotalPath, setProbeTotalPath] = useState(
    seed?.customProbe?.totalPath || ""
  );
  const [probeResetPath, setProbeResetPath] = useState(
    seed?.customProbe?.resetAtPath || ""
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePickProfileDir = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择多账号分身配置目录（如 ~/.claude-work、~/.codex-2）",
    });
    if (typeof picked === "string") setProfileDir(picked);
  };

  const handlePickProfileFile = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      directory: false,
      multiple: false,
      title: "选择独立凭证文件（如 .env.work、auth.json、hosts.json）",
    });
    if (typeof picked === "string") setProfileDir(picked);
  };

  const handleProviderChange = (newId: string) => {
    setProviderId(newId);
    const spec = providers.find((p) => p.id === newId);
    if (spec) {
      if (!editing && !cloningFrom) setLabel(spec.name);
      setBaseUrl(spec.defaultBaseUrl || "");
      setCurrency(spec.defaultCurrency);
      if (spec.id === "claude_code" || spec.id === "codex_cli") {
        setResetPolicy("rolling_hours");
        setResetHours("5");
      } else if (spec.id === "github_copilot") {
        setQuotaMode("percentage");
        setResetPolicy("monthly");
      } else if (spec.id === "antigravity") {
        setQuotaMode("percentage");
        setResetPolicy("rolling_hours");
        setResetHours("5");
      }
    }
  };

  const buildQuotaWindows = (): QuotaWindow[] => {
    const out: QuotaWindow[] = [];
    const has5hInput = win5hPct.trim() !== "" || win5hReset.trim() !== "";
    if (has5hInput) {
      const parsed = win5hPct.trim() !== "" ? Number(win5hPct) : existing5h?.remainingPct ?? null;
      const pct = parsed !== null && !Number.isNaN(parsed) ? Math.max(0, Math.min(100, parsed)) : null;
      out.push({
        windowId: "5h",
        label: existing5h?.label || "5h 瞬时池",
        kind: "5h",
        remainingPct: pct,
        remaining: pct ?? existing5h?.remaining ?? null,
        total: pct !== null ? 100 : existing5h?.total ?? null,
        used: pct !== null ? Number((100 - pct).toFixed(1)) : existing5h?.used ?? null,
        unit: pct !== null ? "%" : existing5h?.unit || "%",
        resetAt: datetimeLocalToIso(win5hReset),
        detail: existing5h?.detail ?? null,
      });
    } else if (existing5h && !showDualWindows) {
      out.push(existing5h);
    }

    const has1wInput = win1wPct.trim() !== "" || win1wReset.trim() !== "";
    if (has1wInput) {
      const parsed = win1wPct.trim() !== "" ? Number(win1wPct) : existing1w?.remainingPct ?? null;
      const pct = parsed !== null && !Number.isNaN(parsed) ? Math.max(0, Math.min(100, parsed)) : null;
      out.push({
        windowId: "1w",
        label: existing1w?.label || "1w 周粮仓",
        kind: "1w",
        remainingPct: pct,
        remaining: pct ?? existing1w?.remaining ?? null,
        total: pct !== null ? 100 : existing1w?.total ?? null,
        used: pct !== null ? Number((100 - pct).toFixed(1)) : existing1w?.used ?? null,
        unit: pct !== null ? "%" : existing1w?.unit || "%",
        resetAt: datetimeLocalToIso(win1wReset),
        detail: existing1w?.detail ?? null,
      });
    } else if (existing1w && !showDualWindows) {
      out.push(existing1w);
    }

    return out;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const customProbe =
      showProbe && probeUrl.trim()
        ? {
            url: probeUrl.trim(),
            method: probeMethod,
            headersJson: probeHeaders,
            bodyTemplate: null,
            remainingPath: probeRemPath.trim() || null,
            totalPath: probeTotalPath.trim() || null,
            usedPath: null,
            resetAtPath: probeResetPath.trim() || null,
            currency,
          }
        : null;

    const tags = tagsText
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const quotaWindows = buildQuotaWindows();

    try {
      if (editing) {
        const updated: AccountRecord = {
          ...editing,
          providerId,
          providerName:
            providerId === "custom"
              ? customProviderName.trim() || "自定义模型"
              : providers.find((p) => p.id === providerId)?.name || editing.providerName,
          label: label.trim() || editing.label,
          accountGroup: accountGroup.trim() || null,
          profileDir: profileDir.trim() || null,
          tags,
          baseUrl: baseUrl.trim() || null,
          quotaMode,
          currency,
          total: total ? Number(total) : null,
          remaining: remaining ? Number(remaining) : null,
          quotaWindows,
          resetPolicy,
          resetIntervalHours: resetPolicy === "rolling_hours" ? Number(resetHours) || 5 : null,
          resetDayOfMonth: resetPolicy === "monthly" ? Number(resetDay) || 1 : null,
          warnThresholdPct: Number(warnPct) || 20,
          remindBeforeMinutes: Number(remindMins) || 15,
          customProbe,
          notes: notes.trim() || null,
        };
        await api.updateAccount(updated, secretToken.trim() || null);
      } else {
        const input: CreateAccountInput = {
          providerId,
          providerName: providerId === "custom" ? customProviderName.trim() || "自定义模型" : null,
          category: providerId === "custom" ? "custom" : null,
          label: label.trim() || "未命名账号",
          accountGroup: accountGroup.trim() || null,
          profileDir: profileDir.trim() || null,
          tags,
          secretToken: secretToken.trim() || null,
          baseUrl: baseUrl.trim() || null,
          sources: profileDir.trim()
            ? [`分身配置: ${profileDir.trim()}`]
            : ["手动配置"],
          quotaMode,
          currency,
          remaining: remaining ? Number(remaining) : total ? Number(total) : null,
          total: total ? Number(total) : null,
          used: null,
          quotaWindows,
          resetPolicy,
          resetIntervalHours: resetPolicy === "rolling_hours" ? Number(resetHours) || 5 : null,
          resetDayOfMonth: resetPolicy === "monthly" ? Number(resetDay) || 1 : null,
          nextResetAt: null,
          warnThresholdPct: Number(warnPct) || 20,
          warnThresholdAmount: null,
          remindBeforeMinutes: Number(remindMins) || 15,
          customProbe,
          notes: notes.trim() || null,
        };
        await api.addAccount(input);
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            {cloningFrom ? (
              <CopyPlus className="w-5 h-5 text-cyan-400" />
            ) : (
              <PlusCircle className="w-5 h-5 text-indigo-400" />
            )}
            <h2 className="text-base font-semibold text-white">
              {editing
                ? "编辑大模型账号"
                : cloningFrom
                ? `添加「${cloningFrom.providerName}」多账号分身`
                : "添加大模型账号 / 多账号分身配置"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 flex-1 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">大模型厂商 / 生态</label>
              <select
                value={providerId}
                onChange={(e) => handleProviderChange(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
                <option value="custom">自定义任意大模型 / 私有网关</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">账号别名</label>
              <input
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="例如：Claude Code 工作分身 #2"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">账号分组 / 分身标识</label>
              <input
                type="text"
                value={accountGroup}
                onChange={(e) => setAccountGroup(e.target.value)}
                placeholder="如：主号 / 工作分身 / 备用号 #2"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {/* Dedicated Multi-Account Profile / Clone Directory or Credential File */}
          <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <div className="text-xs font-medium text-cyan-300">
                  多账号分身独立配置路径（可选）
                </div>
                <div className="text-[11px] text-slate-400">
                  支持指定独立分身目录（如 ~/.claude-work、~/.codex-2）或独立凭证文件（如 .env.alt、auth.json、hosts.json）
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handlePickProfileDir}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> 选目录
                </button>
                <button
                  type="button"
                  onClick={handlePickProfileFile}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
                >
                  <FileCode2 className="w-3.5 h-3.5" /> 选文件
                </button>
              </div>
            </div>
            <input
              type="text"
              value={profileDir}
              onChange={(e) => setProfileDir(e.target.value)}
              placeholder="~/.claude-work  或  C:\Users\me\.codex-alt  或  /path/to/.env.account2"
              className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          {providerId === "custom" && (
            <div>
              <label className="block text-xs text-slate-400 mb-1">自定义厂商名称</label>
              <input
                type="text"
                value={customProviderName}
                onChange={(e) => setCustomProviderName(e.target.value)}
                placeholder="例如：公司内部 LLM 网关"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1 flex items-center gap-1">
                <KeyRound className="w-3.5 h-3.5" /> API Key / Token（仅存系统钥匙串）
              </label>
              <input
                type="password"
                value={secretToken}
                onChange={(e) => setSecretToken(e.target.value)}
                placeholder={editing?.maskedSecret ? `留空保持不变 (${editing.maskedSecret})` : "sk-...（纯手动/离线规则可留空）"}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Base URL（OneAPI / NewAPI 中转站必填）
              </label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100 font-mono text-xs focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">计量方式</label>
              <select
                value={quotaMode}
                onChange={(e) => setQuotaMode(e.target.value as QuotaMode)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-slate-100"
              >
                <option value="currency">余额 (金额)</option>
                <option value="percentage">百分比 (%)</option>
                <option value="requests">请求次数</option>
                <option value="tokens">Token 额度</option>
                <option value="unlimited_local">本地无限</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">币种/单位</label>
              <input
                type="text"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">总额度（可选）</label>
              <input
                type="number"
                step="any"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                placeholder="如 20"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">当前余量（可选）</label>
              <input
                type="number"
                step="any"
                value={remaining}
                onChange={(e) => setRemaining(e.target.value)}
                placeholder="自动同步可留空"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">重置周期</label>
              <select
                value={resetPolicy}
                onChange={(e) => setResetPolicy(e.target.value as ResetPolicy)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-slate-100"
              >
                <option value="none">无周期重置</option>
                <option value="rolling_hours">滚动 N 小时</option>
                <option value="daily">每日重置</option>
                <option value="weekly">每周重置</option>
                <option value="monthly">每月重置</option>
              </select>
            </div>
            {resetPolicy === "rolling_hours" && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">滚动小时数</label>
                <input
                  type="number"
                  value={resetHours}
                  onChange={(e) => setResetHours(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
                />
              </div>
            )}
            {resetPolicy === "monthly" && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">每月重置日</label>
                <input
                  type="number"
                  min={1}
                  max={28}
                  value={resetDay}
                  onChange={(e) => setResetDay(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
                />
              </div>
            )}
            <div>
              <label className="block text-xs text-slate-400 mb-1">低余量预警 (%)</label>
              <input
                type="number"
                value={warnPct}
                onChange={(e) => setWarnPct(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">重置提前提醒(分)</label>
              <input
                type="number"
                value={remindMins}
                onChange={(e) => setRemindMins(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">标签（逗号分隔）</label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="工作, 主力, 免费额度"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">备注</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="账号用途、绑定邮箱提示等"
                className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          {/* Optional Dual-Window (5h + 1w) Manual Calibration */}
          <div className="rounded-xl border border-cyan-500/25 bg-slate-950/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowDualWindows(!showDualWindows)}
              className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-900/60"
            >
              <span className="flex items-center gap-2 text-xs font-medium text-cyan-300">
                <Sparkles className="w-4 h-4" />
                双周期额度窗口（5h 瞬时池 / 1w 周粮仓 · 自动同步或手动校准）
              </span>
              {showDualWindows ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {showDualWindows && (
              <div className="px-4 pb-4 pt-2 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* 5h Window */}
                <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-cyan-300">⚡ 5h 瞬时池</span>
                    <button
                      type="button"
                      onClick={() =>
                        setWin5hReset(
                          isoToDatetimeLocal(new Date(Date.now() + 5 * 3600 * 1000).toISOString())
                        )
                      }
                      className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25"
                    >
                      设为 5h 后
                    </button>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      5h 剩余百分比（0~100，无 5h 限制可留空）
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.1"
                      value={win5hPct}
                      onChange={(e) => setWin5hPct(e.target.value)}
                      placeholder="例如 85"
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">5h 刷新时间</label>
                    <input
                      type="datetime-local"
                      value={win5hReset}
                      onChange={(e) => setWin5hReset(e.target.value)}
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                </div>

                {/* 1w Window */}
                <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-indigo-300">📅 1w 周粮仓</span>
                    <button
                      type="button"
                      onClick={() =>
                        setWin1wReset(
                          isoToDatetimeLocal(
                            new Date(Date.now() + 7 * 86400 * 1000).toISOString()
                          )
                        )
                      }
                      className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
                    >
                      设为 7 天后
                    </button>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      1w 剩余百分比（0~100，无周限制可留空）
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.1"
                      value={win1wPct}
                      onChange={(e) => setWin1wPct(e.target.value)}
                      placeholder="例如 62"
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">1w 刷新时间</label>
                    <input
                      type="datetime-local"
                      value={win1wReset}
                      onChange={(e) => setWin1wReset(e.target.value)}
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Tier 4 Declarative Custom Probe Builder */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowProbe(!showProbe)}
              className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-900/60"
            >
              <span className="flex items-center gap-2 text-xs font-medium text-indigo-300">
                <Sparkles className="w-4 h-4" />
                高级：Tier 4 声明式自定义额度探针（适配市面上任意小众模型/中转站）
              </span>
              {showProbe ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {showProbe && (
              <div className="px-4 pb-4 pt-2 space-y-3 border-t border-slate-800/80">
                <div className="grid grid-cols-4 gap-2">
                  <select
                    value={probeMethod}
                    onChange={(e) => setProbeMethod(e.target.value)}
                    className="rounded-lg bg-slate-900 border border-slate-800 px-2 py-1.5 text-xs"
                  >
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                  </select>
                  <input
                    type="text"
                    value={probeUrl}
                    onChange={(e) => setProbeUrl(e.target.value)}
                    placeholder="https://your-llm.com/api/user/balance"
                    className="col-span-3 rounded-lg bg-slate-900 border border-slate-800 px-3 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Headers JSON（支持 {"{{api_key}}"} 占位符）
                  </label>
                  <textarea
                    rows={3}
                    value={probeHeaders}
                    onChange={(e) => setProbeHeaders(e.target.value)}
                    className="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      余额 JSONPath
                    </label>
                    <input
                      type="text"
                      value={probeRemPath}
                      onChange={(e) => setProbeRemPath(e.target.value)}
                      placeholder="$.data.balance"
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      总额度 JSONPath
                    </label>
                    <input
                      type="text"
                      value={probeTotalPath}
                      onChange={(e) => setProbeTotalPath(e.target.value)}
                      placeholder="$.data.total"
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      重置时间 JSONPath
                    </label>
                    <input
                      type="text"
                      value={probeResetPath}
                      onChange={(e) => setProbeResetPath(e.target.value)}
                      placeholder="$.data.reset_at"
                      className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-sm text-slate-300 hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm font-medium text-white"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {editing ? "保存修改" : "保存并立即读取额度"}
          </button>
        </div>
      </form>
    </div>
  );
};
