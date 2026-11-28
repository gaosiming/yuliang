import React, { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  BellRing,
  FolderUp,
  ImagePlus,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type {
  AppSettings,
  CustomPetLines,
  GeneratePetPackInput,
  Live2DModelInfo,
} from "../types";

interface Live2DManagerModalProps {
  settings: AppSettings;
  onSettingsChange: (next: AppSettings) => Promise<void>;
  onClose: () => void;
}

const PERSONALITY_PRESETS: Record<string, { label: string; lines: CustomPetLines }> = {
  cute: {
    label: "元气萌宠",
    lines: {
      happy: "全部大模型额度充裕，今天也元气满满！✨",
      sleepy: "呼呼…有账号余量偏低啦，注意节奏哦~",
      alert: "呜哇！有账号快耗尽或鉴权失效啦！",
      celebrate: "耶！新一轮额度满血复活，继续冲呀！🎉",
      offline: "离线守护中，本地缓存与倒计时正常运转~",
    },
  },
  butler: {
    label: "专业管家",
    lines: {
      happy: "所有纳管大模型运行平稳，余额充足。",
      sleepy: "提醒：部分账号已触及预警线，建议提前准备备用 Key。",
      alert: "紧急通知：检测到账号额度告急或凭证失效，请立即处理。",
      celebrate: "配额窗口已重置完成，当前已恢复满额可用状态。",
      offline: "已切换至离线模式，正在维持本地日志计量与重置倒计时。",
    },
  },
  geek: {
    label: "极客搭档",
    lines: {
      happy: "Tokens 管够，放心 Vibe Coding！🚀",
      sleepy: "Token 池水位偏低，小心触发 429 Rate Limit！",
      alert: "FATAL: 余额见底或 401 报错，快切分身账号！",
      celebrate: "Cooldown 结束！5h 滚动窗口已重置，开干！⚡",
      offline: "Offline-First 模式生效：零外网请求，本地追踪中。",
    },
  },
};

export const Live2DManagerModal: React.FC<Live2DManagerModalProps> = ({
  settings,
  onSettingsChange,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<"library" | "generator">("library");
  const [models, setModels] = useState<Live2DModelInfo[]>([]);
  const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Custom Asset Pet Generator State
  const [genName, setGenName] = useState("我的专属桌宠");
  const [genPackType, setGenPackType] = useState<"state_sprites" | "sprite_sheet">(
    "state_sprites"
  );
  const [genAnimation, setGenAnimation] = useState<"float" | "bounce" | "sway" | "none">(
    "float"
  );
  const [genScale, setGenScale] = useState(1.0);
  const [sheetFrames, setSheetFrames] = useState(4);
  const [sheetFps, setSheetFps] = useState(6);
  const [idlePath, setIdlePath] = useState("");
  const [happyPath, setHappyPath] = useState("");
  const [sleepyPath, setSleepyPath] = useState("");
  const [alertPath, setAlertPath] = useState("");
  const [celebratePath, setCelebratePath] = useState("");
  const [offlinePath, setOfflinePath] = useState("");
  const [genLines, setGenLines] = useState<CustomPetLines>(PERSONALITY_PRESETS.cute.lines);
  const [generating, setGenerating] = useState(false);

  const loadModels = async () => {
    if (!isTauriRuntime()) return;
    const list = await api.listLive2dModels();
    setModels(list);
  };

  useEffect(() => {
    loadModels();
  }, []);

  const handleImportZip = async () => {
    if (!isTauriRuntime()) return;
    setError(null);
    const picked = await open({
      multiple: false,
      title: "选择 Live2D 模型包 / 桌宠素材压缩包 (.zip) 或 .model3.json",
      filters: [{ name: "Pet / Live2D Pack", extensions: ["zip", "json"] }],
    });
    if (typeof picked === "string") {
      try {
        const imported = await api.importLive2dModel(picked);
        setStatusMsg(`已成功导入桌宠：${imported.name} (${imported.cubismVersion})`);
        setLocalSettings((s) => ({ ...s, activeLive2dModelId: imported.id }));
        await loadModels();
      } catch (e) {
        setError(String(e));
      }
    }
  };

  const handleImportFolder = async () => {
    if (!isTauriRuntime()) return;
    setError(null);
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择 Live2D 模型目录或包含 idle.png 等规范素材的文件夹",
    });
    if (typeof picked === "string") {
      try {
        const imported = await api.importLive2dModel(picked);
        setStatusMsg(`已成功生成并导入桌宠：${imported.name} (${imported.cubismVersion})`);
        setLocalSettings((s) => ({ ...s, activeLive2dModelId: imported.id }));
        await loadModels();
      } catch (e) {
        setError(String(e));
      }
    }
  };

  const pickImageSlot = async (setter: (path: string) => void, label: string) => {
    if (!isTauriRuntime()) return;
    const picked = await open({
      multiple: false,
      title: `选择「${label}」图片素材 (推荐透明背景 PNG / WebP / GIF / SVG)`,
      filters: [{ name: "Image", extensions: ["png", "webp", "gif", "svg", "jpg", "jpeg"] }],
    });
    if (typeof picked === "string") setter(picked);
  };

  const handleGeneratePetPack = async () => {
    if (!idlePath.trim()) {
      setError("请至少提供「默认形象 (idle)」素材图片后再生成桌宠。");
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const input: GeneratePetPackInput = {
        name: genName.trim() || "我的专属桌宠",
        packType: genPackType,
        animation: genAnimation,
        scale: genScale,
        spriteSheet:
          genPackType === "sprite_sheet" ? { frames: sheetFrames, fps: sheetFps } : null,
        idlePath: idlePath.trim(),
        happyPath: happyPath.trim() || null,
        sleepyPath: sleepyPath.trim() || null,
        alertPath: alertPath.trim() || null,
        celebratePath: celebratePath.trim() || null,
        offlinePath: offlinePath.trim() || null,
        lines: genLines,
      };
      const created = await api.generateCustomPetPack(input);
      setLocalSettings((s) => ({ ...s, activeLive2dModelId: created.id }));
      setStatusMsg(`🎉 自定义桌宠「${created.name}」已生成并立即启用！`);
      await loadModels();
      setActiveTab("library");
    } catch (e) {
      setError(String(e));
    } finally {
      setGenerating(false);
    }
  };

  const handleSelectModel = async (id: string | null) => {
    setLocalSettings((s) => ({ ...s, activeLive2dModelId: id }));
    if (isTauriRuntime()) {
      await api.selectLive2dModel(id);
    }
  };

  const handleDeleteModel = async (id: string) => {
    if (!isTauriRuntime()) return;
    await api.deleteLive2dModel(id);
    if (localSettings.activeLive2dModelId === id) {
      setLocalSettings((s) => ({ ...s, activeLive2dModelId: null }));
    }
    await loadModels();
  };

  const handleSaveSettings = async () => {
    await onSettingsChange(localSettings);
    onClose();
  };

  const handleTestAlert = async () => {
    if (isTauriRuntime()) {
      await api.testPetAlert();
      setStatusMsg("已向桌宠与系统通知栏发送测试提醒！");
    }
  };

  const assetSlots: Array<{
    key: string;
    label: string;
    required?: boolean;
    hint: string;
    value: string;
    setter: (p: string) => void;
  }> = [
    {
      key: "idle",
      label: "默认 / 充裕形象 (idle)",
      required: true,
      hint: "必选 · 建议 512×512 透明背景 PNG/WebP/GIF/SVG",
      value: idlePath,
      setter: setIdlePath,
    },
    {
      key: "happy",
      label: "元气开心形象 (happy)",
      hint: "可选 · 额度健康时展示，留空复用默认图",
      value: happyPath,
      setter: setHappyPath,
    },
    {
      key: "sleepy",
      label: "余量偏低 / 困倦 (sleepy)",
      hint: "可选 · 触发预警线时切换",
      value: sleepyPath,
      setter: setSleepyPath,
    },
    {
      key: "alert",
      label: "告急 / 失效警报 (alert)",
      hint: "可选 · 额度告急或 401 失效时切换",
      value: alertPath,
      setter: setAlertPath,
    },
    {
      key: "celebrate",
      label: "重置庆祝形象 (celebrate)",
      hint: "可选 · 周期重置完成时切换并弹跳庆祝",
      value: celebratePath,
      setter: setCelebratePath,
    },
    {
      key: "offline",
      label: "离线休眠形象 (offline)",
      hint: "可选 · 纯离线模式时切换",
      value: offlinePath,
      setter: setOfflinePath,
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cyan-400" />
              <h2 className="text-base font-semibold text-white">桌宠工坊与系统常驻设置</h2>
            </div>
            <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab("library")}
                className={`px-3 py-1 rounded-lg font-medium transition ${
                  activeTab === "library"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                模型库与常驻设置
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("generator")}
                className={`inline-flex items-center gap-1 px-3 py-1 rounded-lg font-medium transition ${
                  activeTab === "generator"
                    ? "bg-cyan-600 text-white"
                    : "text-cyan-300/80 hover:text-white"
                }`}
              >
                <Wand2 className="w-3.5 h-3.5" /> 按素材生成自定义桌宠
              </button>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6 flex-1 text-sm">
          {activeTab === "library" ? (
            <>
              {/* Live2D & Custom Pet Model Library */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h3 className="font-medium text-white">桌宠模型库（Live2D / 自定义素材包）</h3>
                    <p className="text-xs text-slate-400">
                      支持 Live2D Cubism 2/3/4、规范情绪图目录/ZIP，或在右侧「按素材生成自定义桌宠」DIY 组装
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleImportZip}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white"
                    >
                      <Upload className="w-3.5 h-3.5" /> 导入 ZIP
                    </button>
                    <button
                      onClick={handleImportFolder}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
                    >
                      <FolderUp className="w-3.5 h-3.5" /> 导入目录
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <div
                    onClick={() => handleSelectModel(null)}
                    className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition ${
                      localSettings.activeLive2dModelId === null
                        ? "border-cyan-500/70 bg-cyan-500/10"
                        : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                    }`}
                  >
                    <div>
                      <div className="font-medium text-slate-100">
                        内置默认形象 — Dockie (零依赖开箱即用)
                      </div>
                      <div className="text-xs text-slate-400">
                        支持余额健康度 6 种情绪表情联动、悬停摘要与重置庆祝动画
                      </div>
                    </div>
                    {localSettings.activeLive2dModelId === null && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-cyan-500/20 text-cyan-300">
                        使用中
                      </span>
                    )}
                  </div>

                  {models.map((m) => (
                    <div
                      key={m.id}
                      onClick={() => handleSelectModel(m.id)}
                      className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition ${
                        localSettings.activeLive2dModelId === m.id
                          ? "border-cyan-500/70 bg-cyan-500/10"
                          : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-100 flex items-center gap-2">
                          <span>{m.name}</span>
                          <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-800 text-cyan-300">
                            {m.cubismVersion === "custom_pack" ? "自定义素材桌宠" : m.cubismVersion}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">
                          {m.modelJsonPath}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {localSettings.activeLive2dModelId === m.id && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] bg-cyan-500/20 text-cyan-300">
                            使用中
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteModel(m.id);
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-slate-800"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* System & Reminder Preferences */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800">
                {[
                  {
                    key: "petVisible" as const,
                    label: "显示桌面宠物窗口",
                    desc: "透明无边框置顶显示，透明区域自动点击穿透",
                  },
                  {
                    key: "petAlwaysOnTop" as const,
                    label: "桌宠始终置顶",
                    desc: "保持悬浮在所有 PC 窗口之上",
                  },
                  {
                    key: "enablePetBubbles" as const,
                    label: "桌宠气泡提醒",
                    desc: "低余额 / 重置前 / 重置完成时弹出气泡",
                  },
                  {
                    key: "enableOsNotifications" as const,
                    label: "系统原生通知",
                    desc: "同步推送至 Windows / macOS / Linux 通知中心",
                  },
                  {
                    key: "offlineMode" as const,
                    label: "纯离线模式",
                    desc: "禁用外部网络请求，仅展示本地缓存与日志估算",
                  },
                  {
                    key: "launchAtLogin" as const,
                    label: "开机自动启动（常驻托盘）",
                    desc: "跨平台登录自启并静默驻留系统工具栏",
                  },
                ].map((item) => (
                  <label
                    key={item.key}
                    className="flex items-start gap-3 p-3 rounded-xl border border-slate-800 bg-slate-950/60 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={localSettings[item.key]}
                      onChange={(e) =>
                        setLocalSettings((s) => ({ ...s, [item.key]: e.target.checked }))
                      }
                      className="mt-1 accent-indigo-500"
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-100">{item.label}</div>
                      <div className="text-xs text-slate-400">{item.desc}</div>
                    </div>
                  </label>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">自动同步间隔（分钟）</label>
                  <input
                    type="number"
                    min={1}
                    max={240}
                    value={localSettings.refreshIntervalMinutes}
                    onChange={(e) =>
                      setLocalSettings((s) => ({
                        ...s,
                        refreshIntervalMinutes: Math.max(1, Number(e.target.value) || 15),
                      }))
                    }
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">USD → CNY 折算汇率</label>
                  <input
                    type="number"
                    step="0.01"
                    value={localSettings.usdToCnyRate}
                    onChange={(e) =>
                      setLocalSettings((s) => ({
                        ...s,
                        usdToCnyRate: Number(e.target.value) || 7.25,
                      }))
                    }
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">本地嵌入桥接端口</label>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={localSettings.embedBridgePort}
                    onChange={(e) =>
                      setLocalSettings((s) => ({
                        ...s,
                        embedBridgePort: Math.min(
                          65535,
                          Math.max(1024, Number(e.target.value) || 47821)
                        ),
                      }))
                    }
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100 font-mono"
                  />
                </div>
              </div>

              {/* External Open-Source Project Embedding Bridge */}
              <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-3.5 space-y-2">
                <label className="flex items-center justify-between cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-indigo-300">
                      开源项目嵌入桥接服务（支持 gemron/Termexo、Angular、React、Vue、Electron）
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      仅监听 127.0.0.1 本机回环地址，通过 HTTP/SSE 推送脱敏额度与桌宠提醒
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={localSettings.embedBridgeEnabled}
                    onChange={(e) =>
                      setLocalSettings((s) => ({ ...s, embedBridgeEnabled: e.target.checked }))
                    }
                    className="accent-indigo-500"
                  />
                </label>
                <div className="text-[11px] font-mono bg-slate-950/90 border border-slate-800 rounded-lg px-3 py-2 text-cyan-300 overflow-x-auto">
                  {`<llm-dock-pet bridge-url="http://127.0.0.1:${localSettings.embedBridgePort}" position="bottom-right"></llm-dock-pet>`}
                </div>
              </div>
            </>
          ) : (
            /* Custom Asset Pet Generator Tab */
            <div className="space-y-5">
              <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/5 p-3.5 text-xs text-slate-300 space-y-1">
                <div className="font-semibold text-cyan-300">
                  素材规范说明（支持 PNG / WebP / 动态 GIF / SVG）
                </div>
                <p className="text-slate-400">
                  只需提供 1 张<strong>默认形象 (idle)</strong>即可生成可用桌宠；若补充困倦、告急、重置庆祝、离线等情绪图，桌宠会随大模型余额自动切换表情！也可选择「横向序列帧精灵图」制作像素动画桌宠。
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-400 mb-1">自定义桌宠名称</label>
                  <input
                    type="text"
                    value={genName}
                    onChange={(e) => setGenName(e.target.value)}
                    placeholder="如：橘猫管家 / 像素赛博狐"
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">素材类型</label>
                  <select
                    value={genPackType}
                    onChange={(e) =>
                      setGenPackType(e.target.value as "state_sprites" | "sprite_sheet")
                    }
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-slate-100"
                  >
                    <option value="state_sprites">多情绪静态/GIF图集</option>
                    <option value="sprite_sheet">横向序列帧精灵图</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">待机动效</label>
                  <select
                    value={genAnimation}
                    onChange={(e) =>
                      setGenAnimation(e.target.value as "float" | "bounce" | "sway" | "none")
                    }
                    className="w-full rounded-xl bg-slate-950 border border-slate-800 px-2.5 py-2 text-slate-100"
                  >
                    <option value="float">呼吸浮动 (Float)</option>
                    <option value="bounce">元气弹跳 (Bounce)</option>
                    <option value="sway">轻柔摇摆 (Sway)</option>
                    <option value="none">静态/仅GIF自身动效</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    显示缩放 ({genScale.toFixed(2)}x)
                  </label>
                  <input
                    type="range"
                    min={0.7}
                    max={1.5}
                    step={0.05}
                    value={genScale}
                    onChange={(e) => setGenScale(Number(e.target.value))}
                    className="w-full accent-cyan-500 mt-1.5"
                  />
                </div>
                {genPackType === "sprite_sheet" && (
                  <>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">精灵图总帧数</label>
                      <input
                        type="number"
                        min={2}
                        max={32}
                        value={sheetFrames}
                        onChange={(e) => setSheetFrames(Math.max(2, Number(e.target.value) || 4))}
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-1.5 text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">播放帧率 (FPS)</label>
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={sheetFps}
                        onChange={(e) => setSheetFps(Math.max(1, Number(e.target.value) || 6))}
                        className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-1.5 text-slate-100"
                      />
                    </div>
                  </>
                )}
              </div>

              {/* Asset Slots Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {assetSlots.map((slot) => (
                  <div
                    key={slot.key}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 flex items-center gap-3"
                  >
                    <div className="w-14 h-14 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
                      {slot.value && isTauriRuntime() ? (
                        <img
                          src={convertFileSrc(slot.value)}
                          alt={slot.label}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <ImagePlus className="w-5 h-5 text-slate-600" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-xs font-medium text-slate-100 flex items-center gap-1">
                        <span>{slot.label}</span>
                        {slot.required && <span className="text-rose-400">*</span>}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {slot.value ? slot.value : slot.hint}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => pickImageSlot(slot.setter, slot.label)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 text-[11px] text-slate-200 hover:text-white transition"
                        >
                          选择图片
                        </button>
                        {slot.value && (
                          <button
                            type="button"
                            onClick={() => slot.setter("")}
                            className="text-[10px] text-slate-500 hover:text-rose-400"
                          >
                            清除
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Personality Speech Lines */}
              <div className="space-y-2.5 pt-2 border-t border-slate-800">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="text-xs font-medium text-slate-200">专属气泡性格台词</div>
                  <div className="flex items-center gap-1.5">
                    {Object.entries(PERSONALITY_PRESETS).map(([k, p]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setGenLines(p.lines)}
                        className="px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-cyan-300"
                      >
                        套用「{p.label}」
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(
                    [
                      ["happy", "充裕台词"],
                      ["sleepy", "余量偏低台词"],
                      ["alert", "告急/失效台词"],
                      ["celebrate", "重置完成庆祝台词"],
                    ] as const
                  ).map(([field, lbl]) => (
                    <div key={field}>
                      <label className="block text-[11px] text-slate-400 mb-0.5">{lbl}</label>
                      <input
                        type="text"
                        value={genLines[field]}
                        onChange={(e) =>
                          setGenLines((prev) => ({ ...prev, [field]: e.target.value }))
                        }
                        className="w-full rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {statusMsg && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300">
              {statusMsg}
            </div>
          )}
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between">
          <button
            type="button"
            onClick={handleTestAlert}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-amber-300"
          >
            <BellRing className="w-4 h-4" /> 发送桌宠与通知测试
          </button>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-sm text-slate-300 hover:bg-slate-800"
            >
              关闭
            </button>
            {activeTab === "generator" ? (
              <button
                type="button"
                onClick={handleGeneratePetPack}
                disabled={generating || !idlePath.trim()}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-sm font-medium text-white"
              >
                {generating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Wand2 className="w-4 h-4" />
                )}
                一键生成并启用桌宠
              </button>
            ) : (
              <button
                onClick={handleSaveSettings}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-medium text-white"
              >
                保存设置
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
