"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Enrollment from "../features/enrollment/Enrollment";
import Login from "../features/session/Login";
import { Brand, Icon } from "../features/Icons";
import styles from "./overview.module.css";

type Session = { username: string; expiresAt: string; version: string };

async function readSession(signal: AbortSignal): Promise<Session | null> {
  const response = await fetch("/api/session", {cache: "no-store", signal});
  if (response.status === 401) return null;
  if (!response.ok) throw Error();
  return response.json();
}

export default function Home() {
  const [session, setSession] = useState<Session | null>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const expire = useCallback(() => {
    setSession(null);
    setMessage("登录已过期，请重新登录");
  }, []);

  useEffect(() => {
    let active = true;
    readSession(AbortSignal.timeout(10000)).then(value => {
      if (active) setSession(value);
    }).catch(() => {
      if (!active) return;
      setMessage("连接失败，请检查网络后登录");
      setSession(null);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(expire, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [session, expire]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify(Object.fromEntries(form)), signal: AbortSignal.timeout(12000),
      });
      if (res.status === 429) setMessage("尝试次数过多，请一分钟后重试");
      else if (res.status === 401) setMessage("账号或密码错误");
      else {
        const next = res.ok && await readSession(AbortSignal.timeout(10000));
        if (next) setSession(next);
        else setMessage("登录失败，请稍后重试");
      }
    } catch { setMessage("连接失败，请检查网络后重试"); }
    finally { setBusy(false); }
  }

  async function logout() {
    setBusy(true);
    try {
      const res = await fetch("/api/session", {method: "DELETE", signal: AbortSignal.timeout(10000)});
      if (!res.ok && res.status !== 401) throw Error();
      setMessage("");
      setSession(null);
    } catch { setMessage("退出失败，请重试"); }
    finally { setBusy(false); }
  }

  if (session === undefined) return <main className={styles.loading} role="status"><Brand/>正在连接…</main>;
  if (!session) return <Login login={login} message={message} busy={busy}/>;
  return <div className={styles.shell}>
    <header className={styles.header}>
      <Brand/>
      <div className={styles.account}>
        <span className={styles.avatar} aria-hidden="true">{Array.from(session.username)[0]?.toUpperCase()}</span>
        <span className={styles.user}>{session.username}</span>
        <button onClick={logout} disabled={busy} aria-label="退出登录" title="退出登录">
          <Icon name="exit"/><span>退出登录</span>
        </button>
      </div>
    </header>
    <main>
      {message && <p role="alert">{message}</p>}
      <Enrollment onExpired={expire}/>
    </main>
    <footer>
      <span>T3 Manager v{session.version}</span>
      <span>{session.username} · 登录有效至 <time dateTime={session.expiresAt}>
        {new Date(session.expiresAt).toLocaleString("zh-CN", {hour12: false, dateStyle: "short", timeStyle: "short"})}
      </time></span>
    </footer>
  </div>;
}
