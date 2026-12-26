import {useState} from "react";
import styles from "./enrollment.module.css";

export type Invitation = {host: string; invite: string; expiresAt: string};
type Props = {origin: string; invitation?: Invitation; disabled: boolean};

export function expiry(value: string) {
  return new Date(value).toLocaleTimeString("zh-CN", {hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false});
}

export default function InstallCommands({origin, invitation, disabled}: Props) {
  const [windows,setWindows] = useState(()=>/Windows/i.test(navigator.userAgent));
  const [message,setMessage] = useState("");
  const token = invitation?.invite;
  const win = `curl.exe -qfsS ${origin}/win | iex`;
  const unix = `curl -fsS '${origin}/install.sh' |`;
  const command = windows
    ? token ? `& { $T3Invite='${token}'; ${win} }` : win
    : token ? `${unix} T3_INVITE=${token} sh` : `${unix} sh`;

  async function copy() {
    try { await navigator.clipboard.writeText(command); setMessage("已复制命令"); }
    catch { setMessage("请手动复制命令"); }
  }

  return <>
    <strong>{invitation ? invitation.host : "在要接入的电脑上运行"}</strong>
    <div className={styles.tabs} role="group" aria-label="目标系统">
      {["Windows","macOS / Linux"].map((label,i)=>
        <button key={label} aria-pressed={windows===(i===0)}
          onClick={()=>{setWindows(i===0);setMessage("");}}>{label}</button>)}
    </div>
    <code>{command}</code>
    {invitation && <p>仅可使用一次，请在 {expiry(invitation.expiresAt)} 前完成领取。持有命令的人都可以接入，请勿转发。刷新页面后需取消并重新生成。</p>}
    <div className={styles.actions}>
      <button className="primary" disabled={disabled} onClick={copy}>复制命令</button>
      {windows && <a href="/win" target="_blank" rel="noreferrer">查看引导脚本</a>}
      <a href={windows?"/install.ps1":"/install.sh"} target="_blank" rel="noreferrer">查看安装脚本</a>
    </div>
    {message && <p role="status">{message}</p>}
    <p>在{windows?" PowerShell ":"终端"}中粘贴运行，填写模型服务商配置或保留已有设置。
      {invitation ? "新电脑会自动接入，无需再到管理台确认。" : "首次接入请打开终端显示的链接，核对编号并确认。已登记的电脑可重跑这条命令。"}
      连接后，请在 5 分钟内打开终端中的 T3 配对链接或输入一次性配对码。</p>
    <p>已安装的匹配版本会跳过。服务商密钥仅保存在本机。登录电脑后自动启动{windows?"。":"，Linux 服务器可在开机时启动。"}</p>
    <p>{windows?"支持 64 位 Windows 10 / 11。":"支持 Apple 芯片 Mac 和使用 systemd 的 Linux x64 / ARM64。"}</p>
  </>;
}
