"use client";

import { useEffect, useState, type FormEvent } from "react";
import Enrollment from "../features/enrollment/Enrollment";
import overview from "./overview.module.css";
import styles from "./login.module.css";
import metadata from "../package.json";

type Session = { username: string; expiresAt: string; devices: number; version: string };
const paths = {
  eye: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  hidden: "M3 3l18 18M9 5.5 12 5c7 0 10 7 10 7a17 17 0 0 1-3 4M5 8a19 19 0 0 0-3 4s3 7 10 7l4-.7",
  display: "M2 4h20v13H2zM8 21h8m-4-4v4",
  refresh: "M20 4v6h-6M4 20v-6h6M4.5 9a8 8 0 0 1 14-2L20 10M4 14l1.5 3a8 8 0 0 0 14-2",
};
function Icon({name}:{name:keyof typeof paths}) {
  return <svg viewBox="0 0 24 24" fill="none" width="19" height="19" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
function Brand() {
  return <div className="brand"><img src="/icon.svg" width="38" height="38" alt=""/>T3 Manager</div>;
}

export default function Home() {
  const [session,setSession] = useState<Session|null>(null);
  const [revision,setRevision]=useState(0);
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
        <Brand/>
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
          <button type="submit" className="primary" disabled={busy}>{busy ? "请稍候…" : "登录"}</button>
        </form>
        <footer><span>简体中文</span><span>T3 Manager v{metadata.version}</span></footer>
      </div>
    </main>;
  }
  async function refreshOverview() {
    setBusy(true);
    setMessage("");
    try {
      if (!await refresh()) setMessage("登录已过期，请重新登录");
      else setRevision(r=>r+1);
    } catch {
      setMessage("刷新失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  const expiry = new Date(session.expiresAt);
  return <div className={overview.shell}>
    <header className={overview.header}>
      <Brand/>
      <button className={overview.logout} onClick={logout} disabled={busy}>退出登录</button>
    </header>
    <main>
      <div className={overview.toolbar}>
        <h1>设备总览</h1>
        <button className="primary" disabled={busy} onClick={refreshOverview}>
          <Icon name="refresh"/>刷新状态
        </button>
      </div>
      <section className={overview.summary} aria-labelledby="device-count" aria-live="polite">
        <Icon name="display"/>
        <h2 id="device-count">
          {session.devices ? `已登记 ${session.devices} 台设备` : "暂无设备"}
        </h2>
        <p>{session.devices ? "每 15 秒自动检查连接" : "设备接入后会显示在这里"}</p>
      </section>
      <Enrollment revision={revision} count={session.devices} onChange={async()=>{await refresh();}}
        onExpired={()=>{setSession(null);setMessage("登录已过期，请重新登录");}}/>
      <div role="alert">{message}</div>
      <div className={overview.account}>
        <span>当前账号 <strong>{session.username}</strong></span>
        <span>登录有效至 <time dateTime={session.expiresAt}>
          {expiry.toLocaleString("zh-CN", {hour12: false})}
        </time></span>
      </div>
    </main>
    <footer><span>简体中文</span><span>T3 Manager v{session.version}</span></footer>
  </div>;
}
