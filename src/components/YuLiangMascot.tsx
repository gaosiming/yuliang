import React, { useId } from "react";
import type { PetMood } from "../types";

interface YuLiangMascotProps {
  mood: PetMood;
  sizeClass?: string;
  showAura?: boolean;
  animated?: boolean;
}

/**
 * 余粮 (YuLiang) 原创 2D 守护形象 —— 「粮宝 (LiangBao)」囤 Token 小仓鼠
 *
 * 设计巧思：
 * - 仓鼠天性爱囤“余粮”：鼓鼓的腮帮子 + 怀抱「粮」字小饭碗，贴合「余粮 / 余额」主题
 * - 头顶「发光 AI 稻穗天线」+ 额头随性架着的圆框小护目镜，点题「大模型 / Token」又俏皮不严肃
 * - 6 种情绪动态联动饭碗满度：充裕满碗金光、偏低剩半碗、断粮倒扣空碗、重置撒花满溢、离线抱碗打盹
 */
export const YuLiangMascot: React.FC<YuLiangMascotProps> = ({
  mood,
  sizeClass = "w-36 h-36",
  showAura = true,
  animated = true,
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const ids = {
    fur: `ylFur-${uid}`,
    cream: `ylCream-${uid}`,
    gold: `ylGold-${uid}`,
    bowl: `ylBowl-${uid}`,
    lens: `ylLens-${uid}`,
    spark: `ylSpark-${uid}`,
    aura: `ylAura-${uid}`,
    shadow: `ylShadow-${uid}`,
  };

  // Pure SVG radial-gradient aura colors (fades mathematically to stopOpacity=0 before viewBox edge,
  // avoiding macOS WKWebView CSS filter:blur() / drop-shadow() rectangular layer clipping artifacts)
  const [auraInner, auraMid, auraOuter] =
    mood === "alert"
      ? ["#FB7185", "#F59E0B", "#F97316"]
      : mood === "sleepy"
      ? ["#FBBF24", "#FDE047", "#818CF8"]
      : mood === "celebrate"
      ? ["#FDE047", "#34D399", "#38BDF8"]
      : mood === "offline"
      ? ["#94A3B8", "#818CF8", "#64748B"]
      : ["#FDE68A", "#FBBF24", "#38BDF8"];

  const animClass = !animated
    ? ""
    : mood === "celebrate"
    ? "animate-pet-bounce"
    : mood === "alert"
    ? "animate-pet-sway"
    : "animate-pet-float";

  const isAlert = mood === "alert";
  const isSleepy = mood === "sleepy";
  const isCelebrate = mood === "celebrate";
  const isOffline = mood === "offline";
  const isHappy = mood === "happy" || mood === "normal";

  // When aura is enabled, expand viewBox evenly so the entire 360° halo fades to 0% opacity
  // strictly inside the SVG canvas with zero rectangular edge clipping and minimal top slack.
  const viewBox = showAura ? "-36 -24 272 256" : "0 0 200 200";

  return (
    <div className={`relative flex items-center justify-center overflow-visible ${animClass}`}>
      <svg
        viewBox={viewBox}
        overflow="visible"
        className={`${sizeClass} select-none`}
        aria-label="余粮 2D 守护形象 — 粮宝"
      >
        <defs>
          {/* Smooth 360° radial aura that fades completely to alpha 0 before the viewBox boundary */}
          {showAura && (
            <radialGradient id={ids.aura} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={auraInner} stopOpacity={isOffline ? 0.3 : 0.52} />
              <stop offset="42%" stopColor={auraMid} stopOpacity={isOffline ? 0.18 : 0.3} />
              <stop offset="72%" stopColor={auraOuter} stopOpacity={isOffline ? 0.06 : 0.12} />
              <stop offset="100%" stopColor={auraOuter} stopOpacity="0" />
            </radialGradient>
          )}
          {/* Soft ground contact shadow (replaces CSS drop-shadow to prevent rectangular box artifacts) */}
          <radialGradient id={ids.shadow} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#0F172A" stopOpacity="0.42" />
            <stop offset="65%" stopColor="#0F172A" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#0F172A" stopOpacity="0" />
          </radialGradient>
          {/* Warm honey-caramel hamster fur */}
          <linearGradient id={ids.fur} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FCD38D" />
            <stop offset="55%" stopColor="#F3AE5B" />
            <stop offset="100%" stopColor="#E18D3C" />
          </linearGradient>
          {/* Cream belly & puffy cheeks */}
          <linearGradient id={ids.cream} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFFBF0" />
            <stop offset="100%" stopColor="#FDECC8" />
          </linearGradient>
          {/* Golden grain / token glow */}
          <linearGradient id={ids.gold} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FEF08A" />
            <stop offset="55%" stopColor="#FBBF24" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
          {/* Ceramic bowl gradient */}
          <linearGradient id={ids.bowl} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="70%" stopColor="#F1F5F9" />
            <stop offset="100%" stopColor="#CBD5E1" />
          </linearGradient>
          {/* AI Goggle lens */}
          <linearGradient id={ids.lens} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#67E8F9" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#6366F1" stopOpacity="0.85" />
          </linearGradient>
          {/* AI Spark */}
          <linearGradient id={ids.spark} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FEF08A" />
            <stop offset="100%" stopColor="#38BDF8" />
          </linearGradient>
        </defs>

        {/* === Full Unclipped Circular Aura Behind LiangBao === */}
        {showAura && <circle cx="100" cy="104" r="124" fill={`url(#${ids.aura})`} />}

        {/* === Soft Contact Shadow Under Feet === */}
        {showAura && <ellipse cx="100" cy="182" rx="58" ry="12" fill={`url(#${ids.shadow})`} />}

        {/* === Pure-SVG Die-Cut Dual-Contrast Sticker Rim (Separates mascot cleanly over both white pages and dark IDEs without CSS filter clipping) === */}
        {showAura && (
          <g pointerEvents="none">
            {/* Layer 1: Outer deep obsidian contrast rim (carves silhouette cleanly on bright white pages & text) */}
            <g
              fill="#090E1A"
              stroke="#090E1A"
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity="0.82"
            >
              <path d="M100 44 Q98 28 107 20" fill="none" strokeWidth="14" />
              <ellipse cx="97" cy="31" rx="5.5" ry="2.6" transform="rotate(-32 97 31)" strokeWidth="11" />
              <ellipse cx="106" cy="30" rx="5.5" ry="2.6" transform="rotate(28 106 30)" strokeWidth="11" />
              {isAlert ? (
                <circle cx="109" cy="17" r="9" strokeWidth="12" />
              ) : (
                <path
                  d="M108 9 L110.8 15.2 L117 18 L110.8 20.8 L108 27 L105.2 20.8 L99 18 L105.2 15.2 Z"
                  strokeWidth="11"
                />
              )}
              <circle cx="56" cy="58" r="17" strokeWidth="15" />
              <circle cx="144" cy="58" r="17" strokeWidth="15" />
              <path
                d="M44 114 C40 76, 62 44, 100 44 C138 44, 160 76, 156 114 C161 142, 146 172, 100 172 C54 172, 39 142, 44 114 Z"
                strokeWidth="16"
              />
              <ellipse cx="76" cy="171" rx="11" ry="6.5" strokeWidth="14" />
              <ellipse cx="124" cy="171" rx="11" ry="6.5" strokeWidth="14" />
            </g>

            {/* Layer 2: Inner crisp warm-white vinyl sticker border (pops cleanly on dark IDEs & terminal code) */}
            <g
              fill="#FFFDF7"
              stroke="#FFFDF7"
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity="0.98"
            >
              <path d="M100 44 Q98 28 107 20" fill="none" strokeWidth="9.5" />
              <ellipse cx="97" cy="31" rx="5.5" ry="2.6" transform="rotate(-32 97 31)" strokeWidth="7" />
              <ellipse cx="106" cy="30" rx="5.5" ry="2.6" transform="rotate(28 106 30)" strokeWidth="7" />
              {isAlert ? (
                <circle cx="109" cy="17" r="9" strokeWidth="7.5" />
              ) : (
                <path
                  d="M108 9 L110.8 15.2 L117 18 L110.8 20.8 L108 27 L105.2 20.8 L99 18 L105.2 15.2 Z"
                  strokeWidth="7"
                />
              )}
              <circle cx="56" cy="58" r="17" strokeWidth="10" />
              <circle cx="144" cy="58" r="17" strokeWidth="10" />
              <path
                d="M44 114 C40 76, 62 44, 100 44 C138 44, 160 76, 156 114 C161 142, 146 172, 100 172 C54 172, 39 142, 44 114 Z"
                strokeWidth="10.5"
              />
              <ellipse cx="76" cy="171" rx="11" ry="6.5" strokeWidth="9" />
              <ellipse cx="124" cy="171" rx="11" ry="6.5" strokeWidth="9" />
            </g>
          </g>
        )}

        {/* === Top AI Wheat-Spark Antenna (大模型 + 余粮 稻穗天线) === */}
        <g>
          <path
            d="M100 44 Q98 28 107 20"
            fill="none"
            stroke="#6B3F22"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          {/* Little golden wheat leaves on antenna */}
          <ellipse
            cx="97"
            cy="31"
            rx="5.5"
            ry="2.6"
            transform="rotate(-32 97 31)"
            fill={`url(#${ids.gold})`}
            stroke="#6B3F22"
            strokeWidth="1.8"
          />
          <ellipse
            cx="106"
            cy="30"
            rx="5.5"
            ry="2.6"
            transform="rotate(28 106 30)"
            fill={`url(#${ids.gold})`}
            stroke="#6B3F22"
            strokeWidth="1.8"
          />
          {/* Top 4-point AI Token Star OR Alert Exclamation */}
          {isAlert ? (
            <g>
              <circle cx="109" cy="17" r="9" fill="#FB7185" stroke="#6B3F22" strokeWidth="2.2" />
              <path d="M109 12 V18" stroke="#FFF" strokeWidth="2.6" strokeLinecap="round" />
              <circle cx="109" cy="21.5" r="1.4" fill="#FFF" />
            </g>
          ) : (
            <path
              d="M108 9 L110.8 15.2 L117 18 L110.8 20.8 L108 27 L105.2 20.8 L99 18 L105.2 15.2 Z"
              fill={isOffline ? "#94A3B8" : `url(#${ids.spark})`}
              stroke="#6B3F22"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          )}
        </g>

        {/* === Round Fluffy Hamster Ears === */}
        <g>
          <circle cx="56" cy="58" r="17" fill={`url(#${ids.fur})`} stroke="#6B3F22" strokeWidth="3.2" />
          <circle cx="57" cy="59" r="9.5" fill="#FDA4AF" />
          <circle cx="144" cy="58" r="17" fill={`url(#${ids.fur})`} stroke="#6B3F22" strokeWidth="3.2" />
          <circle cx="143" cy="59" r="9.5" fill="#FDA4AF" />
        </g>

        {/* === Plump Pear-Shaped Hamster Body === */}
        <path
          d="M44 114
             C40 76, 62 44, 100 44
             C138 44, 160 76, 156 114
             C161 142, 146 172, 100 172
             C54 172, 39 142, 44 114 Z"
          fill={`url(#${ids.fur})`}
          stroke="#6B3F22"
          strokeWidth="3.4"
          strokeLinejoin="round"
        />

        {/* Soft Cream Face & Belly Patch (Chubby Cheeks!) */}
        <path
          d="M54 112
             C54 90, 74 82, 100 82
             C126 82, 146 90, 146 112
             C152 135, 138 166, 100 166
             C62 166, 48 135, 54 112 Z"
          fill={`url(#${ids.cream})`}
        />
        {/* Extra Puffed Cheek Bulges (塞满余粮的胖脸颊!) */}
        <ellipse
          cx="58"
          cy="112"
          rx={isHappy || isCelebrate ? 16 : 13}
          ry={isHappy || isCelebrate ? 12 : 10}
          fill={`url(#${ids.cream})`}
        />
        <ellipse
          cx="142"
          cy="112"
          rx={isHappy || isCelebrate ? 16 : 13}
          ry={isHappy || isCelebrate ? 12 : 10}
          fill={`url(#${ids.cream})`}
        />

        {/* Cute Forehead Stripe */}
        <path
          d="M94 46 C96 58, 104 58, 106 46"
          fill="#D97706"
          opacity="0.4"
        />

        {/* === Playful Pushed-Up AI Cyber Goggles (俏皮额头小护目镜) === */}
        <g transform="translate(0, -1)">
          {/* Strap */}
          <path
            d="M57 65 Q100 54 143 65"
            fill="none"
            stroke="#4338CA"
            strokeWidth="5"
            strokeLinecap="round"
          />
          {/* Left Goggle */}
          <ellipse
            cx="81"
            cy="62"
            rx="14"
            ry="10"
            fill={`url(#${ids.lens})`}
            stroke="#4338CA"
            strokeWidth="3"
          />
          <path
            d="M73 58 Q79 55 85 57"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinecap="round"
            opacity="0.85"
          />
          {/* Bridge */}
          <path d="M95 62 H105" stroke="#4338CA" strokeWidth="3.5" strokeLinecap="round" />
          {/* Right Goggle */}
          <ellipse
            cx="119"
            cy="62"
            rx="14"
            ry="10"
            fill={`url(#${ids.lens})`}
            stroke="#4338CA"
            strokeWidth="3"
          />
          <path
            d="M111 58 Q117 55 123 57"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinecap="round"
            opacity="0.85"
          />
        </g>

        {/* === Rosy Cheek Blush === */}
        <ellipse cx="62" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72" />
        <ellipse cx="138" cy="112" rx="9" ry="5.5" fill="#FDA4AF" opacity="0.72" />
        {/* Tiny happy cheek lines */}
        <path d="M58 111 L61 114 M64 111 L67 114" stroke="#FB7185" strokeWidth="1.3" strokeLinecap="round" opacity="0.6" />
        <path d="M133 111 L136 114 M139 111 L142 114" stroke="#FB7185" strokeWidth="1.3" strokeLinecap="round" opacity="0.6" />

        {/* === Facial Expressions by Mood === */}
        {isHappy && (
          <g>
            {/* Big sparkling cute eyes */}
            <circle cx="78" cy="96" r="8.2" fill="#3B2314" />
            <circle cx="122" cy="96" r="8.2" fill="#3B2314" />
            <circle cx="80.5" cy="93.2" r="3" fill="#FFFFFF" />
            <circle cx="124.5" cy="93.2" r="3" fill="#FFFFFF" />
            <circle cx="75.5" cy="99" r="1.4" fill="#FDE047" />
            <circle cx="119.5" cy="99" r="1.4" fill="#FDE047" />
            {/* Tiny pink nose + :3 smile */}
            <ellipse cx="100" cy="103" rx="3.4" ry="2.4" fill="#FB7185" />
            <path
              d="M91 108 Q95.5 113 100 108 Q104.5 113 109 108"
              fill="none"
              stroke="#6B3F22"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        )}

        {isCelebrate && (
          <g>
            {/* Joyful crescent eyes */}
            <path
              d="M69 97 Q78 86 87 97"
              fill="none"
              stroke="#3B2314"
              strokeWidth="3.8"
              strokeLinecap="round"
            />
            <path
              d="M113 97 Q122 86 131 97"
              fill="none"
              stroke="#3B2314"
              strokeWidth="3.8"
              strokeLinecap="round"
            />
            {/* Big laughing open mouth */}
            <ellipse cx="100" cy="101" rx="3.2" ry="2.2" fill="#FB7185" />
            <path
              d="M90 105 Q100 120 110 105 Z"
              fill="#FB7185"
              stroke="#6B3F22"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            <path d="M95 112 Q100 116 105 112" fill="#FDA4AF" />
          </g>
        )}

        {isSleepy && (
          <g>
            {/* Worried / droopy low-quota eyes */}
            <circle cx="78" cy="98" r="6.8" fill="#3B2314" />
            <circle cx="122" cy="98" r="6.8" fill="#3B2314" />
            <circle cx="79.5" cy="96" r="2.2" fill="#FFFFFF" />
            <circle cx="123.5" cy="96" r="2.2" fill="#FFFFFF" />
            {/* Worried eyebrows */}
            <path d="M68 89 Q76 86 84 91" fill="none" stroke="#6B3F22" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M132 89 Q124 86 116 91" fill="none" stroke="#6B3F22" strokeWidth="2.4" strokeLinecap="round" />
            {/* Anime sweat drop */}
            <path
              d="M148 77 Q154 86 148 91 Q142 86 148 77 Z"
              fill="#38BDF8"
              stroke="#0284C7"
              strokeWidth="1.5"
            />
            <ellipse cx="100" cy="104" rx="3.2" ry="2.2" fill="#FB7185" />
            <path
              d="M94 111 Q100 107 106 111"
              fill="none"
              stroke="#6B3F22"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          </g>
        )}

        {isAlert && (
          <g>
            {/* Hilarious shocked O_O eyes with spiral gleam */}
            <circle cx="78" cy="96" r="9.5" fill="#FFFFFF" stroke="#6B3F22" strokeWidth="2.6" />
            <circle cx="122" cy="96" r="9.5" fill="#FFFFFF" stroke="#6B3F22" strokeWidth="2.6" />
            <circle cx="78" cy="96" r="3.6" fill="#3B2314" />
            <circle cx="122" cy="96" r="3.6" fill="#3B2314" />
            {/* Wavy panicked mouth */}
            <ellipse cx="100" cy="103" rx="3" ry="2" fill="#FB7185" />
            <path
              d="M89 112 Q93 107 97 112 Q101 116 105 112 Q108 108 111 112"
              fill="none"
              stroke="#6B3F22"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
            {/* Double sweat drops */}
            <path d="M44 82 Q48 89 44 93 Q40 89 44 82 Z" fill="#38BDF8" />
            <path d="M156 80 Q160 87 156 91 Q152 87 156 80 Z" fill="#38BDF8" />
          </g>
        )}

        {isOffline && (
          <g>
            {/* Peaceful closed sleeping eyes */}
            <path
              d="M69 97 Q78 104 87 97"
              fill="none"
              stroke="#6B3F22"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <path
              d="M113 97 Q122 104 131 97"
              fill="none"
              stroke="#6B3F22"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <ellipse cx="100" cy="104" rx="3" ry="2" fill="#F472B6" opacity="0.8" />
            <circle cx="100" cy="111" r="2.8" fill="#FDA4AF" stroke="#6B3F22" strokeWidth="1.8" />
            {/* Floating Zzz */}
            <text
              x="146"
              y="72"
              fill="#E2E8F0"
              stroke="#0F172A"
              strokeWidth="3"
              paintOrder="stroke"
              strokeLinejoin="round"
              fontSize="14"
              fontWeight="800"
              fontFamily="system-ui, sans-serif"
            >
              z
            </text>
            <text
              x="156"
              y="60"
              fill="#F8FAFC"
              stroke="#0F172A"
              strokeWidth="3.5"
              paintOrder="stroke"
              strokeLinejoin="round"
              fontSize="18"
              fontWeight="800"
              fontFamily="system-ui, sans-serif"
            >
              Z
            </text>
          </g>
        )}

        {/* === The Golden 「余粮碗」 (Token / Balance Rice Bowl) === */}
        {isAlert ? (
          /* Alert Mood: Hilariously tipped UPSIDE-DOWN empty bowl! */
          <g transform="translate(0, 4)">
            <path
              d="M66 154 C68 128, 132 128, 134 154 Z"
              fill={`url(#${ids.bowl})`}
              stroke="#6B3F22"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            <ellipse cx="100" cy="154" rx="34" ry="6" fill="#CBD5E1" stroke="#6B3F22" strokeWidth="2.6" />
            {/* Base ring on top because it's upside down */}
            <rect x="87" y="128" width="26" height="5" rx="2.5" fill="#F59E0B" stroke="#6B3F22" strokeWidth="2" />
            {/* One lonely crumb falling out */}
            <ellipse cx="98" cy="166" rx="3.2" ry="2" fill="#FBBF24" stroke="#6B3F22" strokeWidth="1.2" />
            <ellipse cx="108" cy="172" rx="2.4" ry="1.6" fill="#FEF08A" stroke="#6B3F22" strokeWidth="1.1" />
          </g>
        ) : (
          <g>
            {/* Glowing Grain / Token Mound inside bowl */}
            {(isHappy || isCelebrate || isOffline) && (
              <g>
                <path
                  d={
                    isCelebrate
                      ? "M69 138 Q82 114 100 116 Q118 114 131 138 Z"
                      : "M70 138 Q84 120 100 122 Q116 120 130 138 Z"
                  }
                  fill={`url(#${ids.gold})`}
                  stroke="#6B3F22"
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                />
                {/* Little glistening grain rice/token highlights */}
                <ellipse cx="88" cy="130" rx="4" ry="2.2" transform="rotate(-18 88 130)" fill="#FFFBEB" />
                <ellipse cx="102" cy="127" rx="4.5" ry="2.3" transform="rotate(8 102 127)" fill="#FFFBEB" />
                <ellipse cx="114" cy="131" rx="3.8" ry="2" transform="rotate(22 114 131)" fill="#FFFBEB" />
                {/* Cute golden Token Coin peeking out of the grain! */}
                {!isOffline && (
                  <g>
                    <circle cx="100" cy="125" r="7.5" fill="#FDE047" stroke="#B45309" strokeWidth="1.8" />
                    <path
                      d="M100 120.5 L101.4 123.6 L104.5 125 L101.4 126.4 L100 129.5 L98.6 126.4 L95.5 125 L98.6 123.6 Z"
                      fill="#B45309"
                    />
                  </g>
                )}
              </g>
            )}

            {isSleepy && (
              /* Half-empty bowl when balance is running low */
              <g>
                <path
                  d="M78 139 Q100 131 122 139 Z"
                  fill={`url(#${ids.gold})`}
                  stroke="#6B3F22"
                  strokeWidth="2"
                />
                <ellipse cx="97" cy="136" rx="3.5" ry="1.8" fill="#FFFBEB" />
              </g>
            )}

            {/* Ceramic Bowl Body */}
            <path
              d="M66 138 C68 166, 132 166, 134 138 Z"
              fill={`url(#${ids.bowl})`}
              stroke="#6B3F22"
              strokeWidth="3"
              strokeLinejoin="round"
            />
            {/* Golden Rim */}
            <path
              d="M66 138 Q100 144 134 138"
              fill="none"
              stroke="#F59E0B"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
            {/* Cute 「粮」 Emblem on Bowl */}
            <circle cx="100" cy="151" r="8.5" fill="#FEF3C7" stroke="#F59E0B" strokeWidth="1.5" />
            <text
              x="100"
              y="155"
              textAnchor="middle"
              fill="#B45309"
              fontSize="10.5"
              fontWeight="800"
              fontFamily="'PingFang SC', 'Microsoft YaHei', sans-serif"
            >
              粮
            </text>
          </g>
        )}

        {/* === Little Chubby Paws Hugging the Bowl === */}
        <ellipse
          cx="65"
          cy={isCelebrate ? 128 : 144}
          rx="11"
          ry="8.5"
          transform={isCelebrate ? "rotate(-28 65 128)" : "rotate(18 65 144)"}
          fill={`url(#${ids.fur})`}
          stroke="#6B3F22"
          strokeWidth="2.8"
        />
        <ellipse
          cx="135"
          cy={isCelebrate ? 128 : 144}
          rx="11"
          ry="8.5"
          transform={isCelebrate ? "rotate(28 135 128)" : "rotate(-18 135 144)"}
          fill={`url(#${ids.fur})`}
          stroke="#6B3F22"
          strokeWidth="2.8"
        />

        {/* === Cute Little Feet === */}
        <ellipse cx="76" cy="171" rx="11" ry="6.5" fill="#FDA4AF" stroke="#6B3F22" strokeWidth="2.6" />
        <ellipse cx="124" cy="171" rx="11" ry="6.5" fill="#FDA4AF" stroke="#6B3F22" strokeWidth="2.6" />

        {/* === Floating Celebration / Happy Sparkles === */}
        {(isHappy || isCelebrate) && (
          <g>
            <path
              d="M32 68 L34 73 L39 75 L34 77 L32 82 L30 77 L25 75 L30 73 Z"
              fill="#FDE047"
              stroke="#0F172A"
              strokeWidth="2.2"
              paintOrder="stroke"
              strokeLinejoin="round"
            />
            <path
              d="M168 74 L169.8 78 L174 79.8 L169.8 81.6 L168 85.8 L166.2 81.6 L162 79.8 L166.2 78 Z"
              fill="#38BDF8"
              stroke="#0F172A"
              strokeWidth="2.2"
              paintOrder="stroke"
              strokeLinejoin="round"
            />
            {isCelebrate && (
              <>
                <circle cx="42" cy="44" r="4" fill="#34D399" stroke="#0F172A" strokeWidth="1.6" paintOrder="stroke" />
                <circle cx="158" cy="46" r="4.5" fill="#FBBF24" stroke="#0F172A" strokeWidth="1.6" paintOrder="stroke" />
                <circle cx="170" cy="108" r="3.5" fill="#F472B6" stroke="#0F172A" strokeWidth="1.6" paintOrder="stroke" />
                <circle cx="28" cy="112" r="3.5" fill="#38BDF8" stroke="#0F172A" strokeWidth="1.6" paintOrder="stroke" />
              </>
            )}
          </g>
        )}
      </svg>
    </div>
  );
};
