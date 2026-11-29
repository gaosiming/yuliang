export type EmbeddedPetMood =
  | "happy"
  | "normal"
  | "sleepy"
  | "alert"
  | "celebrate"
  | "offline";

export interface EmbeddedPetState {
  mood: EmbeddedPetMood;
  headline: string;
  subtext: string;
  lowestAccountLabel?: string | null;
  lowestPct?: number | null;
  nextResetLabel?: string | null;
  nextResetSeconds?: number | null;
  offlineMode?: boolean;
}

export interface EmbeddedQuotaWindow {
  windowId: string;
  label: string;
  kind: "5h" | "1w" | "other" | string;
  remainingPct?: number | null;
  remaining?: number | null;
  total?: number | null;
  used?: number | null;
  unit?: string;
  resetAt?: string | null;
  detail?: string | null;
}

export interface EmbeddedAccountItem {
  id: string;
  label: string;
  providerName: string;
  remaining?: number | null;
  total?: number | null;
  currency?: string;
  remainingPct?: number | null;
  quotaWindows?: EmbeddedQuotaWindow[];
  nextResetAt?: string | null;
  health: string;
}

/**
 * Decoupled Open Local Quota Bridge v1 schema (consumed percent + epoch ms resetsAt),
 * directly compatible with Termexo's ProviderQuota / QuotaEntry.
 */
export interface ExternalQuotaEntry {
  label: string;
  unit: "currency" | "tokens" | "requests" | "percent";
  currency?: string;
  total?: number;
  used?: number;
  remaining?: number;
  /** Consumed share (0–100). */
  percent?: number;
  /** Unix epoch milliseconds. */
  resetsAt?: number;
}

export interface ExternalProviderQuota {
  profileId: string;
  profileName: string;
  provider: string;
  official: boolean;
  entries: ExternalQuotaEntry[];
  checkedAt: number;
  diagnostic?: string;
}

export interface EmbeddedPetAlert {
  id?: string;
  accountId?: string;
  accountLabel?: string;
  kind?: string;
  title: string;
  message: string;
  mood?: EmbeddedPetMood;
}

export interface MountPetOptions {
  target?: HTMLElement;
  bridgeUrl?: string;
  mode?: "bridge" | "manual";
  position?: "bottom-right" | "bottom-left" | "top-right" | "inline";
  draggable?: boolean;
  scale?: number;
  modelUrl?: string;
  onOpenDashboard?: () => void;
  onRefresh?: () => void;
  onAccountClick?: (account: EmbeddedAccountItem) => void;
}

const DEFAULT_STATE: EmbeddedPetState = {
  mood: "happy",
  headline: "余粮守护中",
  subtext: "点击展开额度速览 · 双击打开面板",
};

const STYLES = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  z-index: var(--yuliang-z-index, 9999);
}
:host([position="bottom-right"]), :host(:not([position])) {
  position: fixed;
  right: 20px;
  bottom: 20px;
}
:host([position="bottom-left"]) {
  position: fixed;
  left: 20px;
  bottom: 20px;
}
:host([position="top-right"]) {
  position: fixed;
  right: 20px;
  top: 20px;
}
:host([position="inline"]) {
  position: relative;
  display: inline-block;
}
.root {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  user-select: none;
  transform-origin: bottom right;
}
.panel {
  width: 268px;
  background: rgba(15, 23, 42, 0.94);
  color: #f1f5f9;
  border: 1px solid rgba(99, 102, 241, 0.35);
  border-radius: 16px;
  box-shadow: 0 18px 40px rgba(2, 6, 23, 0.55);
  backdrop-filter: blur(12px);
  padding: 12px;
  margin-bottom: 10px;
  display: none;
  animation: fadeUp 0.18s ease-out;
}
.panel.open { display: block; }
.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  gap: 8px;
}
.panel-title {
  font-size: 12px;
  font-weight: 700;
  color: #fff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.panel-sub {
  font-size: 11px;
  color: #94a3b8;
  margin-bottom: 8px;
}
.accounts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 180px;
  overflow-y: auto;
  margin-bottom: 10px;
}
.acc-row {
  background: rgba(2, 6, 23, 0.65);
  border: 1px solid rgba(51, 65, 85, 0.7);
  border-radius: 10px;
  padding: 7px 9px;
  cursor: pointer;
  transition: border-color 0.15s;
}
.acc-row:hover { border-color: rgba(99, 102, 241, 0.7); }
.acc-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  color: #e2e8f0;
  gap: 6px;
}
.acc-val { color: #34d399; font-family: ui-monospace, monospace; }
.bar {
  margin-top: 5px;
  height: 4px;
  border-radius: 999px;
  background: #1e293b;
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: #10b981;
  transition: width 0.25s ease;
}
.bar-fill.warn { background: #fbbf24; }
.bar-fill.crit { background: #f43f5e; }
.actions {
  display: flex;
  gap: 6px;
}
.btn {
  flex: 1;
  border: none;
  border-radius: 9px;
  padding: 6px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  color: #fff;
  background: #4f46e5;
}
.btn:hover { background: #6366f1; }
.btn.sec {
  flex: 0 0 auto;
  background: #1e293b;
  color: #cbd5e1;
}
.btn.sec:hover { background: #334155; }
.bubble {
  max-width: 248px;
  background: rgba(15, 23, 42, 0.94);
  color: #f8fafc;
  border: 1px solid rgba(251, 191, 36, 0.45);
  border-radius: 14px;
  padding: 8px 11px;
  margin-bottom: 8px;
  box-shadow: 0 10px 26px rgba(2, 6, 23, 0.45);
  font-size: 11px;
  display: none;
  animation: fadeUp 0.2s ease-out;
}
.bubble.show { display: block; }
.bubble-title {
  font-weight: 700;
  color: #fcd34d;
  display: flex;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 2px;
}
.close-x {
  background: none;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 11px;
  padding: 0;
}
.pet-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  cursor: grab;
  animation: petFloat 3.3s ease-in-out infinite;
}
.pet-wrap:active { cursor: grabbing; }
.pet-wrap.celebrate { animation: petBounce 1.1s ease-in-out infinite; }
.live2d-slot {
  width: 128px;
  height: 128px;
  display: none;
}
.live2d-slot.active { display: block; }
.pill {
  margin-top: -8px;
  background: rgba(15, 23, 42, 0.92);
  color: #e2e8f0;
  border: 1px solid rgba(100, 116, 139, 0.45);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 10px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 5px;
  box-shadow: 0 6px 16px rgba(2, 6, 23, 0.4);
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34d399;
}
.dot.warn { background: #fbbf24; }
.dot.crit { background: #f43f5e; }
.dot.off { background: #94a3b8; }
@keyframes petFloat {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-5px); }
}
@keyframes petBounce {
  0%, 100% { transform: translateY(0px) scale(1); }
  45% { transform: translateY(-9px) scale(1.03); }
}
@keyframes fadeUp {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
`;

/**
 * Framework-agnostic `<yuliang-pet>` Custom Element with Shadow DOM isolation.
 * Works out-of-the-box in Angular (e.g. gemron/Termexo), React, Vue, Svelte, Electron, Tauri, and plain HTML.
 */
export class YuLiangPetElement extends HTMLElement {
  static get observedAttributes(): string[] {
    return ["bridge-url", "mode", "scale", "model-url", "draggable"];
  }

  private shadow: ShadowRoot;
  private state: EmbeddedPetState = { ...DEFAULT_STATE };
  private accounts: EmbeddedAccountItem[] = [];
  private panelOpen = false;
  private eventSource: EventSource | null = null;
  private alertTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private dragOffset: { x: number; y: number } | null = null;
  private movedDuringDrag = false;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.renderShell();
  }

  connectedCallback(): void {
    this.applyScale();
    this.bindInteractions();
    if (this.getMode() === "bridge") {
      this.connectBridge();
    }
  }

  disconnectedCallback(): void {
    this.disconnectBridge();
    if (this.alertTimer) window.clearTimeout(this.alertTimer);
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
  }

  attributeChangedCallback(name: string): void {
    if (name === "scale") this.applyScale();
    if (name === "bridge-url" || name === "mode") {
      this.disconnectBridge();
      if (this.isConnected && this.getMode() === "bridge") {
        this.connectBridge();
      }
    }
  }

  // ================= Public Imperative API for Host Apps =================

  public setState(next: Partial<EmbeddedPetState>): void {
    this.state = { ...this.state, ...next };
    this.syncVisualState();
    this.dispatchEvent(
      new CustomEvent("yuliang:state-change", {
        detail: this.state,
        bubbles: true,
        composed: true,
      })
    );
  }

  public setAccounts(accounts: EmbeddedAccountItem[]): void {
    this.accounts = accounts;
    this.renderAccountsList();
  }

  public pushAlert(alert: EmbeddedPetAlert, durationMs = 8500): void {
    if (alert.mood) {
      this.state = { ...this.state, mood: alert.mood };
      this.syncVisualState();
    }
    const bubble = this.shadow.getElementById("bubble");
    const title = this.shadow.getElementById("bTitle");
    const msg = this.shadow.getElementById("bMsg");
    if (bubble && title && msg) {
      title.textContent = alert.title;
      msg.textContent = alert.message;
      bubble.classList.add("show");
      if (this.alertTimer) window.clearTimeout(this.alertTimer);
      this.alertTimer = window.setTimeout(() => bubble.classList.remove("show"), durationMs);
    }
    this.dispatchEvent(
      new CustomEvent("yuliang:alert", {
        detail: alert,
        bubbles: true,
        composed: true,
      })
    );
  }

  public async refresh(): Promise<void> {
    this.dispatchEvent(
      new CustomEvent("yuliang:refresh", { bubbles: true, composed: true })
    );
    if (this.getMode() === "bridge") {
      const base = this.getBridgeUrl();
      try {
        await fetch(`${base}/api/v1/refresh`, { method: "POST" });
        await this.fetchSnapshotFromBridge();
      } catch {
        // host handles offline state gracefully
      }
    }
  }

  // ================= Internal Bridge & Rendering =================

  private getMode(): "bridge" | "manual" {
    return this.getAttribute("mode") === "manual" ? "manual" : "bridge";
  }

  private getBridgeUrl(): string {
    return (this.getAttribute("bridge-url") || "http://127.0.0.1:47821").replace(/\/$/, "");
  }

  private connectBridge(): void {
    const base = this.getBridgeUrl();
    this.fetchSnapshotFromBridge();

    try {
      const es = new EventSource(`${base}/api/v1/events`);
      this.eventSource = es;

      es.addEventListener("mood-update", (ev: MessageEvent) => {
        try {
          this.setState(JSON.parse(ev.data));
        } catch {
          // ignore malformed payload
        }
      });

      es.addEventListener("accounts-updated", (ev: MessageEvent) => {
        try {
          this.setAccounts(JSON.parse(ev.data));
        } catch {
          // ignore
        }
      });

      es.addEventListener("alert", (ev: MessageEvent) => {
        try {
          this.pushAlert(JSON.parse(ev.data));
        } catch {
          // ignore
        }
      });

      es.onerror = () => {
        this.disconnectBridge();
        this.setState({
          mood: "offline",
          headline: "未连接到余粮",
          subtext: "启动余粮 (YuLiang) 桌面端或使用宿主手动推送模式",
        });
        this.reconnectTimer = window.setTimeout(() => {
          if (this.isConnected && this.getMode() === "bridge") {
            this.connectBridge();
          }
        }, 8000);
      };
    } catch {
      // EventSource unavailable
    }
  }

  private disconnectBridge(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  private async fetchSnapshotFromBridge(): Promise<void> {
    const base = this.getBridgeUrl();
    try {
      const [stateRes, accRes] = await Promise.all([
        fetch(`${base}/api/v1/pet-state`),
        fetch(`${base}/api/v1/accounts`),
      ]);
      if (stateRes.ok) {
        this.setState(await stateRes.json());
      }
      if (accRes.ok) {
        this.setAccounts(await accRes.json());
      }
    } catch {
      // bridge not running yet
    }
  }

  private applyScale(): void {
    const scale = Number(this.getAttribute("scale") || "1");
    const root = this.shadow.getElementById("root");
    if (root && !Number.isNaN(scale) && scale > 0.3 && scale <= 2) {
      root.style.transform = `scale(${scale})`;
    }
  }

  private renderShell(): void {
    this.shadow.innerHTML = `
      <style>${STYLES}</style>
      <div id="root" class="root">
        <div id="panel" class="panel">
          <div class="panel-header">
            <div id="pTitle" class="panel-title">余粮 额度速览</div>
            <button id="pClose" class="close-x" title="收起">✕</button>
          </div>
          <div id="pSub" class="panel-sub"></div>
          <div id="accounts" class="accounts"></div>
          <div class="actions">
            <button id="btnDash" class="btn">打开管理面板</button>
            <button id="btnRefresh" class="btn sec" title="刷新额度">↻</button>
            <button id="btnHide" class="btn sec" title="隐藏桌宠">－</button>
          </div>
        </div>

        <div id="bubble" class="bubble">
          <div class="bubble-title">
            <span id="bTitle"></span>
            <button id="bClose" class="close-x">✕</button>
          </div>
          <div id="bMsg"></div>
        </div>

        <div id="petWrap" class="pet-wrap" title="单击展开额度速览 · 拖拽移动 · 双击打开面板">
          <div id="live2dSlot" class="live2d-slot"></div>
          <svg id="liangbaoSvg" width="120" height="120" viewBox="0 0 200 200">
            <defs>
              <linearGradient id="ylFur" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#FCD38D"/>
                <stop offset="60%" stop-color="#F3AE5B"/>
                <stop offset="100%" stop-color="#E18D3C"/>
              </linearGradient>
              <linearGradient id="ylCream" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#FFFBF0"/>
                <stop offset="100%" stop-color="#FDECC8"/>
              </linearGradient>
              <linearGradient id="ylGold" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#FEF08A"/>
                <stop offset="100%" stop-color="#F59E0B"/>
              </linearGradient>
              <linearGradient id="ylLens" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#67E8F9"/>
                <stop offset="100%" stop-color="#6366F1"/>
              </linearGradient>
            </defs>
            <path d="M100 44 Q98 28 107 20" fill="none" stroke="#6B3F22" stroke-width="3.2" stroke-linecap="round"/>
            <ellipse cx="97" cy="31" rx="5.5" ry="2.6" transform="rotate(-32 97 31)" fill="url(#ylGold)" stroke="#6B3F22" stroke-width="1.8"/>
            <ellipse cx="106" cy="30" rx="5.5" ry="2.6" transform="rotate(28 106 30)" fill="url(#ylGold)" stroke="#6B3F22" stroke-width="1.8"/>
            <path id="spark" d="M108 9 L110.8 15.2 L117 18 L110.8 20.8 L108 27 L105.2 20.8 L99 18 L105.2 15.2 Z" fill="#FDE047" stroke="#6B3F22" stroke-width="1.8"/>
            <circle cx="56" cy="58" r="17" fill="url(#ylFur)" stroke="#6B3F22" stroke-width="3.2"/>
            <circle cx="57" cy="59" r="9.5" fill="#FDA4AF"/>
            <circle cx="144" cy="58" r="17" fill="url(#ylFur)" stroke="#6B3F22" stroke-width="3.2"/>
            <circle cx="143" cy="59" r="9.5" fill="#FDA4AF"/>
            <path d="M44 114 C40 76,62 44,100 44 C138 44,160 76,156 114 C161 142,146 172,100 172 C54 172,39 142,44 114 Z" fill="url(#ylFur)" stroke="#6B3F22" stroke-width="3.4"/>
            <path d="M54 112 C54 90,74 82,100 82 C126 82,146 90,146 112 C152 135,138 166,100 166 C62 166,48 135,54 112 Z" fill="url(#ylCream)"/>
            <path d="M57 64 Q100 53 143 64" fill="none" stroke="#4338CA" stroke-width="5" stroke-linecap="round"/>
            <ellipse cx="81" cy="61" rx="14" ry="10" fill="url(#ylLens)" stroke="#4338CA" stroke-width="3"/>
            <ellipse cx="119" cy="61" rx="14" ry="10" fill="url(#ylLens)" stroke="#4338CA" stroke-width="3"/>
            <ellipse cx="62" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72"/>
            <ellipse cx="138" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72"/>
            <circle id="eyeL" cx="78" cy="96" r="8" fill="#3B2314"/>
            <circle id="eyeR" cx="122" cy="96" r="8" fill="#3B2314"/>
            <circle cx="80.5" cy="93.2" r="2.8" fill="#ffffff"/>
            <circle cx="124.5" cy="93.2" r="2.8" fill="#ffffff"/>
            <ellipse cx="100" cy="103" rx="3.4" ry="2.4" fill="#FB7185"/>
            <path id="mouth" d="M91 108 Q95.5 113 100 108 Q104.5 113 109 108" fill="none" stroke="#6B3F22" stroke-width="2.6" stroke-linecap="round"/>
            <path id="grain" d="M70 138 Q84 120 100 122 Q116 120 130 138 Z" fill="url(#ylGold)" stroke="#6B3F22" stroke-width="2.4"/>
            <path d="M66 138 C68 166,132 166,134 138 Z" fill="#F8FAFC" stroke="#6B3F22" stroke-width="3"/>
            <path d="M66 138 Q100 144 134 138" fill="none" stroke="#F59E0B" stroke-width="3.5" stroke-linecap="round"/>
            <circle cx="100" cy="151" r="8.5" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.5"/>
            <text x="100" y="155" text-anchor="middle" fill="#B45309" font-size="10.5" font-weight="800">粮</text>
            <ellipse cx="65" cy="144" rx="11" ry="8.5" transform="rotate(18 65 144)" fill="url(#ylFur)" stroke="#6B3F22" stroke-width="2.8"/>
            <ellipse cx="135" cy="144" rx="11" ry="8.5" transform="rotate(-18 135 144)" fill="url(#ylFur)" stroke="#6B3F22" stroke-width="2.8"/>
          </svg>
          <div class="pill">
            <span id="dot" class="dot"></span>
            <span id="pillText">余粮</span>
          </div>
        </div>
      </div>
    `;
    this.syncVisualState();
    this.renderAccountsList();
  }

  private bindInteractions(): void {
    const petWrap = this.shadow.getElementById("petWrap");
    const panel = this.shadow.getElementById("panel");
    const pClose = this.shadow.getElementById("pClose");
    const bClose = this.shadow.getElementById("bClose");
    const btnDash = this.shadow.getElementById("btnDash");
    const btnRefresh = this.shadow.getElementById("btnRefresh");
    const btnHide = this.shadow.getElementById("btnHide");

    pClose?.addEventListener("click", () => {
      this.panelOpen = false;
      panel?.classList.remove("open");
    });

    bClose?.addEventListener("click", () => {
      this.shadow.getElementById("bubble")?.classList.remove("show");
    });

    btnDash?.addEventListener("click", () => this.triggerOpenDashboard());
    btnRefresh?.addEventListener("click", () => this.refresh());
    btnHide?.addEventListener("click", () => {
      this.style.display = "none";
      this.dispatchEvent(new CustomEvent("yuliang:hide", { bubbles: true, composed: true }));
    });

    petWrap?.addEventListener("click", () => {
      if (this.movedDuringDrag) return;
      this.panelOpen = !this.panelOpen;
      panel?.classList.toggle("open", this.panelOpen);
    });

    petWrap?.addEventListener("dblclick", () => this.triggerOpenDashboard());

    // Optional in-viewport drag support when draggable != "false" and not inline
    petWrap?.addEventListener("pointerdown", (e: PointerEvent) => {
      if (this.getAttribute("draggable") === "false" || this.getAttribute("position") === "inline") {
        return;
      }
      const rect = this.getBoundingClientRect();
      this.dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.movedDuringDrag = false;
      petWrap.setPointerCapture(e.pointerId);
    });

    petWrap?.addEventListener("pointermove", (e: PointerEvent) => {
      if (!this.dragOffset) return;
      this.movedDuringDrag = true;
      const nextLeft = Math.max(8, Math.min(window.innerWidth - 130, e.clientX - this.dragOffset.x));
      const nextTop = Math.max(8, Math.min(window.innerHeight - 130, e.clientY - this.dragOffset.y));
      this.style.left = `${nextLeft}px`;
      this.style.top = `${nextTop}px`;
      this.style.right = "auto";
      this.style.bottom = "auto";
    });

    petWrap?.addEventListener("pointerup", () => {
      this.dragOffset = null;
      window.setTimeout(() => {
        this.movedDuringDrag = false;
      }, 60);
    });
  }

  private triggerOpenDashboard(): void {
    this.dispatchEvent(
      new CustomEvent("yuliang:open-dashboard", { bubbles: true, composed: true })
    );
    if (this.getMode() === "bridge") {
      fetch(`${this.getBridgeUrl()}/api/v1/open-dashboard`, { method: "POST" }).catch(() => {});
    }
  }

  private syncVisualState(): void {
    const pTitle = this.shadow.getElementById("pTitle");
    const pSub = this.shadow.getElementById("pSub");
    const pillText = this.shadow.getElementById("pillText");
    const dot = this.shadow.getElementById("dot");
    const spark = this.shadow.getElementById("spark");
    const grain = this.shadow.getElementById("grain");
    const mouth = this.shadow.getElementById("mouth");
    const petWrap = this.shadow.getElementById("petWrap");

    if (pTitle) pTitle.textContent = this.state.headline;
    if (pSub) pSub.textContent = this.state.subtext;
    if (pillText) {
      pillText.textContent =
        this.state.lowestPct != null
          ? `最低 ${Math.round(this.state.lowestPct)}%`
          : this.state.mood === "offline"
          ? "离线模式"
          : "余粮";
    }

    if (dot) {
      dot.className = "dot";
      if (this.state.mood === "alert") dot.classList.add("crit");
      else if (this.state.mood === "sleepy") dot.classList.add("warn");
      else if (this.state.mood === "offline") dot.classList.add("off");
    }

    if (petWrap) {
      petWrap.classList.toggle("celebrate", this.state.mood === "celebrate");
    }

    const sparkColor =
      this.state.mood === "alert"
        ? "#fb7185"
        : this.state.mood === "offline"
        ? "#94a3b8"
        : this.state.mood === "celebrate"
        ? "#34d399"
        : "#FDE047";
    spark?.setAttribute("fill", sparkColor);
    grain?.setAttribute(
      "opacity",
      this.state.mood === "alert" ? "0.15" : this.state.mood === "sleepy" ? "0.55" : "1"
    );
    if (mouth) {
      mouth.setAttribute(
        "d",
        this.state.mood === "alert"
          ? "M91 112 Q100 105 109 112"
          : this.state.mood === "sleepy" || this.state.mood === "offline"
          ? "M95 110 Q100 112 105 110"
          : "M91 108 Q95.5 113 100 108 Q104.5 113 109 108"
      );
    }
  }

  private renderAccountsList(): void {
    const host = this.shadow.getElementById("accounts");
    if (!host) return;
    if (this.accounts.length === 0) {
      host.innerHTML = `<div style="font-size:11px;color:#64748b;text-align:center;padding:10px 0;">暂无已纳管的大模型账号</div>`;
      return;
    }

    host.innerHTML = "";
    for (const acc of this.accounts.slice(0, 6)) {
      const row = document.createElement("div");
      row.className = "acc-row";
      const valText =
        acc.remaining != null
          ? `${acc.currency === "CNY" ? "¥" : acc.currency === "USD" ? "$" : ""}${acc.remaining.toFixed(2)}`
          : acc.remainingPct != null
          ? `${acc.remainingPct.toFixed(0)}%`
          : "--";
      const pct = acc.remainingPct ?? 100;
      const barCls =
        acc.health === "critical" || acc.health === "auth_error"
          ? "crit"
          : acc.health === "warning"
          ? "warn"
          : "";

      const w5 = acc.quotaWindows?.find((w) => w.kind === "5h" || w.windowId === "5h");
      const w1 = acc.quotaWindows?.find((w) => w.kind === "1w" || w.windowId === "1w");
      const fmtWindow = (kind: string, w?: EmbeddedQuotaWindow) => {
        if (!w) {
          return `<span style="flex:1;padding:2px 5px;border-radius:5px;border:1px dashed rgba(100,116,139,.4);color:#64748b;font-size:9px;font-family:ui-monospace,monospace;">${kind} 无限</span>`;
        }
        const v = w.remainingPct != null ? `${Math.round(w.remainingPct)}%` : w.remaining != null ? `${w.remaining}` : "--";
        const color = kind === "5h" ? "#67e8f9" : "#a5b4fc";
        const bg = kind === "5h" ? "rgba(14,165,233,.12)" : "rgba(99,102,241,.14)";
        const border = kind === "5h" ? "rgba(56,189,248,.3)" : "rgba(129,140,248,.32)";
        return `<span style="flex:1;padding:2px 5px;border-radius:5px;border:1px solid ${border};background:${bg};color:${color};font-size:9px;font-family:ui-monospace,monospace;">${kind} <strong>${escapeHtml(v)}</strong></span>`;
      };
      const dualHtml =
        w5 || w1
          ? `<div style="display:flex;gap:4px;margin-top:4px;">${fmtWindow("5h", w5)}${fmtWindow("1w", w1)}</div>`
          : `<div class="bar"><div class="bar-fill ${barCls}" style="width:${Math.max(3, Math.min(100, pct))}%"></div></div>`;

      row.innerHTML = `
        <div class="acc-top">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(acc.label)}</span>
          <span class="acc-val">${escapeHtml(valText)}</span>
        </div>
        ${dualHtml}
      `;
      row.addEventListener("click", () => {
        this.dispatchEvent(
          new CustomEvent("yuliang:account-click", {
            detail: acc,
            bubbles: true,
            composed: true,
          })
        );
      });
      host.appendChild(row);
    }
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Converts Open Local Quota Bridge / Termexo `ProviderQuota[]` (consumed %) into
 * `<yuliang-pet>` `EmbeddedAccountItem[]` (remaining %) for zero-daemon manual mode.
 */
export function fromProviderQuotas(quotas: readonly ExternalProviderQuota[]): EmbeddedAccountItem[] {
  return quotas.map((q) => {
    const windows: EmbeddedQuotaWindow[] = [];
    let minRemainingPct: number | null = null;
    for (const entry of q.entries) {
      const remPct =
        entry.percent != null ? Math.max(0, Math.min(100, Number((100 - entry.percent).toFixed(1)))) : null;
      if (remPct != null && (minRemainingPct === null || remPct < minRemainingPct)) {
        minRemainingPct = remPct;
      }
      const lower = entry.label.toLowerCase();
      const kind =
        lower.includes("5h") || lower.includes("five") || lower.includes("session")
          ? "5h"
          : lower.includes("1w") || lower.includes("week") || lower.includes("7d") || lower.includes("周")
          ? "1w"
          : "other";
      windows.push({
        windowId: kind === "other" ? entry.label : kind,
        label: entry.label,
        kind,
        remainingPct: remPct,
        remaining: entry.remaining ?? remPct,
        total: entry.total ?? (remPct != null ? 100 : null),
        used: entry.used ?? null,
        unit: entry.currency || (entry.unit === "percent" ? "%" : entry.unit),
        resetAt: entry.resetsAt ? new Date(entry.resetsAt).toISOString() : null,
      });
    }
    const primary = q.entries[0];
    const health = q.diagnostic
      ? "auth_error"
      : minRemainingPct !== null && minRemainingPct <= 10
      ? "critical"
      : minRemainingPct !== null && minRemainingPct <= 20
      ? "warning"
      : "healthy";

    return {
      id: q.profileId,
      label: q.profileName,
      providerName: q.provider,
      remaining: primary?.remaining ?? minRemainingPct,
      total: primary?.total ?? null,
      currency: primary?.currency || "%",
      remainingPct: minRemainingPct,
      quotaWindows: windows,
      nextResetAt: primary?.resetsAt ? new Date(primary.resetsAt).toISOString() : null,
      health,
    };
  });
}

/**
 * Converts YuLiang `EmbeddedAccountItem[]` (remaining %) into Open Local Quota Bridge /
 * Termexo `ExternalProviderQuota[]` (consumed % + Unix ms resetsAt).
 */
export function toProviderQuotas(accounts: readonly EmbeddedAccountItem[]): ExternalProviderQuota[] {
  const now = Date.now();
  return accounts.map((acc) => {
    const entries: ExternalQuotaEntry[] = [];
    if (acc.quotaWindows && acc.quotaWindows.length > 0) {
      for (const w of acc.quotaWindows) {
        const unit =
          w.unit === "USD" || w.unit === "CNY" || w.unit === "EUR"
            ? "currency"
            : w.unit === "tokens"
            ? "tokens"
            : w.unit === "requests"
            ? "requests"
            : "percent";
        entries.push({
          label: w.detail ? `${w.label} (${w.detail})` : w.label,
          unit,
          currency: unit === "currency" ? w.unit : undefined,
          total: w.total ?? undefined,
          used: w.used ?? undefined,
          remaining: w.remaining ?? w.remainingPct ?? undefined,
          percent:
            w.remainingPct != null
              ? Math.max(0, Math.min(100, Number((100 - w.remainingPct).toFixed(1))))
              : undefined,
          resetsAt: w.resetAt ? Date.parse(w.resetAt) || undefined : undefined,
        });
      }
    } else if (acc.remaining != null || acc.remainingPct != null) {
      const unit =
        acc.currency === "USD" || acc.currency === "CNY" || acc.currency === "EUR"
          ? "currency"
          : "percent";
      entries.push({
        label: unit === "currency" ? "账户余额" : "可用额度",
        unit,
        currency: unit === "currency" ? acc.currency : undefined,
        total: acc.total ?? undefined,
        remaining: acc.remaining ?? acc.remainingPct ?? undefined,
        percent:
          acc.remainingPct != null
            ? Math.max(0, Math.min(100, Number((100 - acc.remainingPct).toFixed(1))))
            : undefined,
        resetsAt: acc.nextResetAt ? Date.parse(acc.nextResetAt) || undefined : undefined,
      });
    }

    return {
      profileId: acc.id.startsWith("yuliang:") ? acc.id : `yuliang:${acc.id}`,
      profileName: acc.label,
      provider: acc.providerName,
      official: true,
      entries,
      checkedAt: now,
    };
  });
}

export function registerYuLiangPet(tagName = "yuliang-pet"): void {
  if (typeof customElements !== "undefined" && !customElements.get(tagName)) {
    customElements.define(tagName, YuLiangPetElement);
  }
}

/**
 * Convenience helper for imperative JS/TS integration in Angular, React, Vue, Electron, or Tauri apps.
 */
export function mountYuLiangPet(options: MountPetOptions = {}): YuLiangPetElement {
  registerYuLiangPet();
  const el = document.createElement("yuliang-pet") as YuLiangPetElement;
  if (options.bridgeUrl) el.setAttribute("bridge-url", options.bridgeUrl);
  if (options.mode) el.setAttribute("mode", options.mode);
  if (options.position) el.setAttribute("position", options.position);
  if (options.draggable === false) el.setAttribute("draggable", "false");
  if (options.scale) el.setAttribute("scale", String(options.scale));
  if (options.modelUrl) el.setAttribute("model-url", options.modelUrl);
  if (options.onOpenDashboard) {
    el.addEventListener("yuliang:open-dashboard", () => options.onOpenDashboard?.());
  }
  if (options.onRefresh) {
    el.addEventListener("yuliang:refresh", () => options.onRefresh?.());
  }
  if (options.onAccountClick) {
    el.addEventListener("yuliang:account-click", (e) => {
      options.onAccountClick?.((e as CustomEvent<EmbeddedAccountItem>).detail);
    });
  }
  (options.target || document.body).appendChild(el);
  return el;
}

// Auto-register `<yuliang-pet>` when imported as a side-effect script
registerYuLiangPet();
