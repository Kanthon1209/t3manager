import { useState } from "react";
import { Icon } from "../Icons";
import { expiry } from "./InstallCommands";
import type { Target } from "./useDevices";
import styles from "./enrollment.module.css";

const guidance = {
  online: "工作区在线。需要新的 T3 配对码时，请在原电脑重跑通用命令。",
  offline: "隧道未连接。请检查电脑网络，或在原电脑重跑通用命令。",
  unavailable: "工作区暂不可用。请检查电脑上的 T3 服务和网络。",
  unknown: "正在等待连接状态更新。",
  unregistered: "在目标电脑运行通用命令后，打开终端里的链接确认接入。",
};

type Props = {
  target: Target;
  stale: boolean;
  hasCommand: boolean;
  open: (action: "cancel" | "revoke" | "setup" | "command") => void;
};

export default function DeviceDetails({target: t, stale, hasCommand, open}: Props) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText("https://" + t.host + "/");
      setMessage("已复制");
    } catch { setMessage("请手动复制地址"); }
  }
  return <>
    <div className={styles.note}>
      <strong>{t.name || t.host}</strong>
      {t.name && <p>{t.host}</p>}
    </div>
    {t.revokedAt ? <p>已撤销访问，此地址无法再次使用。</p> : t.pending ? <>
      <p>{t.inviteUntil ? `请在 ${expiry(t.inviteUntil)} 前使用专属命令。` : "已确认，请保持电脑终端运行，5 分钟内领取配置。"}
        {t.inviteUntil && !hasCommand && "如果没有保存命令，请取消授权后重新生成。"}</p>
      {hasCommand && <button className="primary" disabled={stale} onClick={() => open("command")}>查看命令</button>}
      <button className="secondary" disabled={stale} onClick={() => open("cancel")}>取消授权</button>
    </> : <>
      {!stale && <p>{guidance[t.connection]}</p>}
      {t.claimed && !stale && <button className="secondary" onClick={copy}>
        <Icon name="copy"/>{message || "复制工作区地址"}
      </button>}
      <button className="secondary" onClick={() => open("setup")}>查看通用命令</button>
      {t.claimed && t.name && <button className={styles.destructive} disabled={stale}
        onClick={() => open("revoke")}>撤销访问</button>}
    </>}
  </>;
}
