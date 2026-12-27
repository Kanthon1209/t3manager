import { useEffect, useState } from "react";
import { shortWindowsCommand } from "./windows.mjs";
import { Icon } from "../Icons";
import WindowsDownloads from "./WindowsDownloads";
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
  const [backup, setBackup] = useState(false);
  const [win, setWin] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // The browser loads the first step so a clean PC can start without
  // connecting to the console through Windows curl or PowerShell.
  useEffect(() => {
    if (!windows || !backup) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let active = true;
    setFailed(false);
    setWin("");
    fetch("/win", {cache: "no-store", credentials: "omit", redirect: "error", signal: controller.signal})
      .then(async response => {
        if (response.status !== 200 || !response.headers.get("content-type")?.startsWith("text/plain")) throw Error();
        const script = await response.text();
        if (!script.startsWith("& {") || !script.endsWith("}") || /[\r\n]/.test(script)
          || !script.includes(`'${origin}/install.ps1'`) || !script.includes("https://nodejs.org/dist/")) throw Error();
        if (active) setWin(script);
      })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => clearTimeout(timeout));
    return () => { active = false; controller.abort(); clearTimeout(timeout); };
  }, [windows, origin, attempt, backup]);
  const unix = `curl -fsS '${origin}/install.sh' |`;
  const full = win && token ? `& { $T3Invite='${token}'; ${win} }` : win;
  const command = windows
    ? backup ? full : shortWindowsCommand(origin, token)
    : token ? `${unix} T3_INVITE=${token} sh` : `${unix} sh`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(command);
      setError("");
    } catch { setError("请查看完整命令并手动复制。"); }
  }

  return <>
    {invitation && <div className={styles.note}>
      <strong>{invitation.host}</strong>
      <p>请在 {expiry(invitation.expiresAt)} 前运行，仅限一次。请勿转发，刷新页面后无法再查看。</p>
    </div>}
    <div className={styles.systems} role="group" aria-label="目标系统">
      {["Windows", "macOS / Linux"].map((label, i) =>
        <button key={label} aria-pressed={windows === (i === 0)}
          onClick={() => { setWindows(i === 0); setBackup(false); setCopied(""); setError(""); }}>{label}</button>)}
    </div>
    {windows && !invitation && <WindowsDownloads/>}
    {windows ? <>
      <p>{backup ? "备用命令由浏览器预先加载，适合下载时连接被重置的电脑。" : "无需预装 Node.js，在 PowerShell 运行一次即可安装。"}</p>
      {!backup ? <code className={styles.command}>{command}</code> : command ? <details className={styles.preview}>
        <summary>查看完整命令</summary>
        <code className={styles.command}>{command}</code>
      </details> : failed ? <button disabled={disabled} onClick={() => setAttempt(n => n + 1)}>加载失败，点击重试</button>
        : <p role="status">正在准备命令…</p>}
    </> : <code className={styles.command}>{command}</code>}
    {command && <button className="primary" disabled={disabled} onClick={copy} aria-live="polite">
      <Icon name={copied === command ? "check" : "copy"}/>{copied === command ? "已复制" : "复制命令"}
    </button>}
    {windows && <button onClick={() => { setBackup(!backup); setCopied(""); setError(""); }}>
      {backup ? "改用短命令" : "下载失败？改用备用命令"}
    </button>}
    {error && <p role="alert">{error}</p>}
    <ol className={styles.steps}>
      <li>在目标电脑的{windows ? " PowerShell " : "终端"}运行命令，首次配置模型服务商，已接入的电脑会保留设置。</li>
      <li>{invitation ? "电脑会自动接入，无需回到管理台确认。" :
        "新电脑请打开终端里的链接，核对编号并确认接入。已登记的电脑可直接重连。"}</li>
      <li>首次连接后，5 分钟内使用终端里的 T3 配对码。需要新配对码时运行 tm pair。</li>
    </ol>
    <p>在终端运行 tm 查看设备，tm help 查看全部命令。</p>
    {invitation && <p>请在未绑定的电脑上运行。已绑定电脑可在设备详情直接改址，或用 tm logout 解除原绑定。</p>}
    <details className={styles.help}>
      <summary>系统要求与安装脚本</summary>
      <p>{windows ? "支持 64 位 Windows 10 / 11。" : "支持 Apple 芯片 Mac 和使用 systemd 的 Linux x64 / ARM64。"}
        版本匹配时跳过安装。服务商密钥仅保存在本机。登录电脑后自动启动{windows ? "。" : "，Linux 可在开机时启动。"}</p>
      {windows && <a href="/win" target="_blank" rel="noreferrer">查看引导脚本</a>}
      <a href={windows ? "/install.ps1" : "/install.sh"} target="_blank" rel="noreferrer">查看安装脚本</a>
    </details>
  </>;
}
