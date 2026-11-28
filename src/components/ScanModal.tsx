import React, { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  CheckSquare,
  FolderPlus,
  Loader2,
  Radar,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type { DiscoveredAccount, ScanOptions, ScanReport } from "../types";

interface ScanModalProps {
  onClose: () => void;
  onImported: () => Promise<void>;
}

export const ScanModal: React.FC<ScanModalProps> = ({ onClose, onImported }) => {
  const [options, setOptions] = useState<ScanOptions>({
    scanEnvVars: true,
    scanShellProfiles: true,
    scanCodingTools: true,
    scanIdeClients: true,
    scanLocalEngines: true,
    extraEnvPaths: [],
    extraProfileDirs: [],
  });
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const handleAddEnvPath = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择包含 .env 的项目目录",
    });
    if (typeof picked === "string" && !options.extraEnvPaths.includes(picked)) {
      setOptions((prev) => ({
        ...prev,
        extraEnvPaths: [...prev.extraEnvPaths, picked],
      }));
    }
  };

  const handleAddProfileCloneDir = async () => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择多账号分身目录（如 ~/.claude-work、~/.codex-2）",
    });
    if (typeof picked === "string" && !options.extraProfileDirs.includes(picked)) {
      setOptions((prev) => ({
        ...prev,
        extraProfileDirs: [...prev.extraProfileDirs, picked],
      }));
    }
  };

  const handleScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await api.scanSystemAccounts(options);
      setReport(res);
      const nextSel: Record<string, boolean> = {};
      for (const item of res.discovered) {
        if (!item.alreadyImported) {
          nextSel[item.fingerprint] = true;
        }
      }
      setSelected(nextSel);
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  const handleImport = async () => {
    if (!report) return;
    const chosen: DiscoveredAccount[] = report.discovered.filter(
      (d) => selected[d.fingerprint] && !d.alreadyImported
    );
    if (chosen.length === 0) {
      onClose();
      return;
    }
    setImporting(true);
    setError(null);
    try {
      await api.importDiscoveredAccounts(chosen);
      await onImported();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setImporting(false);
    }
  };

  const toggleSelect = (fp: string) => {
    setSelected((prev) => ({ ...prev, [fp]: !prev[fp] }));
  };

  const selectedCount = report
    ? report.discovered.filter((d) => selected[d.fingerprint] && !d.alreadyImported).length
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-400">
              <Radar className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">全系统大模型账号扫描向导</h2>
              <p className="text-xs text-slate-400">
                严格只读扫描本机环境与工具配置，绝不上传凭证；导入后自动托管至系统钥匙串
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* Opt-in Scan Scopes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                key: "scanEnvVars" as const,
                title: "系统环境变量 (OS Env)",
                desc: "自动识别 30+ 国内外大模型 API Key 与 Base URL",
              },
              {
                key: "scanShellProfiles" as const,
                title: "Shell / PowerShell / .env",
                desc: "~/.zshrc, ~/.bashrc, fish, PowerShell Profile 等",
              },
              {
                key: "scanCodingTools" as const,
                title: "AI 编程工具与本地日志",
                desc: "Claude Code, Codex CLI, Antigravity (agy), Gemini CLI, Copilot, Continue, OpenCode",
              },
              {
                key: "scanIdeClients" as const,
                title: "IDE 与桌面聊天客户端",
                desc: "Antigravity IDE, Cursor, Windsurf, Cherry Studio, ChatBox",
              },
              {
                key: "scanLocalEngines" as const,
                title: "本地模型推理服务",
                desc: "Ollama (11434) 与 LM Studio (1234)",
              },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-start gap-3 p-3 rounded-xl border border-slate-800 bg-slate-950/60 hover:border-slate-700 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={options[item.key]}
                  onChange={(e) =>
                    setOptions((prev) => ({ ...prev, [item.key]: e.target.checked }))
                  }
                  className="mt-1 accent-indigo-500"
                />
                <div>
                  <div className="text-sm font-medium text-slate-100">{item.title}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{item.desc}</div>
                </div>
              </label>
            ))}

            <div className="flex flex-col justify-between p-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/40">
              <div>
                <div className="text-sm font-medium text-slate-200">自定义 .env / 多账号分身目录</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  已添 .env 目录 {options.extraEnvPaths.length} 个 · 分身目录{" "}
                  {options.extraProfileDirs.length} 个
                </div>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleAddEnvPath}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-400 hover:text-indigo-300"
                >
                  <FolderPlus className="w-3.5 h-3.5" /> 添加 .env 目录
                </button>
                <button
                  type="button"
                  onClick={handleAddProfileCloneDir}
                  className="inline-flex items-center gap-1 text-xs font-medium text-cyan-400 hover:text-cyan-300"
                >
                  <FolderPlus className="w-3.5 h-3.5" /> 添加分身目录
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-emerald-400/90">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>所有 API Key 均在本地脱敏展示，支持 SHA-256 指纹去重</span>
            </div>
            <button
              onClick={handleScan}
              disabled={scanning}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm font-medium text-white transition"
            >
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radar className="w-4 h-4" />}
              {scanning ? "扫描中..." : "开始扫描本机"}
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}

          {report && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>
                  运行平台：<strong className="text-slate-200">{report.platform}</strong> · 已扫描{" "}
                  {report.scannedLocations.length} 处位置
                </span>
                <span>共发现 {report.discovered.length} 个去重账号</span>
              </div>

              {report.discovered.length === 0 ? (
                <div className="p-8 text-center rounded-xl border border-slate-800 bg-slate-950/40 text-sm text-slate-400">
                  当前扫描范围内未发现新的大模型账号配置。你可以尝试添加项目 `.env` 目录，或在主界面手动添加账号。
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {report.discovered.map((item) => {
                    const checked = !!selected[item.fingerprint];
                    return (
                      <div
                        key={item.fingerprint}
                        onClick={() => !item.alreadyImported && toggleSelect(item.fingerprint)}
                        className={`flex items-start gap-3 p-3.5 rounded-xl border transition ${
                          item.alreadyImported
                            ? "border-slate-800/60 bg-slate-950/30 opacity-60 cursor-not-allowed"
                            : checked
                            ? "border-indigo-500/60 bg-indigo-500/10 cursor-pointer"
                            : "border-slate-800 bg-slate-950/60 hover:border-slate-700 cursor-pointer"
                        }`}
                      >
                        <div className="mt-0.5 text-indigo-400">
                          {item.alreadyImported ? (
                            <CheckSquare className="w-4 h-4 text-slate-500" />
                          ) : checked ? (
                            <CheckSquare className="w-4 h-4" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-500" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-medium text-white">
                              {item.suggestedLabel}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-300">
                              {item.providerName}
                            </span>
                            {item.alreadyImported && (
                              <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-400">
                                已导入
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-400 mt-1 flex flex-wrap gap-x-3 gap-y-1">
                            {item.maskedSecret && (
                              <span className="font-mono text-slate-300">{item.maskedSecret}</span>
                            )}
                            {item.baseUrl && <span className="truncate">{item.baseUrl}</span>}
                            {item.localEstimate && (
                              <span className="text-amber-300">
                                近5h本地日志: {(item.localEstimate.inputTokens + item.localEstimate.outputTokens).toLocaleString()} tokens (~${item.localEstimate.estimatedCostUsd.toFixed(2)})
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1 truncate">
                            来源：{item.sources.join(" | ")}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex items-center justify-end gap-3">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-sm text-slate-300 hover:bg-slate-800"
          >
            取消
          </button>
          <button
            onClick={handleImport}
            disabled={!report || selectedCount === 0 || importing}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-sm font-medium text-white"
          >
            {importing && <Loader2 className="w-4 h-4 animate-spin" />}
            导入选中账号 ({selectedCount})
          </button>
        </div>
      </div>
    </div>
  );
};
