import React, { useState } from "react";
import { BarChart3, CheckCircle2, HardDrive, Lock, ShieldCheck } from "lucide-react";

interface ConsentModalProps {
  onAccept: () => Promise<void>;
  onDecline: () => Promise<void>;
}

export const ConsentModal: React.FC<ConsentModalProps> = ({ onAccept, onDecline }) => {
  const [checked, setChecked] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const handleAccept = async () => {
    if (!checked || submitting) return;
    setSubmitting(true);
    try {
      await onAccept();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/90 backdrop-blur-md p-4">
      <div className="w-full max-w-xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-slate-800 bg-gradient-to-r from-indigo-500/10 via-slate-900 to-cyan-500/10">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">首次使用须知与隐私数据声明</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                余粮 (YuLiang) 遵循本地优先与最小化匿名统计原则，请阅读并确认后开始使用
              </p>
            </div>
          </div>
        </div>

        <div className="p-6 space-y-4 text-sm text-slate-300">
          <div className="flex items-start gap-3 p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-500/5">
            <HardDrive className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-emerald-300 text-xs">
                1. 所有配置与账号凭证严格仅存本地，绝不云端存储或上传
              </div>
              <p className="text-xs text-slate-300/90 mt-1 leading-relaxed">
                你的大模型账号配置、API Key / OAuth Token、多账号分身目录路径、本地扫描日志与自定义桌宠素材
                <strong>全部仅保存在本机 SQLite 与操作系统原生钥匙串中</strong>
                ，不会同步、备份或上传至任何自有或第三方云端服务器。余额刷新仅由本机直连你启用的大模型官方接口。
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 p-3.5 rounded-xl border border-indigo-500/25 bg-indigo-500/5">
            <BarChart3 className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-indigo-300 text-xs">
                2. 联网时仅上报必要的匿名运营统计埋点
              </div>
              <p className="text-xs text-slate-300/90 mt-1 leading-relaxed">
                在非纯离线状态下，程序仅用于上报必要的基础运营统计埋点（如应用版本号、操作系统类型、随机匿名安装
                ID、基础功能启动与使用频次），
                <strong>严格剔除且绝不包含任何 API Key、账号名、余额数值、本地路径或个人身份信息</strong>
                。开启纯离线模式后不会产生任何统计网络请求。
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-[11px] text-slate-400 leading-relaxed">
              <strong className="text-slate-200">当前服务状态说明：</strong>
              目前尚未配置具体的远程埋点上报服务地址，运营统计模块当前以<strong>零网络本地空跑（No-Op）</strong>模式待命；后续版本接入正式统计接口时，仍将严格遵守上述脱敏匿名边界。
            </p>
          </div>

          <label className="flex items-center gap-2.5 pt-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="w-4 h-4 accent-indigo-500 rounded"
            />
            <span className="text-xs text-slate-200">
              我已阅读并同意上述本地存储原则与必要运营统计埋点说明
            </span>
          </label>
        </div>

        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/70 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onDecline}
            className="px-4 py-2 rounded-xl border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition"
          >
            拒绝并退出应用
          </button>
          <button
            type="button"
            disabled={!checked || submitting}
            onClick={handleAccept}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-semibold text-white shadow-lg shadow-indigo-500/20 transition"
          >
            <CheckCircle2 className="w-4 h-4" />
            {submitting ? "正在初始化..." : "同意并开始使用"}
          </button>
        </div>
      </div>
    </div>
  );
};
