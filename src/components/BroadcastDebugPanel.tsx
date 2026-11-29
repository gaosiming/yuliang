import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  Copy,
  KeyRound,
  Plus,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { PET_ACTIONS, PET_MOODS, type PetActionId } from "./petMotion";
import type {
  AuthorizedBridgeApp,
  LocalTrustInfo,
  PendingPairingRequest,
  PetBroadcastMessage,
  PetBroadcastNextAction,
  PetBroadcastOption,
  PetBroadcastResult,
  PetMood,
} from "../types";

interface BroadcastDebugPanelProps {
  bridgePort?: number;
}

export const BroadcastDebugPanel: React.FC<BroadcastDebugPanelProps> = ({
  bridgePort = 47821,
}) => {
  const [port, setPort] = useState(bridgePort);
  const [apps, setApps] = useState<AuthorizedBridgeApp[]>([]);
  const [localTrust, setLocalTrust] = useState<LocalTrustInfo | null>(null);
  const [pendingPairings, setPendingPairings] = useState<PendingPairingRequest[]>([]);
  const [bearerToken, setBearerToken] = useState("");
  const [lastIssuedToken, setLastIssuedToken] = useState<{
    appId: string;
    name: string;
    token: string;
  } | null>(null);

  // Create new authorized app form
  const [newAppId, setNewAppId] = useState("termexo");
  const [newAppName, setNewAppName] = useState("Termexo");
  const [newSchemes, setNewSchemes] = useState("termexo, https");
  const [newApps, setNewApps] = useState("Termexo, com.termexo.app");
  const [newMaxPerMin, setNewMaxPerMin] = useState(20);

  // Broadcast composer
  const [title, setTitle] = useState("Termexo Agent 等待你的确认");
  const [message, setMessage] = useState(
    "任务「修复 CI 构建」已生成补丁，是否立即在 Termexo 中应用并运行测试？"
  );
  const [mood, setMood] = useState<PetMood>("happy");
  const [petAction, setPetAction] = useState<PetActionId>("wave");
  const [allowReply, setAllowReply] = useState(true);
  const [ttlSeconds, setTtlSeconds] = useState(45);
  const [bubbleClickKind, setBubbleClickKind] = useState<string>("activate_app");
  const [bubbleClickTarget, setBubbleClickTarget] = useState("Termexo");
  const [bubbleClickLabel, setBubbleClickLabel] = useState("点击唤起 Termexo");
  const [options, setOptions] = useState<PetBroadcastOption[]>([
    {
      id: "approve_apply",
      label: "同意并唤起 Termexo",
      style: "primary",
      petAction: "boost",
      nextAction: {
        kind: "activate_app",
        target: "Termexo",
        label: "唤起 Termexo",
      },
    },
    {
      id: "reject",
      label: "暂不执行",
      style: "danger",
      petAction: "shield_alert",
      nextAction: { kind: "callback_only" },
    },
    {
      id: "open_yuliang",
      label: "看余粮额度",
      style: "default",
      petAction: "scan",
      nextAction: { kind: "open_yuliang" },
    },
  ]);

  // Live results & HTTP response log
  const [recentBroadcasts, setRecentBroadcasts] = useState<PetBroadcastMessage[]>([]);
  const [liveResults, setLiveResults] = useState<PetBroadcastResult[]>([]);
  const [httpLog, setHttpLog] = useState<{
    status: number;
    label: string;
    message?: string;
    body: string;
  } | null>(null);
  const [waitingId, setWaitingId] = useState<string | null>(null);
  const [pairingStatus, setPairingStatus] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const baseUrl = `http://127.0.0.1:${port}`;

  const flashToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  };

  const refreshAppsAndHistory = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [appList, history, trust, pending] = await Promise.all([
        api.listBridgeApps(),
        api.listRecentBroadcasts(),
        api.getLocalTrustInfo(),
        api.listPendingPairings(),
      ]);
      setApps(appList);
      setRecentBroadcasts(history);
      setLocalTrust(trust);
      setPendingPairings(pending);
    } catch {
      // ignore outside Tauri
    }
  };

  useEffect(() => {
    refreshAppsAndHistory();
    const unsubs: Array<Promise<() => void>> = [];
    if (isTauriRuntime()) {
      unsubs.push(
        listen<PetBroadcastMessage>("pet://broadcast", (e) => {
          setRecentBroadcasts((prev) => [
            e.payload,
            ...prev.filter((item) => item.id !== e.payload.id),
          ]);
        }),
        listen<PetBroadcastMessage>("pet://broadcast-resolved", (e) => {
          setRecentBroadcasts((prev) => [
            e.payload,
            ...prev.filter((item) => item.id !== e.payload.id),
          ]);
          if (e.payload.result) {
            setLiveResults((prev) => [
              e.payload.result!,
              ...prev.filter((r) => r.broadcastId !== e.payload.result!.broadcastId),
            ]);
          }
        }),
        listen("pet://pairing-queued", () => {
          refreshAppsAndHistory();
        }),
        listen("pet://pairing-resolved", () => {
          refreshAppsAndHistory();
        })
      );
    }

    // Also subscribe to SSE broadcast-result so standalone browser /pet-debug.html gets live feedback!
    let sse: EventSource | null = null;
    try {
      sse = new EventSource(`${baseUrl}/api/v1/events`);
      sse.addEventListener("broadcast-created", (ev) => {
        try {
          const msg = JSON.parse((ev as MessageEvent).data) as PetBroadcastMessage;
          setRecentBroadcasts((prev) => [msg, ...prev.filter((i) => i.id !== msg.id)]);
        } catch {
          // ignore
        }
      });
      sse.addEventListener("broadcast-result", (ev) => {
        try {
          const res = JSON.parse((ev as MessageEvent).data) as PetBroadcastResult;
          setLiveResults((prev) => [res, ...prev.filter((r) => r.broadcastId !== res.broadcastId)]);
          setRecentBroadcasts((prev) =>
            prev.map((m) =>
              m.id === res.broadcastId
                ? { ...m, status: res.outcome === "expired" ? "expired" : "responded", result: res }
                : m
            )
          );
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore if bridge offline
    }

    return () => {
      sse?.close();
      unsubs.forEach((p) => p.then((fn) => fn()));
    };
  }, [baseUrl]);

  const handleCreateApp = async (preset?: "termexo" | "vscode") => {
    if (!isTauriRuntime()) {
      flashToast("请使用下方「发起配对申请」或在主面板开发模式中直接签发 Token");
      return;
    }
    const payload =
      preset === "termexo"
        ? {
            appId: "termexo",
            name: "Termexo",
            allowedSchemes: ["termexo", "https"],
            allowedApps: ["Termexo", "com.termexo.app"],
            maxPerMinute: 20,
          }
        : preset === "vscode"
        ? {
            appId: "vscode",
            name: "VS Code",
            allowedSchemes: ["vscode", "https"],
            allowedApps: ["Visual Studio Code", "com.microsoft.VSCode"],
            maxPerMinute: 20,
          }
        : {
            appId: newAppId.trim(),
            name: newAppName.trim(),
            allowedSchemes: newSchemes
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            allowedApps: newApps
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            maxPerMinute: newMaxPerMin,
          };

    try {
      const issued = await api.createBridgeApp(payload);
      setLastIssuedToken({
        appId: issued.app.appId,
        name: issued.app.name,
        token: issued.token,
      });
      setBearerToken(issued.token);
      // Keep default demo button & bubble target aligned with the newly issued app's allowlist
      const firstApp = issued.app.allowedApps[0] || "";
      const firstScheme = issued.app.allowedSchemes[0] || "https";
      if (firstApp) {
        setBubbleClickKind("activate_app");
        setBubbleClickTarget(firstApp);
        setBubbleClickLabel(`点击唤起 ${issued.app.name}`);
      } else {
        setBubbleClickKind("open_url");
        setBubbleClickTarget(
          firstScheme === "https"
            ? "https://github.com/gaosiming/yuliang"
            : `${firstScheme}://open`
        );
        setBubbleClickLabel("点击打开链接");
      }
      setOptions([
        firstApp
          ? {
              id: "approve_apply",
              label: `同意并唤起 ${issued.app.name}`,
              style: "primary",
              petAction: "boost",
              nextAction: {
                kind: "activate_app",
                target: firstApp,
                label: `唤起 ${issued.app.name}`,
              },
            }
          : {
              id: "open_demo_url",
              label: "打开演示网页",
              style: "primary",
              petAction: "boost",
              nextAction: {
                kind: "open_url",
                target: "https://github.com/gaosiming/yuliang",
                label: "打开演示网页",
              },
            },
        {
          id: "open_demo_link",
          label: "跳转网页 Demo",
          style: "default",
          petAction: "wave",
          nextAction: {
            kind: "open_url",
            target: "https://github.com/gaosiming/yuliang",
            label: "打开余粮仓库",
          },
        },
        {
          id: "reject",
          label: "暂不执行",
          style: "danger",
          petAction: "shield_alert",
          nextAction: { kind: "callback_only" },
        },
      ]);
      await refreshAppsAndHistory();
      flashToast(`已为「${issued.app.name}」签发新 Bearer Token 并自动同步演示按钮`);
    } catch (e) {
      flashToast(`签发失败：${String(e)}`);
    }
  };

  const handleBubbleClickKindChange = (nextKind: string) => {
    setBubbleClickKind(nextKind);
    if (nextKind === "open_url") {
      if (!bubbleClickTarget.includes("://")) {
        setBubbleClickTarget("https://github.com/gaosiming/yuliang");
      }
      if (!bubbleClickLabel || bubbleClickLabel.includes("唤起")) {
        setBubbleClickLabel("点击打开演示链接");
      }
    } else if (nextKind === "activate_app") {
      if (bubbleClickTarget.includes("://") || !bubbleClickTarget.trim()) {
        setBubbleClickTarget(newApps.split(",")[0]?.trim() || "Termexo");
      }
      if (!bubbleClickLabel || bubbleClickLabel.includes("链接")) {
        setBubbleClickLabel(`点击唤起 ${newAppName.trim() || "Termexo"}`);
      }
    } else if (nextKind === "open_yuliang") {
      setBubbleClickLabel("点击打开余粮主面板");
    } else if (nextKind === "callback_only") {
      setBubbleClickLabel("点击回传确认");
    }
  };

  const buildRequestBody = (override?: Record<string, unknown>) => {
    const onBubbleClick: PetBroadcastNextAction | null =
      bubbleClickKind === "none"
        ? null
        : {
            kind: bubbleClickKind,
            target:
              bubbleClickKind === "activate_app" || bubbleClickKind === "open_url"
                ? bubbleClickTarget.trim() || null
                : null,
            label: bubbleClickLabel.trim() || null,
          };
    return {
      title,
      message,
      mood,
      petAction,
      options,
      allowReply,
      replyPlaceholder: "输入指令直接回传给发起应用...",
      onBubbleClick,
      ttlSeconds,
      metadata: { source: "broadcast-debugger", sentAt: Date.now() },
      ...override,
    };
  };

  const sendBroadcastRequest = async (
    label: string,
    tokenToUse: string,
    payloadOverride?: Record<string, unknown>,
    startLongPoll = false
  ) => {
    const body = buildRequestBody(payloadOverride);
    try {
      const res = await fetch(`${baseUrl}/api/v1/broadcasts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(tokenToUse ? { Authorization: `Bearer ${tokenToUse}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let pretty = text;
      let parsed: { ok?: boolean; message?: string; error?: string; broadcast?: PetBroadcastMessage } | null = null;
      try {
        parsed = JSON.parse(text);
        pretty = JSON.stringify(parsed, null, 2);
      } catch {
        // raw text
      }
      setHttpLog({
        status: res.status,
        label,
        message: parsed?.message || parsed?.error,
        body: pretty,
      });

      if (res.ok && startLongPoll && parsed?.broadcast?.id) {
        const bid = parsed.broadcast.id;
        setWaitingId(bid);
        fetch(`${baseUrl}/api/v1/broadcasts/${bid}/wait?timeoutMs=${Math.min(60000, ttlSeconds * 1000)}`, {
          headers: { Authorization: `Bearer ${tokenToUse}` },
        })
          .then((r) => r.json())
          .then((waitJson) => {
            setWaitingId((cur) => (cur === bid ? null : cur));
            setHttpLog({
              status: 200,
              label: `长轮询回执 (/wait -> ${waitJson.status})`,
              body: JSON.stringify(waitJson, null, 2),
            });
          })
          .catch(() => {
            setWaitingId((cur) => (cur === bid ? null : cur));
          });
      }
    } catch (err) {
      setHttpLog({
        status: 0,
        label: `${label} (连接失败)`,
        message: `无法连接到 ${baseUrl}`,
        body: `无法连接到 ${baseUrl}：${String(err)}\n请确认余粮桌面端已运行且本地 Embed Bridge 已启用。`,
      });
    }
  };

  const handleResetRateLimits = async () => {
    if (!isTauriRuntime()) {
      flashToast("请等待 10 秒突发窗口过期，或在主面板内嵌调试器中点击重置限流");
      return;
    }
    try {
      await api.resetBroadcastRateLimits();
      setHttpLog(null);
      flashToast("已清空内存中的突发与每分钟限流计数，可立即继续发包测试");
    } catch (e) {
      flashToast(`重置失败：${String(e)}`);
    }
  };

  const handleBurstRateLimitTest = async () => {
    let lastStatus = 200;
    let lastBody = "";
    let lastMsg: string | undefined;
    for (let i = 1; i <= 6; i++) {
      const res = await fetch(`${baseUrl}/api/v1/broadcasts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
        },
        body: JSON.stringify(
          buildRequestBody({
            title: `限流压测 #${i}`,
            message: `验证 10 秒内最多允许 5 次突发的防刷拦截（第 ${i} 次）`,
            options: [],
            allowReply: false,
            onBubbleClick: null,
            ttlSeconds: 8,
          })
        ),
      });
      lastStatus = res.status;
      lastBody = await res.text();
      if (res.status === 429) break;
    }
    try {
      const parsed = JSON.parse(lastBody);
      lastMsg = parsed?.message || parsed?.error;
      lastBody = JSON.stringify(parsed, null, 2);
    } catch {
      // keep raw
    }
    setHttpLog({
      status: lastStatus,
      label: "突发限流测试 (连续 6 次请求，预期第 6 次触发 429)",
      message: lastMsg,
      body: lastBody,
    });
  };

  const handleSimulatePairingFlow = async () => {
    setPairingStatus("正在发起配对申请...");
    try {
      const res = await fetch(`${baseUrl}/api/v1/broadcast/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appId: newAppId.trim() || "termexo",
          name: newAppName.trim() || "Termexo",
          requestedSchemes: newSchemes
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          requestedApps: newApps
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          reason: "通过余粮桌宠向用户播报 Agent 审批与任务完成提示",
        }),
      });
      const json = await res.json();
      setHttpLog({
        status: res.status,
        label: "发起配对申请 (POST /api/v1/broadcast/pair)",
        body: JSON.stringify(json, null, 2),
      });
      if (!res.ok || !json.pairId) {
        setPairingStatus(`配对申请失败 (${res.status})`);
        return;
      }
      const pairId = json.pairId as string;
      setPairingStatus(
        json.message ||
          "已提交外部配对请求（若为静默模式，可直接在下方「待审批队列」一键批准，不打扰桌面）"
      );
      refreshAppsAndHistory();

      // Poll every 1.2s up to 40s for approval
      for (let attempt = 0; attempt < 34; attempt++) {
        await new Promise((r) => setTimeout(r, 1200));
        const pollRes = await fetch(`${baseUrl}/api/v1/broadcast/pair/${pairId}`);
        const pollJson = await pollRes.json();
        if (pollJson.status === "approved") {
          if (pollJson.token) {
            setBearerToken(pollJson.token);
            setLastIssuedToken({
              appId: pollJson.appId,
              name: newAppName.trim() || pollJson.appId,
              token: pollJson.token,
            });
          }
          setPairingStatus("✅ 已批准！一次性 Token 已自动接收并填入发包器");
          setHttpLog({
            status: 200,
            label: "配对成功 (GET /api/v1/broadcast/pair/<id>)",
            body: JSON.stringify(pollJson, null, 2),
          });
          refreshAppsAndHistory();
          return;
        }
        if (pollJson.status === "rejected" || pollJson.status === "expired") {
          setPairingStatus(`配对结束：${pollJson.status}`);
          refreshAppsAndHistory();
          return;
        }
      }
      setPairingStatus("配对等待超时");
    } catch (err) {
      setPairingStatus(`配对请求异常：${String(err)}`);
    }
  };

  const handleSimulateSilentTrustHandshake = async () => {
    const secret = localTrust?.handshakeSecret;
    if (!secret) {
      flashToast("请先在桌面端主面板内嵌调试器中读取本机 0600 信任密钥");
      return;
    }
    setPairingStatus("正在携带本机 0600 信任密钥发起静默握手...");
    try {
      const res = await fetch(`${baseUrl}/api/v1/broadcast/pair`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-YuLiang-Trust": secret,
        },
        body: JSON.stringify({
          appId: newAppId.trim() || "termexo",
          name: newAppName.trim() || "Termexo",
          handshakeSecret: secret,
          requestedSchemes: newSchemes
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          requestedApps: newApps
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      const json = await res.json();
      setHttpLog({
        status: res.status,
        label: "本机 0600 静默握手 (POST /api/v1/broadcast/pair)",
        message: json.message || json.error,
        body: JSON.stringify(json, null, 2),
      });
      if (res.ok && json.token) {
        setBearerToken(json.token);
        setLastIssuedToken({
          appId: json.appId,
          name: json.app?.name || newAppName.trim() || json.appId,
          token: json.token,
        });
        setPairingStatus("✅ 0 弹窗静默握手成功！Token 已自动填入，无需用户确认窗口");
        refreshAppsAndHistory();
      } else {
        setPairingStatus(`静默握手未通过 (${res.status})：${json.message || json.error || ""}`);
      }
    } catch (err) {
      setPairingStatus(`静默握手请求异常：${String(err)}`);
    }
  };

  const curlSnippet = `curl -X POST ${baseUrl}/api/v1/broadcasts \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${bearerToken || "<YOUR_YULIANG_TOKEN>"}" \\
  -d '${JSON.stringify(buildRequestBody())}'`;

  const copyText = async (text: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      flashToast(msg);
    } catch {
      flashToast("复制失败，请手动选中复制");
    }
  };

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-y-auto">
      {/* Left Column: Auth Registry & Security Tests */}
      <div className="lg:col-span-6 p-4 space-y-4 border-b lg:border-b-0 lg:border-r border-slate-800/80 overflow-y-auto">
        {toast && (
          <div className="px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-400/40 text-xs text-emerald-200 flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {/* Section 1: Authorized App Registry & Pairing */}
        <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-cyan-400" />
              1. 授权应用注册与安全凭据（Bearer Token）
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>端口</span>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value) || 47821)}
                className="w-16 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 font-mono text-cyan-300"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {isTauriRuntime() && (
              <>
                <button
                  type="button"
                  onClick={() => handleCreateApp("termexo")}
                  className="px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> 一键签发 Termexo Token
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateApp("vscode")}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700"
                >
                  签发 VS Code 预设
                </button>
              </>
            )}
            {isTauriRuntime() && localTrust && (
              <button
                type="button"
                onClick={handleSimulateSilentTrustHandshake}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 text-xs font-medium text-emerald-200 flex items-center gap-1"
                title={`模拟同机可信应用读取 ${localTrust.trustFilePath} (0600) 发起 0 弹窗静默握手`}
              >
                <KeyRound className="w-3.5 h-3.5" /> 测试 0 弹窗本地握手
              </button>
            )}
            <button
              type="button"
              onClick={handleSimulatePairingFlow}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-xs font-medium text-amber-200 flex items-center gap-1"
              title="模拟未携带本机 0600 密钥的外部应用发起配对申请"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> 模拟未知来源配对
            </button>
          </div>

          {pairingStatus && (
            <div className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-lg px-2.5 py-1.5">
              {pairingStatus}
            </div>
          )}

          {pendingPairings.length > 0 && isTauriRuntime() && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-400/35 space-y-1.5">
              <div className="text-[11px] font-semibold text-amber-200">
                静默待审批队列 ({pendingPairings.length})
              </div>
              {pendingPairings.map((p) => (
                <div
                  key={p.pairId}
                  className="flex items-center justify-between gap-2 text-[11px] bg-slate-950/70 px-2 py-1.5 rounded border border-slate-800"
                >
                  <span className="text-slate-200 truncate">
                    {p.name} <span className="text-slate-500 font-mono">({p.appId})</span>
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await api.respondPairingRequest(p.pairId, true);
                        refreshAppsAndHistory();
                      }}
                      className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 font-semibold"
                    >
                      批准
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.respondPairingRequest(p.pairId, false);
                        refreshAppsAndHistory();
                      }}
                      className="px-2 py-0.5 rounded bg-slate-800 text-slate-300"
                    >
                      拒绝
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Custom App Form */}
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <input
              value={newAppId}
              onChange={(e) => setNewAppId(e.target.value)}
              placeholder="appId (如 termexo)"
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100"
            />
            <input
              value={newAppName}
              onChange={(e) => setNewAppName(e.target.value)}
              placeholder="展示名 (防伪造)"
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100"
            />
            <input
              value={newApps}
              onChange={(e) => setNewApps(e.target.value)}
              placeholder="允许唤起应用 (逗号分隔)"
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100"
            />
            <input
              value={newSchemes}
              onChange={(e) => setNewSchemes(e.target.value)}
              placeholder="允许跳转协议 (如 termexo, https)"
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100"
            />
          </div>
          {isTauriRuntime() && (
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <label className="flex items-center gap-1.5 text-slate-400">
                <span>每分钟限流上限:</span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={newMaxPerMin}
                  onChange={(e) => setNewMaxPerMin(Number(e.target.value) || 20)}
                  className="w-14 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 text-slate-200 font-mono"
                />
              </label>
              <button
                type="button"
                onClick={() => handleCreateApp()}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700"
              >
                签发 / 轮换自定义 Token
              </button>
            </div>
          )}

          {lastIssuedToken && (
            <div className="p-2.5 rounded-lg bg-emerald-950/60 border border-emerald-500/40 space-y-1">
              <div className="text-[11px] font-semibold text-emerald-300 flex items-center justify-between">
                <span>一次性明文 Token（{lastIssuedToken.name} · 服务端仅存 SHA-256）</span>
                <button
                  type="button"
                  onClick={() => copyText(lastIssuedToken.token, "已复制 Bearer Token")}
                  className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-[10px] text-white flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" /> 复制
                </button>
              </div>
              <div className="font-mono text-[11px] text-emerald-100 break-all select-all">
                {lastIssuedToken.token}
              </div>
            </div>
          )}

          {/* Active Bearer Token Input */}
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400">
              当前发包使用的 Bearer Token（Authorization: Bearer ...）
            </label>
            <input
              value={bearerToken}
              onChange={(e) => setBearerToken(e.target.value)}
              placeholder="ylb_...（可点击上方一键签发，或通过配对审批自动填入）"
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-cyan-500/40 font-mono text-xs text-cyan-200"
            />
          </div>

          {/* Registered Apps List */}
          {apps.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>已授权应用列表（{apps.length}）</span>
                <button
                  type="button"
                  onClick={refreshAppsAndHistory}
                  className="text-cyan-400 hover:text-cyan-300 flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" /> 刷新
                </button>
              </div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {apps.map((a) => (
                  <div
                    key={a.appId}
                    className="p-2 rounded-lg bg-slate-950/90 border border-slate-800 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-white">{a.name}</span>
                        <span className="font-mono text-[10px] text-slate-400">({a.appId})</span>
                        <span className="font-mono text-[10px] text-cyan-300">{a.tokenPreview}</span>
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        唤起: {a.allowedApps.join(", ") || "无"} · 协议:{" "}
                        {a.allowedSchemes.join(", ") || "无"} · 限流 {a.maxPerMinute}/min
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.toggleBridgeApp(a.appId, !a.enabled);
                          refreshAppsAndHistory();
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] ${
                          a.enabled
                            ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {a.enabled ? "已启用" : "已暂停"}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteBridgeApp(a.appId);
                          refreshAppsAndHistory();
                        }}
                        className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800"
                        title="吊销授权"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Section 2: Security Attack / Guardrail One-Click Tests */}
        <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
          <div className="text-xs font-bold text-white flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            2. 安全防滥用校验一键测试
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => sendBroadcastRequest("无效 Token 测试 (预期 401)", "ylb_fake_malicious_token")}
              className="px-2.5 py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-left text-[11px] text-rose-200"
            >
              <div className="font-semibold">❌ 测非法 Token</div>
              <div className="text-[10px] opacity-80">预期 401 Unauthorized</div>
            </button>
            <button
              type="button"
              onClick={() =>
                sendBroadcastRequest("危险协议拦截测试 (预期 403)", bearerToken, {
                  onBubbleClick: { kind: "open_url", target: "javascript:alert(1)" },
                })
              }
              className="px-2.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-left text-[11px] text-amber-200"
            >
              <div className="font-semibold">🚫 测 javascript: 注入</div>
              <div className="text-[10px] opacity-80">预期 403 forbidden_url_scheme</div>
            </button>
            <button
              type="button"
              onClick={() =>
                sendBroadcastRequest("越权唤起未登记应用 (预期 403)", bearerToken, {
                  onBubbleClick: { kind: "activate_app", target: "Terminal" },
                })
              }
              className="px-2.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-left text-[11px] text-amber-200"
            >
              <div className="font-semibold">🚫 测越权唤起 Terminal</div>
              <div className="text-[10px] opacity-80">预期 403 app_target_not_allowed</div>
            </button>
            <button
              type="button"
              onClick={handleBurstRateLimitTest}
              className="px-2.5 py-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/40 text-left text-[11px] text-indigo-200"
            >
              <div className="font-semibold">⚡ 连发 6 次测突发限流</div>
              <div className="text-[10px] opacity-80">预期 429 rate_limited</div>
            </button>
          </div>
        </div>

        {/* Section 3: Live HTTP Response & curl */}
        {httpLog && (
          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-200">{httpLog.label}</span>
              <span
                className={`px-2 py-0.5 rounded font-mono font-bold ${
                  httpLog.status >= 200 && httpLog.status < 300
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-rose-500/20 text-rose-300"
                }`}
              >
                HTTP {httpLog.status}
              </span>
            </div>
            <pre className="text-[10px] font-mono text-slate-300 max-h-40 overflow-auto whitespace-pre-wrap break-all">
              {httpLog.body}
            </pre>
          </div>
        )}
      </div>

      {/* Right Column: Interactive Broadcast Composer & Live Feedback Monitor */}
      <div className="lg:col-span-6 p-4 space-y-4 overflow-y-auto">
        <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <Send className="w-4 h-4 text-cyan-400" />
              3. 构造交互式桌宠广播（发往真实桌面桌宠）
            </div>
            <button
              type="button"
              onClick={() => copyText(curlSnippet, "已复制外部应用接入 curl 命令")}
              className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] text-cyan-300 flex items-center gap-1"
            >
              <Terminal className="w-3 h-3" /> 复制 curl 示例
            </button>
          </div>

          <div className="space-y-2 text-xs">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="广播标题（最多 80 字）"
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white"
            />
            <textarea
              rows={2}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="桌宠向用户转达的对话正文..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 resize-none"
            />

            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-1 text-[11px] text-slate-400">
                <div>情绪 Mood</div>
                <select
                  value={mood}
                  onChange={(e) => setMood(e.target.value as PetMood)}
                  className="w-full px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-100"
                >
                  {PET_MOODS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({m.id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <div>触发动作</div>
                <select
                  value={petAction}
                  onChange={(e) => setPetAction(e.target.value as PetActionId)}
                  className="w-full px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-100"
                >
                  {PET_ACTIONS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.shortLabel} ({a.id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <div>超时 TTL(秒)</div>
                <input
                  type="number"
                  min={5}
                  max={300}
                  value={ttlSeconds}
                  onChange={(e) => setTtlSeconds(Number(e.target.value) || 30)}
                  className="w-full px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono"
                />
              </label>
            </div>

            {/* Next-Level Action when clicking bubble body */}
            <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800 space-y-2">
              <div className="text-[11px] font-semibold text-cyan-300">
                点击气泡正文时的下一级交互（onBubbleClick）
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                <select
                  value={bubbleClickKind}
                  onChange={(e) => handleBubbleClickKindChange(e.target.value)}
                  className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
                >
                  <option value="activate_app">唤起应用 (activate_app)</option>
                  <option value="open_url">跳转协议/链接 (open_url)</option>
                  <option value="open_yuliang">打开余粮主面板</option>
                  <option value="callback_only">仅回传点击结果</option>
                  <option value="none">禁用正文点击</option>
                </select>
                <input
                  value={bubbleClickTarget}
                  onChange={(e) => setBubbleClickTarget(e.target.value)}
                  disabled={bubbleClickKind !== "activate_app" && bubbleClickKind !== "open_url"}
                  placeholder={
                    bubbleClickKind === "open_url"
                      ? "https://... 或 termexo://..."
                      : "应用名如 Termexo"
                  }
                  className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100 disabled:opacity-40"
                />
                <input
                  value={bubbleClickLabel}
                  onChange={(e) => setBubbleClickLabel(e.target.value)}
                  disabled={bubbleClickKind === "none"}
                  placeholder="提示文案"
                  className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100 disabled:opacity-40"
                />
              </div>

              {bubbleClickKind === "open_url" && (
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5 text-[10px]">
                  <span className="text-slate-500">快捷测试链接:</span>
                  {[
                    ["https://github.com/gaosiming/yuliang", "HTTPS 网页"],
                    [`${baseUrl}/api/v1/health`, "本机服务状态页"],
                    ["termexo://session/demo", "termexo:// 协议"],
                    ["vscode://", "vscode:// 协议"],
                  ].map(([url, chipLabel]) => (
                    <button
                      key={url}
                      type="button"
                      onClick={() => {
                        setBubbleClickTarget(url);
                        setBubbleClickLabel(`点击打开 ${chipLabel}`);
                      }}
                      className={`px-1.5 py-0.5 rounded border transition ${
                        bubbleClickTarget === url
                          ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                          : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {chipLabel}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Interactive Action Buttons Preview */}
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowReply}
                  onChange={(e) => setAllowReply(e.target.checked)}
                  className="accent-cyan-400"
                />
                允许用户在桌宠气泡内直接输入文字回复
              </label>
              <button
                type="button"
                onClick={() =>
                  setOptions((prev) =>
                    prev.length > 0
                      ? []
                      : [
                          {
                            id: "approve_apply",
                            label: "同意并唤起 Termexo",
                            style: "primary",
                            petAction: "boost",
                            nextAction: { kind: "activate_app", target: "Termexo" },
                          },
                          {
                            id: "open_demo_link",
                            label: "跳转网页 Demo",
                            style: "default",
                            petAction: "wave",
                            nextAction: {
                              kind: "open_url",
                              target: "https://github.com/gaosiming/yuliang",
                            },
                          },
                          {
                            id: "reject",
                            label: "暂不执行",
                            style: "danger",
                            petAction: "shield_alert",
                            nextAction: { kind: "callback_only" },
                          },
                        ]
                  )
                }
                className="text-cyan-400 hover:text-cyan-300"
              >
                {options.length > 0 ? "清空按钮（纯消息模式）" : "恢复交互按钮预设"}
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                sendBroadcastRequest("发送交互式广播 (POST /api/v1/broadcasts)", bearerToken, undefined, true)
              }
              className="w-full py-2 rounded-xl bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-xs font-bold text-white flex items-center justify-center gap-1.5 shadow-lg shadow-cyan-950/50"
            >
              <Zap className="w-4 h-4" />
              发送真实广播到桌面桌宠 + 等待交互回执 (/wait)
            </button>

            {httpLog && httpLog.status !== 200 && httpLog.status !== 201 && httpLog.status !== 202 && (
              <div className="px-2.5 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-[11px] text-rose-200 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <strong>HTTP {httpLog.status}</strong>：
                  {httpLog.message || httpLog.label}
                </div>
                {httpLog.status === 429 && isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={handleResetRateLimits}
                    className="px-2 py-0.5 rounded bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-[10px] font-semibold text-amber-100 shrink-0"
                  >
                    重置限流计数
                  </button>
                )}
              </div>
            )}

            {waitingId && (
              <div className="text-[11px] text-cyan-300 flex items-center gap-1.5 animate-pulse">
                <Radio className="w-3.5 h-3.5" />
                正在长轮询等待用户在桌面桌宠气泡中点击按钮 / 回复（ID: {waitingId.slice(0, 8)}...）
              </div>
            )}
          </div>
        </div>

        {/* Section 4: Live Interactive Feedback Inspector */}
        <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <Radio className="w-4 h-4 text-emerald-400" />
              4. 实时交互反馈与下一级跳转监控
            </div>
            <span className="text-[10px] font-mono text-slate-400">
              SSE + /wait + Tauri 实时同步
            </span>
          </div>

          {recentBroadcasts.length === 0 && liveResults.length === 0 ? (
            <div className="text-xs text-slate-500 py-6 text-center">
              暂无广播记录。请先点击左侧「一键签发 Termexo Token」，再点击上方发送广播并在桌面桌宠气泡中交互！
            </div>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {recentBroadcasts.slice(0, 12).map((b) => (
                <div
                  key={b.id}
                  className="p-2.5 rounded-xl bg-slate-950/90 border border-slate-800 space-y-1 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-mono text-[10px]">
                        {b.appName}
                      </span>
                      <span className="font-semibold text-white truncate">{b.title}</span>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                        b.status === "responded"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : b.status === "expired"
                          ? "bg-slate-800 text-slate-400"
                          : "bg-amber-500/20 text-amber-300 animate-pulse"
                      }`}
                    >
                      {b.status === "pending"
                        ? "等待用户交互"
                        : b.result?.outcome || b.status}
                    </span>
                  </div>
                  {b.result && (
                    <div className="text-[10px] font-mono text-slate-300 bg-slate-900/90 rounded-lg px-2 py-1 space-y-0.5">
                      <div>
                        结果: <strong className="text-emerald-300">{b.result.outcome}</strong>
                        {b.result.actionLabel && (
                          <span>
                            {" "}
                            · 按钮: <strong className="text-white">{b.result.actionLabel}</strong> (
                            {b.result.actionId})
                          </span>
                        )}
                      </div>
                      {b.result.replyText && (
                        <div>
                          用户回复: <strong className="text-cyan-200">{b.result.replyText}</strong>
                        </div>
                      )}
                      {b.result.nextActionExecuted && (
                        <div>
                          下一级动作执行:{" "}
                          <strong className="text-amber-300">{b.result.nextActionExecuted}</strong>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
