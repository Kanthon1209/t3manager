"use client";

import { useEffect, useState, type FormEvent } from "react";
import Network from "./Network";
import styles from "./login.module.css";
import metadata from "../package.json";

type Session = { username: string; expiresAt: string; devices: number; version: string };
const paths = {
  eye: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  hidden: "M3 3l18 18M9 5.5 12 5c7 0 10 7 10 7a17 17 0 0 1-3 4M5 8a19 19 0 0 0-3 4s3 7 10 7l4-.7",
  display: "M2 4h20v13H2zM8 21h8m-4-4v4",
  shield: "m12 2 8 3v6q0 7-8 11-8-4-8-11V5zm-4 9 3 3 5-5",
};
function Icon({name}:{name:keyof typeof paths}) {
  return <svg viewBox="0 0 24 24" fill="none" width="19" height="19" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
export default function Home() {
  const [session,setSession] = useState<Session|null>(null);
  const [busy,setBusy] = useState(true);
  const [visible,setVisible] = useState(false);
  const [message,setMessage] = useState("");
  async function refresh() {
    const response = await fetch("/api/session", {cache:"no-store",signal:AbortSignal.timeout(10000)});
    if (response.status === 401) { setSession(null); return false; }
    if (!response.ok) throw new Error();
    setSession(await response.json());
    setMessage("");
    return true;
  }
  useEffect(()=>{
    refresh().catch(()=>setMessage("服务暂时不可用，请稍后重试")).finally(()=>setBusy(false));
  },[]);
  useEffect(()=>{
    if (!session) return;
    const timer = window.setTimeout(()=>{setSession(null);setMessage("登录已过期，请重新登录");},Math.max(0,Date.parse(session.expiresAt)-Date.now()));
    return ()=>clearTimeout(timer);
  },[session]);
  async function login(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    setBusy(true); setMessage("");
    try {
      const res=await fetch("/api/session",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.fromEntries(form)),signal:AbortSignal.timeout(12000)});
      if(res.status===429) setMessage("尝试次数过多，请一分钟后重试");
      else if(res.status===401) setMessage("账号或密码错误");
      else if(!res.ok || !await refresh()) setMessage("登录失败，请稍后重试");
      setVisible(false);
    } catch {setMessage("连接失败，请检查网络后重试");}
    finally {setBusy(false);}
  }
  async function logout(){
    setBusy(true);
    try {
      const res=await fetch("/api/session",{method:"DELETE",signal:AbortSignal.timeout(10000)});
      if(!res.ok) throw new Error();
      setMessage("");setSession(null);
    } catch {setMessage("退出失败，请重试");}
    finally {setBusy(false);}
  }
  if (!session) {
    return <main className={styles.login}>
      <div className={styles.content}>
        <div className="brand"><img src="/icon.svg" width="38" height="38" alt=""/>T3 Manager</div>
        <h1>登录</h1>
        <p>使用管理员账号登录</p>
        <form onSubmit={login} method="post">
          <div className={styles.field}>
            <input id="username" name="username" required autoComplete="username"
              placeholder=" " autoCapitalize="none" spellCheck={false} maxLength={80}/>
            <label htmlFor="username">账号</label>
          </div>
          <div className={styles.field}>
            <input id="password" name="password" required autoComplete="current-password"
              type={visible ? "text" : "password"} placeholder=" " maxLength={72}/>
            <label htmlFor="password">密码</label>
            <button type="button" aria-label={visible ? "隐藏密码" : "显示密码"}
              onClick={() => setVisible(!visible)}>
              <Icon name={visible ? "hidden" : "eye"}/>
            </button>
          </div>
          <div role="alert">{message}</div>
          <button type="submit" disabled={busy}>{busy ? "请稍候…" : "登录"}</button>
        </form>
        <footer><span>简体中文</span><span>T3 Manager v{metadata.version}</span></footer>
      </div>
    </main>;
  }
  return <div className="shell">
    <header><div className="brand"><img src="/icon.svg" width="37" height="37" alt=""/>T3 Manager</div>
      <button className="secondary" onClick={logout} disabled={busy}>退出登录</button>
    </header>
    <main>
      <section className="hero">
        <div className="eyebrow"><i/> WORKSPACE CONSOLE</div>
        <h1>设备与工作区<span>管理中心</span></h1>
        <Network/>
      </section>
      <section className="panel">
        <div className="online"><i/> 已登录 · {session.username}</div>
        <h2>设备总览</h2>
        <div className="empty"><Icon name="display"/><strong>{session.devices ? `已登记 ${session.devices} 台设备` : "暂无设备"}</strong><p>{session.devices ? "设备数量已同步" : "设备接入后将在这里显示"}</p></div>
        <p className="expiry">登录有效至 {new Date(session.expiresAt).toLocaleString("zh-CN",{hour12:false})}</p>
        <button className="primary" disabled={busy} onClick={()=>{setBusy(true);refresh().catch(()=>setMessage("刷新失败，请稍后重试")).finally(()=>setBusy(false));}}>刷新状态</button>
        <div role="alert">{message}</div>
      </section>
    </main>
    <footer><span>T3 Manager <b>v{session.version}</b></span><span><Icon name="shield"/> 仅限授权人员访问</span></footer>
  </div>;
}
