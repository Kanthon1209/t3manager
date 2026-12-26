import { useEffect, useRef, useState } from "react";
import InstallCommands, {expiry, type Invitation} from "./InstallCommands";
import DeviceForm from "./DeviceForm";
import Connection, {type Target} from "./Connection";
import styles from "./enrollment.module.css";

type Props = { revision: number; count: number; onChange: () => Promise<void>; onExpired: () => void };

export default function Enrollment({revision, count, onChange, onExpired}: Props) {
  const [targets, setTargets] = useState<Target[]>([]);
  const [zone, setZone] = useState("");
  const [origin, setOrigin] = useState("");
  const [dedicated,setDedicated] = useState(false);
  const [invitation,setInvitation] = useState<Invitation>();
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
      setInvitation(current=>current && list.some(t=>t.host===current.host && t.inviteUntil===current.expiresAt) ? current : undefined);
      return list;
    } catch {
      if (id === request.current) setStale(true);
    }
  }
  useEffect(()=>{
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

  async function issue(host: string, name: string) {
    setBusy(true); setStatus(""); setError("");
    try {
      const res = await fetch("/api/enrollment/invite", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({host,name}), signal:AbortSignal.timeout(9000),
      });
      if (res.status===401) return onExpired();
      if (res.status===409) setError("此地址已被占用，请换一个地址。");
      else if (res.status===400) setError("请检查设备名称和访问地址。");
      else {
        if (!res.ok) throw Error();
        const next: Invitation = await res.json();
        if (!/^[A-Z2-7]{26}$/.test(next.invite) || next.host!==host) throw Error();
        setInvitation(next);
      }
      await load();
    } catch {
      setError("未能获取命令。若地址已在等待接入，请取消后重试。");
      await load();
    } finally { setBusy(false); }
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
          <p>{t.inviteUntil ? "等待领取专属命令 · "+expiry(t.inviteUntil)+" 到期" : t.pending ? "等待电脑接入 · 5 分钟内有效" : "可接入"}</p>
        </div>}
      {t.claimed && t.name && !t.revokedAt && <button className={styles.revoke}
        disabled={busy} onClick={()=>authorize(t.host,"revoke")}>撤销访问</button>}
      {t.pending && <button disabled={busy} onClick={()=>authorize(t.host,"cancel")}>取消授权</button>}
      {open && code && !t.claimed && !t.pending &&
        <button className="primary" disabled={busy} onClick={()=>authorize(t.host,"approve")}>确认接入</button>}
    </div>)}
    {stale && <p role="alert">无法更新连接状态，稍后自动重试</p>}
    {open && !code && <div className={styles.setup}>
      {zone && <div className={styles.tabs} role="group" aria-label="接入方式">
        {["通用命令","专属命令"].map((title,i)=>
          <button key={title} disabled={busy} aria-pressed={dedicated===(i===1)}
            onClick={()=>{setDedicated(i===1); setStatus("");setError("");}}>{title}</button>)}
      </div>}
      {dedicated && zone ? invitation ? <>
        <InstallCommands key={invitation.expiresAt} origin={origin} invitation={invitation} disabled={stale || busy}/>
        <button disabled={busy} onClick={()=>setInvitation(undefined)}>为其他电脑生成命令</button>
      </> : <>
        <p>先分配地址，再到新电脑执行命令。无需再次确认，15 分钟内有效。</p>
        <DeviceForm zone={zone} busy={busy || stale} submit={issue} label="生成专属命令"/>
      </> : <InstallCommands origin={origin} disabled={busy}/>}
    </div>}
    {open && !zone && !stale && !targets.some(t=>!t.claimed&&!t.pending) &&
      <p>暂无空闲入口。重新连接已登记的电脑可直接重跑安装命令。</p>}
    <button className={styles.toggle} aria-expanded={open}
      onClick={()=>{setOpen(!open);setStatus("");setError("");}}>{open?"收起":code?"核对接入请求":"接入电脑"}</button>
    <p role="status">{status}</p><div role="alert">{error}</div>
  </section>;
}
