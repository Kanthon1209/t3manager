import { useEffect, useState } from "react";
import styles from "./enrollment.module.css";

type Target = { host: string; pending: boolean; claimed: boolean };
type Props = { revision: number; count: number; onChange: () => Promise<void>; onExpired: () => void };

export default function Enrollment({revision, count, onChange, onExpired}: Props) {
  const [targets, setTargets] = useState<Target[]>([]);
  const [origin, setOrigin] = useState("");
  const [windows, setWindows] = useState(false);
  const [code, setCode] = useState("");
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await fetch("/api/enrollment",{cache:"no-store", signal:AbortSignal.timeout(8000)});
    if (res.status === 401) { onExpired(); return; }
    if (!res.ok) throw Error();
    const list: Target[] = await res.json();
    setTargets(list);
    return list;
  }
  useEffect(()=>{
    setWindows(/Windows/i.test(navigator.userAgent));
    setOrigin(window.location.origin);
    const readCode = () => {
      const match = /^#pair=([0-9a-f]{32})$/.exec(location.hash);
      if (match) {
        setCode(match[1]);
        setOpen(true);
        history.replaceState(history.state, "", location.pathname);
      }
    };
    readCode();
    window.addEventListener("hashchange",readCode);
    return ()=>window.removeEventListener("hashchange",readCode);
  },[]);
  useEffect(()=>{
    load().catch(()=>setError("设备信息暂时不可用"));
  },[count,revision]);
  const pending = targets.some(t=>t.pending);
  useEffect(()=>{
    if (!pending) return;
    const timer = setInterval(async()=>{
      try {
        const updated = await load();
        if (updated && !updated.some(t=>t.pending)) {
          setStatus(updated.filter(t=>t.claimed).length>count ? "设备已登记，请在电脑上查看连接结果" : "确认已结束");
          await onChange();
        }
      } catch { setError("暂时无法获取设备状态"); }
    },4000);
    return ()=>clearInterval(timer);
  },[pending,count]);

  const command = windows
    ? `& { $s = curl.exe -q -fsS --tlsv1.2 --connect-timeout 15 '${origin}/install.ps1'; if ($LASTEXITCODE -eq 0 -and $s -and $s[0] -eq '& {') { iex ($s -join [char]10) } else { throw 'Installer download failed' } }`
    : `curl -fsS '${origin}/install.sh' | sh`;
  async function copy() {
    try { await navigator.clipboard.writeText(command); setStatus("已复制安装命令"); }
    catch { setError("请手动复制安装命令"); }
  }
  async function authorize(host: string, cancel: boolean) {
    setBusy(true); setStatus(""); setError("");
    try {
      const res = await fetch("/api/enrollment",{
        method:cancel ? "DELETE" : "POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(cancel ? {host} : {host,code}),signal:AbortSignal.timeout(9000),
      });
      if (res.status === 401) return onExpired();
      if (res.status === 409) setError("该入口已分配或正在等待接入");
      else if (!res.ok) throw Error();
      else {
        setCode(""); setOpen(false);
        setStatus(cancel ? "已取消" : "已确认，等待电脑领取配置");
      }
      await load();
      await onChange();
    } catch { setError("操作未完成，请刷新后查看"); }
    finally { setBusy(false); }
  }

  return <section className={styles.panel} aria-label="设备接入">
    {code && open && <div className={styles.confirm}>
      <strong>核对这台电脑</strong>
      <p>请与自己电脑终端中的编号核对。请勿确认他人发来的链接。</p>
      <code>{code}</code>
      <button onClick={()=>{setCode("");setOpen(false);}}>放弃本次接入</button>
    </div>}
    {targets.map(t=><div key={t.host} className={styles.row}>
      <div><strong>{t.host}</strong>
        <p>{t.claimed ? "已登记" : t.pending ? "等待电脑接入 · 5 分钟内有效" : "可接入"}</p>
      </div>
      {t.pending && <button disabled={busy} onClick={()=>authorize(t.host,true)}>取消授权</button>}
      {open && code && !t.claimed && !t.pending &&
        <button className="primary" disabled={busy} onClick={()=>authorize(t.host,false)}>确认接入</button>}
    </div>)}
    {open && !code && <div className={styles.setup}>
      <strong>在要接入的电脑上运行</strong>
      <div className={styles.tabs}>
        {["Windows","macOS / Linux"].map((label,i)=>
          <button key={label} aria-pressed={windows===(i===0)}
            onClick={()=>{setWindows(i===0);setStatus("");setError("");}}>{label}</button>)}
      </div>
      <code>{command}</code>
      <div className={styles.actions}>
        <button className="primary" onClick={copy}>复制命令</button>
        <a href={windows?"/install.ps1":"/install.sh"} target="_blank" rel="noreferrer">查看脚本</a>
      </div>
      <p>在{windows?" PowerShell ":"终端"}中粘贴运行，选择保留当前配置、登录 ChatGPT 或使用自定义服务商。首次接入需打开确认链接。登录电脑后自动启动{windows?"。":"，Linux 服务器可在开机时启动。"}</p>
      <p>可重复运行，版本匹配的组件会跳过安装。服务商密钥仅在本机输入和保存。</p>
      <p>{windows?"支持 64 位 Windows 10 / 11。":"支持 Apple 芯片 Mac 和使用 systemd 的 Linux x64 / ARM64。"}</p>
    </div>}
    {open && !targets.some(t=>!t.claimed&&!t.pending) &&
      <p>暂无空闲入口。重新连接已登记的电脑可直接重跑安装命令。</p>}
    <button className={styles.toggle} aria-expanded={open}
      onClick={()=>{setOpen(!open);setStatus("");setError("");}}>{open?"收起":code?"核对接入请求":"接入电脑"}</button>
    <p role="status">{status}</p><div role="alert">{error}</div>
  </section>;
}
