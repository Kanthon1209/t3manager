import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icons";
import DeviceList from "./DeviceList";
import DeviceForm from "./DeviceForm";
import DeviceDetails from "./DeviceDetails";
import Dialog from "./Dialog";
import InstallCommands, { expiry, type Invitation } from "./InstallCommands";
import { useDevices } from "./useDevices";
import styles from "./enrollment.module.css";

const titles = {
  setup: "接入电脑", pair: "确认接入", details: "设备详情",
  command: "专属命令", cancel: "取消授权？", revoke: "撤销访问？",
};
type Panel = { view: keyof typeof titles; host?: string; code?: string };
type Action = "invite" | "approve" | "cancel" | "revoke";

export default function Enrollment({onExpired}: {onExpired: () => void}) {
  const {targets, loading, stale, updated, zone, load, invites, setInvites, notice, setNotice} = useDevices(onExpired);
  const [panel, setPanel] = useState<Panel>();
  const [dedicated, setDedicated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const write = useRef<AbortController | null>(null);

  function show(view: Panel["view"], host?: string) {
    setError("");
    setDedicated(false);
    setPanel({view, host});
  }

  useEffect(() => {
    const readCode = () => {
      const match = /^#pair=([0-9a-f]{32})$/.exec(location.hash);
      if (!match || write.current) return;
      history.replaceState(history.state, "", location.pathname + location.search);
      setError("");
      setPanel({view: "pair", code: match[1]});
    };
    readCode();
    window.addEventListener("hashchange", readCode);
    return () => window.removeEventListener("hashchange", readCode);
  }, [busy]);

  useEffect(() => () => { write.current?.abort(); write.current = null; }, []);

  async function submit(action: Action, host: string, name?: string) {
    if (write.current || stale) return;
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setNotice("");
    setError("");
    const timer = window.setTimeout(() => controller.abort(), 9000);
    try {
      const suffix = action === "invite" || action === "revoke" ? "/" + action : "";
      const res = await fetch("/api/enrollment" + suffix, {
        method: action === "cancel" ? "DELETE" : "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({host, name, code: action === "approve" ? panel?.code : undefined}),
        signal: controller.signal,
      });
      if (res.status === 401) return onExpired();
      if (res.status === 409) {
        setError(action === "invite" ? "此地址已被占用，请换一个地址。" : action === "approve"
          ? "地址或编号已使用，请更换地址或重新发起接入。" : "设备状态已改变，请重新查看。");
      } else if (res.status === 400) setError("请检查设备名称和访问地址。");
      else if (!res.ok) throw Error();
      else {
        if (action === "invite") {
          const item: Invitation = await res.json();
          if (item.host !== host || !/^[A-Z2-7]{26}$/.test(item.invite) || !Number.isFinite(Date.parse(item.expiresAt))) throw Error();
          setInvites(items => [...items.filter(i => i.host !== host), item]);
          show("command", host);
        } else {
          setInvites(items => items.filter(i => i.host !== host));
          setPanel(undefined);
          setNotice(action === "approve" ? "已确认接入，请保持电脑终端运行，等待领取配置。" :
            action === "cancel" ? "已取消授权。" : "已撤销访问，正在断开连接。");
        }
        if (action === "invite" || action === "approve") setRevision(value => value + 1);
      }
    } catch {
      setError(action === "invite" ? "未能获取命令。若地址已在等待接入，请取消授权后重试。" : "操作结果未知，请刷新状态后查看。");
    } finally {
      clearTimeout(timer);
      if (write.current === controller) {
        write.current = null;
        setBusy(false);
        void load();
      }
    }
  }

  const target = targets.find(t => t.host === panel?.host);
  const invitation = invites.find(item => item.host === panel?.host);
  const available = targets.filter(t => !t.claimed && !t.pending && !t.revokedAt);
  const view = panel?.view;
  const disabled = busy || stale;
  const retry = <div className={styles.warning} role="alert">
    <span>无法更新设备状态，稍后将自动重试。</span>
    <button disabled={loading} onClick={load}>重试</button>
  </div>;
  return <>
    <div className={styles.toolbar}>
      <div>
        <h1>设备总览</h1>
        <p>{updated ? `${stale ? "上次" : ""}更新于 ${expiry(updated.toISOString())}` :
          stale ? "更新失败" : "正在获取设备…"}</p>
      </div>
      <div className={styles.buttons}>
        <button className="secondary" aria-label="刷新状态" title="刷新状态" disabled={loading} onClick={load}>
          <Icon name="refresh"/><span>刷新</span>
        </button>
        <button className="primary" onClick={() => show("setup")}><Icon name="add"/>接入电脑</button>
      </div>
    </div>
    {stale && !panel && retry}
    {notice && <div className={styles.notice} role="status">
      <Icon name="check"/><span>{notice}</span>
      <button className={styles.icon} aria-label="关闭通知" onClick={() => setNotice("")}><Icon name="close"/></button>
    </div>}
    {updated && <DeviceList key={revision} targets={targets} stale={stale} invites={invites}
      open={show}/>}
    {panel && <Dialog title={titles[panel.view]} busy={busy} close={() => setPanel(undefined)}>
      {stale && retry}
      {!updated && !stale && <p>正在获取设备…</p>}
      {view === "setup" && <>
        {zone && <div className={styles.tabs} role="group" aria-label="接入方式">
          {["通用命令", "专属命令"].map((label, i) =>
            <button key={label} disabled={busy} aria-pressed={dedicated === (i === 1)}
              onClick={() => { setDedicated(i === 1); setError(""); }}>{label}</button>)}
        </div>}
        {dedicated && zone ? <>
          <p>先指定设备名称和访问地址。任何拿到命令的电脑都可以领取这个地址，15 分钟内有效，只能领取一次。</p>
          <DeviceForm zone={zone} busy={disabled} submit={(host, name) => submit("invite", host, name)} label="生成专属命令"/>
        </> : <>
          <p>先在电脑上运行，再回来确认接入。重连已有电脑也用这条命令。</p>
          <InstallCommands disabled={busy}/>
          {updated && !zone && !available.length && <p>暂无空闲入口，仅可重连已登记电脑。</p>}
        </>}
      </>}
      {view === "pair" && <>
        <p>请与自己电脑终端中的编号核对。请勿确认他人发来的链接。</p>
        <code className={styles.command}>{panel.code}</code>
        {zone && <DeviceForm key={panel.code} zone={zone} busy={disabled} submit={(host, name) => submit("approve", host, name)}/>}
        {available.length > 0 && <div className={styles.fixed}>
          <strong>{zone ? "或使用已有地址" : "选择接入地址"}</strong>
          {available.map(t => <button key={t.host} className="secondary" disabled={disabled}
            onClick={() => submit("approve", t.host)}>确认接入 {t.host}</button>)}
        </div>}
        {updated && !zone && !available.length && <p>暂无空闲入口。</p>}
        <button disabled={busy} onClick={() => setPanel(undefined)}>放弃本次接入</button>
      </>}
      {view === "command" && (invitation && !stale ?
        <InstallCommands key={invitation.expiresAt} invitation={invitation} disabled={busy}/> :
        !stale && <p>{target?.claimed ? "此电脑已接入，请在终端完成 T3 配对。" : "命令已失效，请重新生成。"}</p>)}
      {view === "details" && (target ? <DeviceDetails target={target} stale={stale} hasCommand={!!invitation}
        open={action => show(action, target.host)}/> : <p>此授权已结束。</p>)}
      {(view === "cancel" || view === "revoke") && (target && (view === "cancel" ? target.pending : target.claimed && !target.revokedAt && target.name) ? <>
        <strong>{target.name} {target.host}</strong>
        <p>{view === "cancel" ? "本次授权将立即失效。需要接入时，可以重新申请。" :
          "这台电脑的隧道和已打开的工作区将断开，原地址永远无法再次使用。"}</p>
        <div className={styles.buttons}>
          <button className="secondary" disabled={busy} onClick={() => show("details", target.host)}>返回</button>
          <button className="danger" disabled={disabled} onClick={() => submit(view, target.host)}>
            {view === "cancel" ? "确认取消授权" : "确认撤销访问"}
          </button>
        </div>
      </> : <p>设备状态已改变，请重新查看。</p>)}
      {error && <p role="alert">{error}</p>}
    </Dialog>}
  </>;
}
