import React, { useId } from "react";
import type { PetMood } from "../types";
import { usePetMotionRig, type PetActionId, type QuotaEnergyTier } from "./petMotion";

export interface StarfleetMascotProps {
  mood: PetMood;
  quotaTier?: QuotaEnergyTier;
  sizeClass?: string;
  showAura?: boolean;
  animated?: boolean;
  interactive?: boolean;
  autoIdleActions?: boolean;
  action?: PetActionId | null;
  lookOverride?: { x: number; y: number } | null;
  speedScale?: number;
  onActionTriggered?: (action: PetActionId) => void;
}

/**
 * 余粮 (YuLiang) 科技感星际战队守护机甲 —— 「星巡机甲 · Nova-7」
 *
 * 设计亮点：
 * - 星际战队白钛陶瓷装甲 + 深空舰桥蓝 + 离子青光效，自带 360° 全息轨道 HUD 环
 * - 拟真 Live2D 多关节联动：独立双翼稳定器展开/扇动、双离子尾焰喷射、悬浮磁力机械臂敬礼/扫描、头顶双通讯鳍随动、胸口方舟反应堆脉冲
 * - 曲面 OLED 战术护目镜：支持实时鼠标视线追踪（LookAt）、自然随机眨眼、6 种额度情绪表情 + 8 种可交互/可调试动态动作
 * - 纯 SVG 渐变光晕 + 双层高对比模切轮廓，杜绝 macOS WKWebView 矩形裁切且在深/浅背景窗口上均清晰锐利
 */
export const StarfleetMascot: React.FC<StarfleetMascotProps> = ({
  mood,
  quotaTier,
  sizeClass = "w-36 h-36",
  showAura = true,
  animated = true,
  interactive = true,
  autoIdleActions = true,
  action = null,
  lookOverride = null,
  speedScale = 1,
  onActionTriggered,
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const ids = {
    aura: `sfAura-${uid}`,
    shadow: `sfShadow-${uid}`,
    armor: `sfArmor-${uid}`,
    armorDark: `sfArmorDark-${uid}`,
    visor: `sfVisor-${uid}`,
    accent: `sfAccent-${uid}`,
    thruster: `sfThruster-${uid}`,
    radar: `sfRadar-${uid}`,
    shield: `sfShield-${uid}`,
  };

  const { containerRef, lookX, lookY, isBlinking, isHovered, activeAction, handlers } =
    usePetMotionRig({
      mood,
      quotaTier,
      animated,
      interactive,
      autoIdleActions,
      externalAction: action,
      lookOverride,
      onActionTriggered,
    });

  const isAlert = mood === "alert" || activeAction === "shield_alert";
  const isSleepy = mood === "sleepy" && activeAction !== "shield_alert";
  const isCelebrate = mood === "celebrate";
  const isOffline = mood === "offline" && activeAction === "idle";
  const isBoost = activeAction === "boost" || isCelebrate;
  const isScan = activeAction === "scan";
  const isWave = activeAction === "wave";
  const isCharge = activeAction === "charge";
  const isPoke = activeAction === "poke";
  const isSpin = activeAction === "happy_spin";

  // Dynamic Starfleet energy palette mapped to quota health & action
  const [energyPrimary, energySecondary, energyGlow] = isAlert
    ? ["#FB7185", "#F97316", "#F43F5E"]
    : isSleepy
    ? ["#FBBF24", "#F59E0B", "#FDE047"]
    : isCelebrate || isBoost
    ? ["#34D399", "#22D3EE", "#FDE047"]
    : isOffline
    ? ["#818CF8", "#64748B", "#94A3B8"]
    : ["#22D3EE", "#38BDF8", "#818CF8"];

  const containerAnimClass = !animated
    ? ""
    : isSpin
    ? "animate-pet-spin"
    : isPoke
    ? "animate-pet-poke"
    : isBoost
    ? "animate-pet-boost"
    : isAlert
    ? "animate-pet-sway"
    : "animate-pet-float";

  // 2.5D Live2D-style parallax transforms driven by cursor LookAt
  const headTx = (lookX * 4.5).toFixed(2);
  const headTy = (lookY * 3.2).toFixed(2);
  const headRot = (lookX * 5.5 + (isWave ? -6 : 0)).toFixed(2);
  const eyeTx = (lookX * 4.8).toFixed(2);
  const eyeTy = (lookY * 3.0).toFixed(2);
  const backTx = (-lookX * 3.0).toFixed(2);
  const backTy = (-lookY * 2.0).toFixed(2);
  const bodyRot = (lookX * 3.0).toFixed(2);

  const viewBox = showAura ? "-36 -24 272 256" : "0 0 200 200";
  const wingFlaring = isBoost || isAlert || isHovered || isWave;
  const orbitFast = isBoost || isScan || isAlert;

  return (
    <div
      ref={containerRef}
      {...handlers}
      style={{ ["--pet-speed" as string]: String(speedScale) }}
      className={`relative flex items-center justify-center overflow-visible ${containerAnimClass}`}
    >
      <svg
        viewBox={viewBox}
        overflow="visible"
        className={`${sizeClass} select-none`}
        aria-label="余粮星际战队桌宠 — 星巡机甲 Nova-7"
      >
        <defs>
          {showAura && (
            <radialGradient id={ids.aura} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={energyPrimary} stopOpacity={isOffline ? 0.28 : 0.48} />
              <stop offset="44%" stopColor={energySecondary} stopOpacity={isOffline ? 0.14 : 0.25} />
              <stop offset="74%" stopColor={energyGlow} stopOpacity={isOffline ? 0.05 : 0.1} />
              <stop offset="100%" stopColor={energyGlow} stopOpacity="0" />
            </radialGradient>
          )}
          <radialGradient id={ids.shadow} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#020617" stopOpacity="0.46" />
            <stop offset="65%" stopColor="#020617" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#020617" stopOpacity="0" />
          </radialGradient>
          {/* Pearl titanium Starfleet hull */}
          <linearGradient id={ids.armor} x1="0" y1="0" x2="0.2" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="55%" stopColor="#E2E8F0" />
            <stop offset="100%" stopColor="#94A3B8" />
          </linearGradient>
          {/* Deep space slate alloy */}
          <linearGradient id={ids.armorDark} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#334155" />
            <stop offset="55%" stopColor="#1E293B" />
            <stop offset="100%" stopColor="#0F172A" />
          </linearGradient>
          {/* Curved glass OLED visor */}
          <linearGradient id={ids.visor} x1="0" y1="0" x2="0.8" y2="1">
            <stop offset="0%" stopColor="#0F172A" />
            <stop offset="55%" stopColor="#020617" />
            <stop offset="100%" stopColor="#1E1B4B" />
          </linearGradient>
          {/* Dynamic energy core gradient */}
          <linearGradient id={ids.accent} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={energyGlow} />
            <stop offset="55%" stopColor={energyPrimary} />
            <stop offset="100%" stopColor={energySecondary} />
          </linearGradient>
          {/* Plasma thruster flame */}
          <linearGradient id={ids.thruster} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
            <stop offset="35%" stopColor={energyPrimary} stopOpacity="0.92" />
            <stop offset="80%" stopColor={energySecondary} stopOpacity="0.45" />
            <stop offset="100%" stopColor={energySecondary} stopOpacity="0" />
          </linearGradient>
          {/* Holographic radar scan cone */}
          <linearGradient id={ids.radar} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={energyPrimary} stopOpacity="0.52" />
            <stop offset="100%" stopColor={energyPrimary} stopOpacity="0.02" />
          </linearGradient>
          {/* Hexagonal energy shield */}
          <radialGradient id={ids.shield} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={energyPrimary} stopOpacity="0.06" />
            <stop offset="75%" stopColor={energyPrimary} stopOpacity="0.22" />
            <stop offset="100%" stopColor={energyGlow} stopOpacity="0.55" />
          </radialGradient>
        </defs>

        {/* === 360° Full Unclipped Plasma Radial Aura === */}
        {showAura && <circle cx="100" cy="102" r="124" fill={`url(#${ids.aura})`} />}

        {/* === Ground Anti-Gravity Shadow === */}
        {showAura && <ellipse cx="100" cy="186" rx="54" ry="10" fill={`url(#${ids.shadow})`} />}

        {/* === Dual Counter-Rotating Starfleet Holographic Orbit Rings === */}
        {showAura && (
          <g
            transform={`translate(${backTx} ${backTy})`}
            style={{ transition: "transform 160ms ease-out" }}
            pointerEvents="none"
          >
            {/* Outer segmented tactical ring */}
            <g className={animated ? (orbitFast ? "sf-orbit-cw-fast" : "sf-orbit-cw") : ""}>
              <circle
                cx="100"
                cy="102"
                r="82"
                fill="none"
                stroke={energyPrimary}
                strokeWidth="1.8"
                strokeDasharray="24 14 6 12"
                opacity={isOffline ? 0.32 : 0.72}
              />
              {/* Tiny orbiting Starfleet telemetry satellite */}
              <circle
                cx="182"
                cy="102"
                r="3.8"
                fill={energyGlow}
                stroke="#020617"
                strokeWidth="1.4"
              />
              <circle
                cx="18"
                cy="102"
                r="2.6"
                fill={energyPrimary}
                stroke="#020617"
                strokeWidth="1.2"
              />
            </g>

            {/* Inner tilted counter-rotating HUD arc */}
            <g className={animated ? (orbitFast ? "sf-orbit-ccw-fast" : "sf-orbit-ccw") : ""}>
              <circle
                cx="100"
                cy="102"
                r="70"
                fill="none"
                stroke={energySecondary}
                strokeWidth="1.3"
                strokeDasharray="10 18 32 16"
                opacity={isOffline ? 0.25 : 0.56}
              />
              <path
                d="M97 30 L103 30 L100 24 Z"
                fill={energyGlow}
                stroke="#020617"
                strokeWidth="1.1"
              />
            </g>
          </g>
        )}

        {/* === Main Articulated Starfleet Rig Group === */}
        <g
          transform={`rotate(${bodyRot} 100 108)`}
          style={{ transition: "transform 180ms ease-out" }}
        >
          {/* === Pure-SVG Die-Cut Dual-Contrast Silhouette Rim (Zero CSS Blur Clipping) === */}
          {showAura && (
            <g pointerEvents="none">
              {/* Outer deep space obsidian rim (pops cleanly on white web pages) */}
              <g
                fill="#020617"
                stroke="#020617"
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity="0.86"
              >
                <ellipse cx="100" cy="78" rx="44" ry="37" strokeWidth="14" />
                <path d="M68 108 L132 108 L122 154 Q100 163 78 154 Z" strokeWidth="14" />
                <path d="M56 108 L26 94 L32 128 L64 134 Z" strokeWidth="12" />
                <path d="M144 108 L174 94 L168 128 L136 134 Z" strokeWidth="12" />
              </g>
              {/* Inner crisp holographic silver-white rim (pops cleanly on dark IDEs) */}
              <g
                fill="#F8FAFC"
                stroke="#F8FAFC"
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity="0.92"
              >
                <ellipse cx="100" cy="78" rx="44" ry="37" strokeWidth="8.5" />
                <path d="M68 108 L132 108 L122 154 Q100 163 78 154 Z" strokeWidth="8.5" />
                <path d="M56 108 L26 94 L32 128 L64 134 Z" strokeWidth="7" />
                <path d="M144 108 L174 94 L168 128 L136 134 Z" strokeWidth="7" />
              </g>
            </g>
          )}

          {/* === Articulated Twin Starfighter Wing Stabilizers (Back Layer) === */}
          <g
            transform={`translate(${backTx} ${backTy})`}
            style={{ transition: "transform 180ms ease-out" }}
          >
            {/* Left Swept Wing-Pod */}
            <g className={animated ? (wingFlaring ? "sf-wing-flare-l" : "sf-wing-l") : ""}>
              <path
                d="M66 112 L24 94 L20 112 L34 128 L68 134 Z"
                fill={`url(#${ids.armor})`}
                stroke="#0F172A"
                strokeWidth="2.8"
                strokeLinejoin="round"
              />
              <path
                d="M58 115 L29 103 L35 121 L60 126 Z"
                fill={`url(#${ids.armorDark})`}
              />
              {/* Energy stripe on wing */}
              <path
                d="M32 108 L55 117"
                stroke={energyPrimary}
                strokeWidth="3"
                strokeLinecap="round"
              />
              {/* Wingtip nav beacon */}
              <circle cx="24" cy="100" r="3" fill={energyGlow} stroke="#0F172A" strokeWidth="1.2" />
            </g>

            {/* Right Swept Wing-Pod */}
            <g className={animated ? (wingFlaring ? "sf-wing-flare-r" : "sf-wing-r") : ""}>
              <path
                d="M134 112 L176 94 L180 112 L166 128 L132 134 Z"
                fill={`url(#${ids.armor})`}
                stroke="#0F172A"
                strokeWidth="2.8"
                strokeLinejoin="round"
              />
              <path
                d="M142 115 L171 103 L165 121 L140 126 Z"
                fill={`url(#${ids.armorDark})`}
              />
              <path
                d="M168 108 L145 117"
                stroke={energyPrimary}
                strokeWidth="3"
                strokeLinecap="round"
              />
              <circle cx="176" cy="100" r="3" fill={energyGlow} stroke="#0F172A" strokeWidth="1.2" />
            </g>
          </g>

          {/* === Twin Ion Thruster Nozzles & Animated Plasma Plumes === */}
          <g>
            {/* Left & Right thruster bells */}
            <path
              d="M78 151 L72 162 L88 162 L86 151 Z"
              fill={`url(#${ids.armorDark})`}
              stroke="#0F172A"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            <path
              d="M114 151 L112 162 L128 162 L122 151 Z"
              fill={`url(#${ids.armorDark})`}
              stroke="#0F172A"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            {/* Animated Plasma Thruster Plumes */}
            {!isOffline && (
              <>
                <g className={animated ? "sf-thruster" : ""}>
                  <path
                    d={
                      isBoost
                        ? "M74 162 Q80 198 86 162 Z"
                        : "M75 162 Q80 183 85 162 Z"
                    }
                    fill={`url(#${ids.thruster})`}
                  />
                  <path
                    d={
                      isBoost
                        ? "M77 162 Q80 184 83 162 Z"
                        : "M78 162 Q80 174 82 162 Z"
                    }
                    fill="#FFFFFF"
                    opacity="0.9"
                  />
                </g>
                <g className={animated ? "sf-thruster" : ""}>
                  <path
                    d={
                      isBoost
                        ? "M114 162 Q120 198 126 162 Z"
                        : "M115 162 Q120 183 125 162 Z"
                    }
                    fill={`url(#${ids.thruster})`}
                  />
                  <path
                    d={
                      isBoost
                        ? "M117 162 Q120 184 123 162 Z"
                        : "M118 162 Q120 174 122 162 Z"
                    }
                    fill="#FFFFFF"
                    opacity="0.9"
                  />
                </g>
              </>
            )}
          </g>

          {/* === Armored Starfleet Torso & Arc-Reactor Token Core === */}
          <g>
            {/* Main chassis */}
            <path
              d="M68 109 C68 105, 132 105, 132 109 L124 152 Q100 162 76 152 Z"
              fill={`url(#${ids.armor})`}
              stroke="#0F172A"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            {/* Chest dark tactical breastplate */}
            <path
              d="M77 115 L123 115 L118 145 Q100 152 82 145 Z"
              fill={`url(#${ids.armorDark})`}
              stroke="#0F172A"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            {/* Shoulder collar trim */}
            <path
              d="M72 111 Q100 118 128 111"
              fill="none"
              stroke={energyPrimary}
              strokeWidth="2.8"
              strokeLinecap="round"
            />
            {/* Chest Arc-Reactor Core */}
            <g className={animated ? "sf-reactor" : ""}>
              <polygon
                points="100,119 111,125 111,137 100,143 89,137 89,125"
                fill="#020617"
                stroke={energyPrimary}
                strokeWidth="2.2"
              />
              <polygon
                points="100,123 107,127 107,135 100,139 93,135 93,127"
                fill={`url(#${ids.accent})`}
              />
              {/* Starfleet Delta Chevron Emblem inside core */}
              <path
                d="M100 125.5 L104.2 135.2 L100 132.8 L95.8 135.2 Z"
                fill="#FFFFFF"
              />
            </g>
            {/* Status telemetry micro-bars */}
            <rect x="78" y="147" width="12" height="2.6" rx="1.3" fill={energyPrimary} opacity="0.85" />
            <rect x="110" y="147" width="12" height="2.6" rx="1.3" fill={energyPrimary} opacity="0.85" />
          </g>

          {/* === Articulated Floating Magnetic Arms === */}
          {/* Left Floating Arm */}
          <g className={animated ? "sf-arm-l" : ""}>
            <path
              d="M62 116 C52 122, 50 136, 58 143 C64 147, 70 141, 69 132 C68 125, 67 119, 62 116 Z"
              fill={`url(#${ids.armor})`}
              stroke="#0F172A"
              strokeWidth="2.6"
              strokeLinejoin="round"
            />
            <circle cx="59" cy="134" r="3.2" fill={energyPrimary} stroke="#0F172A" strokeWidth="1.2" />
            {/* Projected mini holo-pad during scan */}
            {isScan && (
              <g opacity="0.92">
                <rect
                  x="30"
                  y="118"
                  width="24"
                  height="16"
                  rx="3"
                  fill="#082F49"
                  stroke={energyPrimary}
                  strokeWidth="1.6"
                />
                <path d="M34 123 H48 M34 127 H44 M34 131 H50" stroke={energyGlow} strokeWidth="1.4" strokeLinecap="round" />
              </g>
            )}
          </g>

          {/* Right Floating Arm (Salutes / Waves enthusiastically!) */}
          <g className={animated ? (isWave || isCelebrate ? "sf-arm-salute" : "sf-arm-r") : ""}>
            <path
              d="M138 116 C148 122, 150 136, 142 143 C136 147, 130 141, 131 132 C132 125, 133 119, 138 116 Z"
              fill={`url(#${ids.armor})`}
              stroke="#0F172A"
              strokeWidth="2.6"
              strokeLinejoin="round"
            />
            <circle cx="141" cy="134" r="3.2" fill={energyPrimary} stroke="#0F172A" strokeWidth="1.2" />
          </g>

          {/* === Articulated Starfleet Helmet & Panoramic OLED Visor (2.5D Parallax Head) === */}
          <g
            transform={`translate(${headTx} ${headTy}) rotate(${headRot} 100 78)`}
            style={{ transition: "transform 140ms ease-out" }}
          >
            {/* Twin Springy Comms Fins / Tactical Ears */}
            <g className={animated ? "sf-fin-l" : ""}>
              <path
                d="M62 56 L48 30 L58 34 L72 48 Z"
                fill={`url(#${ids.armor})`}
                stroke="#0F172A"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              <circle cx="51" cy="31" r="3.6" fill={energyGlow} stroke="#0F172A" strokeWidth="1.5" />
            </g>
            <g className={animated ? "sf-fin-r" : ""}>
              <path
                d="M138 56 L152 30 L142 34 L128 48 Z"
                fill={`url(#${ids.armor})`}
                stroke="#0F172A"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              <circle cx="149" cy="31" r="3.6" fill={energyGlow} stroke="#0F172A" strokeWidth="1.5" />
            </g>

            {/* Top Command Crest Antenna */}
            <path
              d="M93 42 L100 28 L107 42 Z"
              fill={`url(#${ids.accent})`}
              stroke="#0F172A"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />

            {/* Sleek Helmet Outer Shell */}
            <path
              d="M54 80 C53 50, 72 39, 100 39 C128 39, 147 50, 146 80 C145 103, 128 113, 100 113 C72 113, 55 103, 54 80 Z"
              fill={`url(#${ids.armor})`}
              stroke="#0F172A"
              strokeWidth="3.2"
              strokeLinejoin="round"
            />
            {/* Forehead titanium panel seam */}
            <path
              d="M78 44 Q100 50 122 44"
              fill="none"
              stroke="#64748B"
              strokeWidth="2"
              strokeLinecap="round"
            />
            {/* Side Audio / Sensor Pods */}
            <rect x="48" y="69" width="8" height="22" rx="4" fill={`url(#${ids.armorDark})`} stroke="#0F172A" strokeWidth="2.2" />
            <rect x="144" y="69" width="8" height="22" rx="4" fill={`url(#${ids.armorDark})`} stroke="#0F172A" strokeWidth="2.2" />
            <circle cx="52" cy="80" r="2.2" fill={energyPrimary} />
            <circle cx="148" cy="80" r="2.2" fill={energyPrimary} />

            {/* Curved Panoramic Black-Glass OLED Visor */}
            <path
              d="M62 79 C62 60, 77 54, 100 54 C123 54, 138 60, 138 79 C138 96, 124 104, 100 104 C76 104, 62 96, 62 79 Z"
              fill={`url(#${ids.visor})`}
              stroke="#0F172A"
              strokeWidth="2.8"
            />
            {/* Subtle glowing visor rim */}
            <path
              d="M65 79 C65 62, 78 57, 100 57 C122 57, 135 62, 135 79"
              fill="none"
              stroke={energyPrimary}
              strokeWidth="1.4"
              opacity="0.55"
            />
            {/* Glass specular reflection streak */}
            <path
              d="M71 64 Q85 59 99 61"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.6"
              strokeLinecap="round"
              opacity="0.24"
            />

            {/* === Dynamic Expressive OLED Optics (Cursor LookAt + Natural Blink + Moods + Actions) === */}
            <g
              transform={`translate(${eyeTx} ${eyeTy})`}
              style={{ transition: "transform 110ms ease-out" }}
            >
              {isOffline ? (
                /* Offline standby wave */
                <g>
                  <path
                    d="M72 80 Q82 86 92 80 M108 80 Q118 86 128 80"
                    fill="none"
                    stroke="#94A3B8"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M91 93 H109"
                    stroke="#64748B"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeDasharray="3 3"
                  />
                  <text
                    x="146"
                    y="56"
                    fill="#E2E8F0"
                    stroke="#020617"
                    strokeWidth="3"
                    paintOrder="stroke"
                    fontSize="13"
                    fontWeight="800"
                    fontFamily="system-ui, sans-serif"
                  >
                    z
                  </text>
                  <text
                    x="156"
                    y="44"
                    fill="#F8FAFC"
                    stroke="#020617"
                    strokeWidth="3.4"
                    paintOrder="stroke"
                    fontSize="17"
                    fontWeight="800"
                    fontFamily="system-ui, sans-serif"
                  >
                    Z
                  </text>
                </g>
              ) : isAlert ? (
                /* Tactical Red Alert > < Visor */
                <g>
                  <path
                    d="M72 72 L87 79 L72 86"
                    fill="none"
                    stroke="#FB7185"
                    strokeWidth="4.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M128 72 L113 79 L128 86"
                    fill="none"
                    stroke="#FB7185"
                    strokeWidth="4.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Warning waveform */}
                  <path
                    d="M86 94 L92 90 L97 96 L103 90 L108 96 L114 92"
                    fill="none"
                    stroke="#FBBF24"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              ) : isCelebrate || isSpin ? (
                /* Starry Joyful ★ ★ Visor */
                <g>
                  <path
                    d="M80 68 L82.8 75.2 L90 78 L82.8 80.8 L80 88 L77.2 80.8 L70 78 L77.2 75.2 Z"
                    fill="#FDE047"
                  />
                  <path
                    d="M120 68 L122.8 75.2 L130 78 L122.8 80.8 L120 88 L117.2 80.8 L110 78 L117.2 75.2 Z"
                    fill="#34D399"
                  />
                  <path
                    d="M90 92 Q100 100 110 92"
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="3"
                    strokeLinecap="round"
                  />
                </g>
              ) : isPoke ? (
                /* Surprised cute O_O Visor on poke */
                <g>
                  <circle cx="81" cy="79" r="9" fill="none" stroke="#38BDF8" strokeWidth="3.5" />
                  <circle cx="81" cy="79" r="3.5" fill="#FFFFFF" />
                  <circle cx="119" cy="79" r="9" fill="none" stroke="#38BDF8" strokeWidth="3.5" />
                  <circle cx="119" cy="79" r="3.5" fill="#FFFFFF" />
                  <circle cx="100" cy="94" r="3.6" fill="#22D3EE" />
                </g>
              ) : isWave ? (
                /* Friendly Wink ^ O Visor during Starfleet salute */
                <g>
                  <path
                    d="M72 81 Q81 70 90 81"
                    fill="none"
                    stroke="#22D3EE"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                  <rect x="112" y="70" width="14" height="18" rx="7" fill="#22D3EE" />
                  <circle cx="121" cy="75" r="3" fill="#FFFFFF" />
                  <path
                    d="M91 93 Q100 99 109 93"
                    fill="none"
                    stroke="#67E8F9"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                  />
                </g>
              ) : isSleepy ? (
                /* Half-lidded Amber Low-Power Optics */
                <g>
                  <rect x="73" y="77" width="16" height="9" rx="4.5" fill="#FBBF24" />
                  <rect x="111" y="77" width="16" height="9" rx="4.5" fill="#FBBF24" />
                  <path d="M71 75 L91 78" stroke="#020617" strokeWidth="3.5" strokeLinecap="round" />
                  <path d="M129 75 L109 78" stroke="#020617" strokeWidth="3.5" strokeLinecap="round" />
                  <path d="M93 94 Q100 91 107 94" fill="none" stroke="#F59E0B" strokeWidth="2.4" strokeLinecap="round" />
                </g>
              ) : isBlinking ? (
                /* Natural Smooth Blink Frame */
                <g>
                  <path
                    d="M72 79 Q81 84 90 79 M110 79 Q119 84 128 79"
                    fill="none"
                    stroke={energyPrimary}
                    strokeWidth="3.6"
                    strokeLinecap="round"
                  />
                  <path
                    d="M92 93 Q100 98 108 93"
                    fill="none"
                    stroke={energyPrimary}
                    strokeWidth="2.6"
                    strokeLinecap="round"
                  />
                </g>
              ) : (
                /* Default Expressive Glowing Pill Optics + Holographic Cheek Blush */
                <g>
                  <rect x="74" y="69" width="14" height="20" rx="7" fill={energyPrimary} />
                  <rect x="112" y="69" width="14" height="20" rx="7" fill={energyPrimary} />
                  {/* Bright inner specular glint */}
                  <circle cx="83" cy="74.5" r="3" fill="#FFFFFF" />
                  <circle cx="121" cy="74.5" r="3" fill="#FFFFFF" />
                  <circle cx="78" cy="84" r="1.5" fill="#A5F3FC" />
                  <circle cx="116" cy="84" r="1.5" fill="#A5F3FC" />
                  {/* Subtle digital blush dots */}
                  <rect x="67" y="88" width="6" height="2.6" rx="1.3" fill="#F472B6" opacity="0.6" />
                  <rect x="127" y="88" width="6" height="2.6" rx="1.3" fill="#F472B6" opacity="0.6" />
                  {/* Crisp glowing voice-wave smile */}
                  <path
                    d={isCharge ? "M91 92 Q100 99 109 92" : "M92 93 Q100 98 108 93"}
                    fill="none"
                    stroke="#67E8F9"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                  />
                </g>
              )}
            </g>

            {/* === Holographic Radar Laser Cone (Active during `scan`) === */}
            {isScan && (
              <g className={animated ? "sf-radar-sweep" : ""} pointerEvents="none">
                <path
                  d="M100 84 L58 172 Q100 184 142 172 Z"
                  fill={`url(#${ids.radar})`}
                />
                <path
                  d="M72 152 Q100 162 128 152"
                  fill="none"
                  stroke={energyGlow}
                  strokeWidth="1.8"
                  strokeDasharray="4 4"
                />
              </g>
            )}
          </g>

          {/* === Rising Energy Shards during `charge` or `boost` === */}
          {(isCharge || isBoost) && (
            <g pointerEvents="none">
              <circle cx="52" cy="144" r="3.5" fill={energyGlow} stroke="#020617" strokeWidth="1.2" className="sf-particle" />
              <circle cx="148" cy="140" r="4" fill={energyPrimary} stroke="#020617" strokeWidth="1.2" className="sf-particle" />
              <path
                d="M100 106 L102 111 L107 113 L102 115 L100 120 L98 115 L93 113 L98 111 Z"
                fill="#FDE047"
                stroke="#020617"
                strokeWidth="1.2"
                className="sf-particle"
              />
            </g>
          )}

          {/* === Deployable Hexagonal Holographic Shield (Active during `shield_alert` / `alert`) === */}
          {isAlert && (
            <g className={animated ? "sf-shield" : ""} pointerEvents="none">
              <polygon
                points="100,20 172,62 172,144 100,186 28,144 28,62"
                fill={`url(#${ids.shield})`}
                stroke="#FB7185"
                strokeWidth="2.4"
                strokeDasharray="12 6"
              />
              {/* Tactical exclamation badge */}
              <circle cx="152" cy="48" r="10" fill="#E11D48" stroke="#020617" strokeWidth="2.2" />
              <path d="M152 43 V49" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
              <circle cx="152" cy="53" r="1.4" fill="#FFFFFF" />
            </g>
          )}
        </g>
      </svg>
    </div>
  );
};
