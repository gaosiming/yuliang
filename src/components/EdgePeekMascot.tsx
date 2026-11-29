import React from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { BuiltInMascotId } from "./petMotion";
import type { CustomPetPackManifest, PetDockEdge, PetMood } from "../types";

interface EdgePeekMascotProps {
  edge: Exclude<PetDockEdge, "none">;
  mascot: BuiltInMascotId;
  mood: PetMood;
  customPack?: CustomPetPackManifest | null;
  unreadCount?: number;
  onMouseEnter: () => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onMouseMove: (e: React.MouseEvent) => void;
  onMouseUp: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

function moodDotClass(mood: PetMood): string {
  switch (mood) {
    case "alert":
      return "bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.9)] animate-pulse";
    case "sleepy":
      return "bg-amber-400 shadow-[0_0_7px_rgba(251,191,36,0.85)]";
    case "celebrate":
      return "bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]";
    case "offline":
      return "bg-slate-400";
    default:
      return "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)]";
  }
}

/**
 * Orientation-aware stealth-peek mascot when docked to any of the 4 screen edges.
 * Designed as an ultra-compact, zero-distraction office buddy peeking shyly over
 * the screen edge with tiny paws gripping the rim — ready to spring out happily on hover.
 */
export const EdgePeekMascot: React.FC<EdgePeekMascotProps> = ({
  edge,
  mascot,
  mood,
  customPack,
  unreadCount = 0,
  onMouseEnter,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onContextMenu,
}) => {
  // Base artwork is drawn peeking UPWARD from the bottom rim (y=72 is the screen edge).
  // Rotating cleanly aligns paws flush to any of the 4 monitor edges:
  //   bottom => 0deg   (paws grip bottom edge, peeks upward)
  //   top    => 180deg (paws grip top edge, peeks downward)
  //   right  => -90deg (paws grip right edge, peeks leftward)
  //   left   => 90deg  (paws grip left edge, peeks rightward)
  const rotationDeg =
    edge === "bottom" ? 0 : edge === "top" ? 180 : edge === "right" ? -90 : 90;

  const isSide = edge === "left" || edge === "right";

  const alignClass =
    edge === "right"
      ? "items-center justify-end"
      : edge === "left"
      ? "items-center justify-start"
      : edge === "top"
      ? "items-start justify-center"
      : "items-end justify-center";

  // Subtle status indicator dot anchored near the screen rim
  const dotPosClass =
    edge === "right"
      ? "right-1.5 top-2"
      : edge === "left"
      ? "left-1.5 top-2"
      : edge === "top"
      ? "top-1.5 right-3"
      : "bottom-1.5 right-3";

  const customImgSrc = customPack?.states?.idle ? convertFileSrc(customPack.states.idle) : null;

  return (
    <div
      onMouseEnter={onMouseEnter}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onContextMenu={onContextMenu}
      className={`w-screen h-screen bg-transparent flex ${alignClass} overflow-hidden relative select-none cursor-pointer group`}
      title="余粮办公搭子正在贴边悄悄守护 · 移入鼠标唤醒 · 拖拽脱离边缘 · 右键菜单"
    >
      {/* Tiny unobtrusive health / unread dot */}
      <span
        className={`absolute z-20 ${dotPosClass} w-2 h-2 rounded-full ring-1 ring-slate-950/90 ${moodDotClass(
          mood
        )}`}
      />
      {unreadCount > 0 && (
        <span
          className={`absolute z-20 ${
            edge === "right"
              ? "left-1 top-1.5"
              : edge === "left"
              ? "right-1 top-1.5"
              : "top-1 left-2"
          } px-1.5 py-0.2 rounded-full bg-cyan-500 text-slate-950 text-[9px] font-bold shadow`}
        >
          {unreadCount}
        </span>
      )}

      {/* Rotated peeking container flush against the docked edge */}
      <div
        className="flex items-center justify-center transition-transform duration-200 group-hover:scale-105"
        style={{
          width: isSide ? "74px" : "116px",
          height: isSide ? "108px" : "72px",
        }}
      >
        <div
          style={{
            width: "112px",
            height: "70px",
            transform: `rotate(${rotationDeg}deg)`,
            transformOrigin: "center center",
          }}
          className="flex items-end justify-center shrink-0"
        >
          {customImgSrc ? (
            <div className="relative w-[84px] h-[64px] flex items-end justify-center pet-peek-breathe">
              <div className="w-[66px] h-[58px] rounded-t-[28px] rounded-b-md overflow-hidden border-2 border-slate-900 bg-slate-950/90 shadow-[0_-2px_10px_rgba(0,0,0,0.45)] flex items-center justify-center">
                <img
                  src={customImgSrc}
                  alt={customPack?.name || "Custom Pet"}
                  className="w-full h-full object-cover object-top"
                  draggable={false}
                />
              </div>
              {/* Tiny cute grip paws on the edge rim */}
              <span className="absolute -bottom-0.5 left-2.5 w-3.5 h-2.5 rounded-full bg-amber-200 border border-slate-900 shadow" />
              <span className="absolute -bottom-0.5 right-2.5 w-3.5 h-2.5 rounded-full bg-amber-200 border border-slate-900 shadow" />
            </div>
          ) : mascot === "starfleet" ? (
            <StarfleetPeekSvg mood={mood} />
          ) : (
            <LiangBaoPeekSvg mood={mood} />
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * LiangBao (粮宝小仓鼠) Stealth-Peek Pose:
 * Chubby hamster head & ears peeking quietly over the screen rim, two tiny rosy paws
 * gripping the edge, eyes gently scanning left-right with occasional blink.
 */
const LiangBaoPeekSvg: React.FC<{ mood: PetMood }> = ({ mood }) => {
  const isAlert = mood === "alert";
  const isSleepy = mood === "sleepy";
  const rimGlow = isAlert ? "#fb7185" : mood === "celebrate" ? "#38bdf8" : "#f59e0b";

  return (
    <svg
      viewBox="0 0 116 74"
      className="w-[112px] h-[70px] overflow-visible drop-shadow-[0_2px_6px_rgba(2,6,23,0.72)]"
      aria-label="粮宝贴边悄悄观察中"
    >
      <defs>
        <linearGradient id="lbPeekFur" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="55%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#d97706" />
        </linearGradient>
        <radialGradient id="lbPeekFace" cx="50%" cy="42%" r="55%">
          <stop offset="0%" stopColor="#fffbeb" />
          <stop offset="75%" stopColor="#fef3c7" />
          <stop offset="100%" stopColor="#fde68a" />
        </radialGradient>
      </defs>

      {/* Subtle screen-rim anchor shadow */}
      <rect x="14" y="69" width="88" height="4" rx="2" fill="rgba(2,6,23,0.68)" />
      <rect x="22" y="70.5" width="72" height="1.6" rx="0.8" fill={rimGlow} opacity="0.65" />

      <g className="pet-peek-breathe">
        {/* Die-cut sticker contrast halo so peeking pet reads crisply on BOTH light & dark windows */}
        <path
          d="M22 70 C20 34 32 16 58 16 C84 16 96 34 94 70 Z"
          fill="#0b1120"
          stroke="#0b1120"
          strokeWidth="6"
          strokeLinejoin="round"
        />

        {/* Left & Right Round Hamster Ears (left ear subtly twitches!) */}
        <g className="pet-peek-ear">
          <circle cx="30" cy="24" r="11" fill="#0b1120" />
          <circle cx="30" cy="24" r="9.2" fill="url(#lbPeekFur)" />
          <circle cx="30" cy="24.5" r="5" fill="#fda4af" />
        </g>
        <g>
          <circle cx="86" cy="24" r="11" fill="#0b1120" />
          <circle cx="86" cy="24" r="9.2" fill="url(#lbPeekFur)" />
          <circle cx="86" cy="24.5" r="5" fill="#fda4af" />
        </g>

        {/* Main Chubby Hamster Dome Peeking Above Edge */}
        <path
          d="M23 70 C21 35 33 17 58 17 C83 17 95 35 93 70 Z"
          fill="url(#lbPeekFur)"
          stroke="#78350f"
          strokeWidth="1.6"
        />

        {/* Cream Inner Face */}
        <path
          d="M30 70 C29 44 38 30 58 30 C78 30 87 44 86 70 Z"
          fill="url(#lbPeekFace)"
        />

        {/* Cute Forehead Stripe */}
        <path
          d="M54 18 Q58 26 62 18"
          fill="none"
          stroke="#b45309"
          strokeWidth="3.2"
          strokeLinecap="round"
        />

        {/* Rosy Cheeks */}
        <ellipse cx="36" cy="54" rx="7" ry="4.2" fill="#fb7185" opacity="0.45" />
        <ellipse cx="80" cy="54" rx="7" ry="4.2" fill="#fb7185" opacity="0.45" />

        {/* Expressive Curious Observing Eyes */}
        <g className="pet-peek-blink">
          {/* Eye whites / sockets */}
          <ellipse cx="44" cy="45" rx="6.2" ry={isSleepy ? 4.2 : 6.4} fill="#1e1b4b" />
          <ellipse cx="72" cy="45" rx="6.2" ry={isSleepy ? 4.2 : 6.4} fill="#1e1b4b" />

          {/* Moving Sparkle Pupils (quietly looking around!) */}
          <g className="pet-peek-eyes">
            <circle cx="43.5" cy="43.2" r="2.2" fill="#ffffff" />
            <circle cx="46.2" cy="46.8" r="1.1" fill="#fde68a" />
            <circle cx="71.5" cy="43.2" r="2.2" fill="#ffffff" />
            <circle cx="74.2" cy="46.8" r="1.1" fill="#fde68a" />
          </g>

          {/* Sleepy eyelids when warning */}
          {isSleepy && (
            <>
              <path d="M37 42 Q44 45 51 42" stroke="#b45309" strokeWidth="2.2" fill="none" />
              <path d="M65 42 Q72 45 79 42" stroke="#b45309" strokeWidth="2.2" fill="none" />
            </>
          )}
          {/* Alert angled brows */}
          {isAlert && (
            <>
              <path d="M38 36 L49 39.5" stroke="#be123c" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M78 36 L67 39.5" stroke="#be123c" strokeWidth="2.4" strokeLinecap="round" />
            </>
          )}
        </g>

        {/* Tiny Pink Nose & Shy Smile */}
        <ellipse cx="58" cy="51.5" rx="2.6" ry="1.9" fill="#f43f5e" />
        <path
          d="M53.5 55 Q58 58.2 62.5 55"
          fill="none"
          stroke="#78350f"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </g>

      {/* Two Little Paws Gripping the Screen Edge Rim (stay anchored to the edge!) */}
      <g>
        <ellipse
          cx="29"
          cy="67"
          rx="9.5"
          ry="5.5"
          fill="#fef3c7"
          stroke="#0b1120"
          strokeWidth="2.2"
        />
        <path d="M26 65.5 L26 69 M29 65 L29 69.5 M32 65.5 L32 69" stroke="#d97706" strokeWidth="1.2" strokeLinecap="round" />

        <ellipse
          cx="87"
          cy="67"
          rx="9.5"
          ry="5.5"
          fill="#fef3c7"
          stroke="#0b1120"
          strokeWidth="2.2"
        />
        <path d="M84 65.5 L84 69 M87 65 L87 69.5 M90 65.5 L90 69" stroke="#d97706" strokeWidth="1.2" strokeLinecap="round" />
      </g>
    </svg>
  );
};

/**
 * Starfleet Nova-7 (星巡机甲) Stealth-Peek Pose:
 * Sleek mecha helmet & glowing cyan visor peeking from the screen edge, radar antenna
 * gently pulsing, two cyber gauntlets gripping the edge rim.
 */
const StarfleetPeekSvg: React.FC<{ mood: PetMood }> = ({ mood }) => {
  const accent =
    mood === "alert"
      ? "#fb7185"
      : mood === "sleepy"
      ? "#fbbf24"
      : mood === "celebrate"
      ? "#34d399"
      : "#22d3ee";

  return (
    <svg
      viewBox="0 0 116 74"
      className="w-[112px] h-[70px] overflow-visible drop-shadow-[0_2px_8px_rgba(2,6,23,0.82)]"
      aria-label="星巡机甲贴边隐匿侦察中"
    >
      <defs>
        <linearGradient id="sfPeekShell" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e2e8f0" />
          <stop offset="55%" stopColor="#94a3b8" />
          <stop offset="100%" stopColor="#334155" />
        </linearGradient>
        <linearGradient id="sfPeekVisor" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#020617" />
        </linearGradient>
      </defs>

      {/* Edge energy rail */}
      <rect x="14" y="69" width="88" height="4" rx="2" fill="#020617" />
      <rect x="20" y="70.4" width="76" height="1.8" rx="0.9" fill={accent} opacity="0.85" />

      <g className="pet-peek-breathe">
        {/* Stealth Antenna (gently twitches) */}
        <g className="pet-peek-ear">
          <line x1="58" y1="18" x2="58" y2="6" stroke="#0f172a" strokeWidth="4.4" strokeLinecap="round" />
          <line x1="58" y1="18" x2="58" y2="7" stroke="#94a3b8" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="58" cy="5.5" r="3.6" fill={accent} />
        </g>

        {/* Side Ear-Fins */}
        <polygon points="18,46 27,34 27,56" fill="#0f172a" stroke={accent} strokeWidth="1.2" />
        <polygon points="98,46 89,34 89,56" fill="#0f172a" stroke={accent} strokeWidth="1.2" />

        {/* Mecha Helmet Dome */}
        <path
          d="M24 70 C24 34 35 17 58 17 C81 17 92 34 92 70 Z"
          fill="url(#sfPeekShell)"
          stroke="#0f172a"
          strokeWidth="3"
        />

        {/* Crest Accent */}
        <path
          d="M50 19 L58 26 L66 19"
          fill="none"
          stroke={accent}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Dark Curved Cyber Visor */}
        <rect
          x="31"
          y="34"
          width="54"
          height="24"
          rx="11"
          fill="url(#sfPeekVisor)"
          stroke={accent}
          strokeWidth="1.5"
        />

        {/* Scanning Glowing LED Eyes inside Visor */}
        <g className="pet-peek-blink">
          <g className="pet-peek-eyes">
            <rect x="41" y="42" width="11" height="7" rx="3.5" fill={accent} />
            <rect x="64" y="42" width="11" height="7" rx="3.5" fill={accent} />
            <circle cx="44" cy="44" r="1.4" fill="#ffffff" />
            <circle cx="67" cy="44" r="1.4" fill="#ffffff" />
          </g>
        </g>
      </g>

      {/* Two Cyber Gauntlets Gripping the Screen Edge */}
      <g>
        <rect
          x="20"
          y="62"
          width="17"
          height="9"
          rx="4.5"
          fill="#475569"
          stroke="#020617"
          strokeWidth="2"
        />
        <line x1="25" y1="64" x2="25" y2="69" stroke={accent} strokeWidth="1.4" />
        <line x1="31" y1="64" x2="31" y2="69" stroke={accent} strokeWidth="1.4" />

        <rect
          x="79"
          y="62"
          width="17"
          height="9"
          rx="4.5"
          fill="#475569"
          stroke="#020617"
          strokeWidth="2"
        />
        <line x1="85" y1="64" x2="85" y2="69" stroke={accent} strokeWidth="1.4" />
        <line x1="91" y1="64" x2="91" y2="69" stroke={accent} strokeWidth="1.4" />
      </g>
    </svg>
  );
};
