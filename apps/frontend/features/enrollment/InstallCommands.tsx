import { useState } from "react";
import { Icon } from "../Icons";
import styles from "./enrollment.module.css";

export type Invitation = {host: string; invite: string; expiresAt: string};
type Props = {invitation?: Invitation; disabled: boolean};

export function expiry(value: string) {
  return new Date(value).toLocaleTimeString("zh-CN", {hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false});
}

export default function InstallCommands({invitation, disabled}: Props) {
  const [windows, setWindows] = useState(() => /Windows/i.test(navigator.userAgent));
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const token = invitation?.invite;
  const origin = window.location.origin;
  const win = `curl.exe -qfsS ${origin}/win | iex`;
  const unix = `curl -fsS '${origin}/install.sh' |`;
  const command = windows
    ? token ? `& { $T3Invite='${token}'; ${win} }` : win
    : token ? `${unix} T3_INVITE=${token} sh` : `${unix} sh`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(command);
      setError("");
    } catch { setError("请选中上方命令，手动复制。"); }
  }

  return <>
    {invitation && <div className={styles.note}>
      <strong>{invitation.host}</strong>
      <p>请在 {expiry(invitation.expiresAt)} 前运行，仅限一次。请勿转发，刷新页面后无法再查看。</p>
    </div>}
    <div className={styles.systems} role="group" aria-label="目标系统">
      {["Windows", "macOS / Linux"].map((label, i) =>
        <button key={label} aria-pressed={windows === (i === 0)}
          onClick={() => { setWindows(i === 0); setCopied(""); setError(""); }}>{label}</button>)}
    </div>
    <code className={styles.command}>{command}</code>
    <button className="primary" disabled={disabled} onClick={copy} aria-live="polite">
      <Icon name={copied === command ? "check" : "copy"}/>{copied === command ? "已复制" : "复制命令"}
    </button>
    {error && <p role="alert">{error}</p>}
    <ol className={styles.steps}>
      <li>在目标电脑的{windows ? " PowerShell " : "终端"}运行命令，填写模型服务商或保留原设置。</li>
      <li>{invitation ? "电脑会自动接入，无需回到管理台确认。" :
        "新电脑请打开终端里的链接，核对编号并确认接入。已登记的电脑可直接重连。"}</li>
      <li>连接后，5 分钟内使用终端里的 T3 链接或配对码打开工作区。</li>
    </ol>
    <details className={styles.help}>
      <summary>系统要求与安装脚本</summary>
      <p>{windows ? "支持 64 位 Windows 10 / 11。" : "支持 Apple 芯片 Mac 和使用 systemd 的 Linux x64 / ARM64。"}
        版本匹配时跳过安装。服务商密钥仅保存在本机。登录电脑后自动启动{windows ? "。" : "，Linux 可在开机时启动。"}</p>
      {windows && <a href="/win" target="_blank" rel="noreferrer">查看引导脚本</a>}
      <a href={windows ? "/install.ps1" : "/install.sh"} target="_blank" rel="noreferrer">查看安装脚本</a>
    </details>
  </>;
}
