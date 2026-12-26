import { useState } from "react";
import { Icon } from "../Icons";
import { expiry } from "./InstallCommands";
import type { Target } from "./useDevices";
import styles from "./enrollment.module.css";

const guidance = {
  online: "工作区在线。需要新配对码时，在电脑上运行 tm pair。",
  offline: "隧道未连接。请检查电脑网络，或运行 tm start。",
  unavailable: "工作区暂不可用。请在电脑上运行 tm status 检查服务。",
  unknown: "正在等待连接状态更新。",
  unregistered: "在电脑上运行接入命令后，打开终端里的链接确认接入。",
};

type Props = {
  target: Target;
  stale: boolean;
  hasCommand: boolean;
  open: (action: "cancel" | "revoke" | "setup" | "command" | "pause" | "resume" | "edit" | "transfer") => void;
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
      {t.id && <p>设备编号 #{t.id}</p>}
    </div>
    {t.revokedAt ? <p>此设备已解绑，原凭据已失效。历史记录不会影响同名地址的新设备。</p> :
      t.pending || t.transfer ? <>
        {t.transfer && <p>等待新电脑领取。取消或过期后，旧电脑仍可使用。</p>}
        <p>{t.inviteUntil ? `请在 ${expiry(t.inviteUntil)} 前使用邀请命令。` : "已确认，请保持电脑终端运行，5 分钟内领取配置。"}
          {t.inviteUntil && !hasCommand && "如果没有保存命令，请取消授权后重新生成。"}</p>
        {hasCommand && <button className="primary" disabled={stale} onClick={() => open("command")}>查看命令</button>}
        <button className="secondary" disabled={stale} onClick={() => open("cancel")}>取消授权</button>
      </> : <>
        {!stale && <p>{t.pausedAt ? "已暂停访问，地址仍为这台电脑保留。" : guidance[t.connection]}</p>}
        {t.workspace && t.workspace !== t.host && <p>此地址会跳转到独立工作区 {t.workspace}，请在新工作区配对。</p>}
        {t.claimed && !stale && <button className="secondary" onClick={copy}>
          <Icon name="copy"/>{message || "复制工作区地址"}
        </button>}
        {t.id && <div className={styles.management}>
          <button className="secondary" disabled={stale} onClick={() => open("edit")}>编辑名称和地址</button>
          <button className="secondary" disabled={stale} onClick={() => open(t.pausedAt ? "resume" : "pause")}>
            {t.pausedAt ? "恢复访问" : "暂停访问"}</button>
          {!t.pausedAt && <button className="secondary" disabled={stale} onClick={() => open("transfer")}>换绑到新电脑</button>}
          <button className={styles.destructive} disabled={stale} onClick={() => open("revoke")}>解除绑定</button>
        </div>}
        <button disabled={stale} onClick={() => open("setup")}>查看接入命令</button>
      </>}
  </>;
}
