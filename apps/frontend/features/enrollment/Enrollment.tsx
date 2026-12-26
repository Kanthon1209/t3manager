import { useEffect, useRef, useState } from "react";
import DeviceForm from "./DeviceForm";
import Connection, {type Target} from "./Connection";
import styles from "./enrollment.module.css";

type Props = { revision: number; count: number; onChange: () => Promise<void>; onExpired: () => void };

export default function Enrollment({revision, count, onChange, onExpired}: Props) {
  const [targets, setTargets] = useState<Target[]>([]);
  const [zone, setZone] = useState("");
  const [origin, setOrigin] = useState("");
  const [windows, setWindows] = useState(false);
  const [code, setCode] = useState("");
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [stale, setStale] = useState(false);
  const request = useRef(0);

  async function load() {
    const id = ++request.current;
    try {
      const res = await fetch("/api/enrollment",{cache:"no-store", signal:AbortSignal.timeout(8000)});
      if (id !== request.current) return;
      if (res.status === 401) { onExpired(); return; }
      if (!res.ok) throw Error();
      const list: Target[] = await res.json();
      if (id !== request.current) return;
      setStale(false);
      setZone(res.headers.get("X-Workspace-Zone") || "");
      setTargets(list);
      return list;
    } catch {
      if (id === request.current) setStale(true);
    }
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
  const pending = targets.some(t=>t.pending);
  useEffect(()=>{
    let stopped = false;
    async function refresh() {
      if (document.hidden) return;
      const updated = await load();
      if (stopped) return;
      if (updated) {
        const registered = updated.filter(t=>t.claimed && !t.revokedAt).length;
        if (pending && !updated.some(t=>t.pending)) {
          setStatus(registered>count ? "设备已登记" : "确认已结束");
        }
        if (registered !== count) {
          try { await onChange(); } catch { setStale(true); }
        }
      }
    }
    void refresh();
    const timer=setInterval(refresh, pending ? 4000 : 15000);
    document.addEventListener("visibilitychange", refresh);
    return ()=>{
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  },[pending,count,revision]);

  const command = windows
    ? `curl.exe -qfsS ${origin}/win | iex`
    : `curl -fsS '${origin}/install.sh' | sh`;
  async function copy() {
    try { await navigator.clipboard.writeText(command); setStatus("已复制安装命令"); }
    catch { setError("请手动复制安装命令"); }
  }
  async function authorize(host: string, action: "approve" | "cancel" | "revoke", name?: string) {
    const cancel = action==="cancel";
    const revoke = action==="revoke";
    if (revoke && !window.confirm("撤销 "+host+" 的访问？隧道和已打开的工作区将断开，原地址无法再次使用。")) return;
    setBusy(true); setStatus(""); setError("");
    try {
      const res = await fetch(revoke ? "/api/enrollment/revoke" : "/api/enrollment",{
        method:cancel ? "DELETE" : "POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify(cancel || revoke ? {host} : {host,code,name}),signal:AbortSignal.timeout(9000),
      });
      if (res.status === 401) return onExpired();
      if (res.status === 409) setError("地址或确认编号已使用，请更换地址或重新发起接入");
      else if (res.status === 400) setError("请检查设备名称和访问地址");
      else if (!res.ok) throw Error();
      else {
        if (action==="approve") { setCode(""); setOpen(false); }
        setStatus(revoke ? "已撤销访问，正在断开连接" : cancel ? "已取消" : "已确认，等待电脑领取配置");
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
      {zone && <DeviceForm key={code} busy={busy || stale} zone={zone}
        submit={(host,name)=>authorize(host,"approve",name)} />}
      <button onClick={()=>{setCode("");setOpen(false);}}>放弃本次接入</button>
    </div>}
    {targets.map(t=><div key={t.host} className={styles.row}>
      {t.revokedAt ? <div><strong>{t.name}</strong><p>{t.host} · 已撤销</p></div> : t.claimed ? <Connection target={t} stale={stale}/> :
        <div><strong>{t.name ? t.name+" · " : ""}{t.host}</strong>
          <p>{t.pending ? "等待电脑接入 · 5 分钟内有效" : "可接入"}</p>
        </div>}
      {t.claimed && t.name && !t.revokedAt && <button className={styles.revoke}
        disabled={busy} onClick={()=>authorize(t.host,"revoke")}>撤销访问</button>}
      {t.pending && <button disabled={busy} onClick={()=>authorize(t.host,"cancel")}>取消授权</button>}
      {open && code && !t.claimed && !t.pending &&
        <button className="primary" disabled={busy} onClick={()=>authorize(t.host,"approve")}>确认接入</button>}
    </div>)}
    {stale && <p role="alert">无法更新连接状态，稍后自动重试</p>}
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
        {windows && <a href="/win" target="_blank" rel="noreferrer">查看引导脚本</a>}
        <a href={windows?"/install.ps1":"/install.sh"} target="_blank" rel="noreferrer">查看安装脚本</a>
      </div>
      <p>在{windows?" PowerShell ":"终端"}中粘贴运行，按提示填写模型服务商地址、模型名称和密钥。已有配置可保留。首次接入需打开确认链接。连接后，在终端打开 T3 配对链接或复制一次性配对码，5 分钟内有效。登录电脑后自动启动{windows?"。":"，Linux 服务器可在开机时启动。"}</p>
      <p>可重复运行，版本匹配的组件会跳过安装。服务商密钥仅在本机输入和保存。</p>
      <p>{windows?"支持 64 位 Windows 10 / 11。":"支持 Apple 芯片 Mac 和使用 systemd 的 Linux x64 / ARM64。"}</p>
    </div>}
    {open && !zone && !stale && !targets.some(t=>!t.claimed&&!t.pending) &&
      <p>暂无空闲入口。重新连接已登记的电脑可直接重跑安装命令。</p>}
    <button className={styles.toggle} aria-expanded={open}
      onClick={()=>{setOpen(!open);setStatus("");setError("");}}>{open?"收起":code?"核对接入请求":"接入电脑"}</button>
    <p role="status">{status}</p><div role="alert">{error}</div>
  </section>;
}
