import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icons";
import DeviceList from "./DeviceList";
import DeviceForm from "./DeviceForm";
import DeviceDetails from "./DeviceDetails";
import Dialog from "./Dialog";
import InstallCommands, { expiry, type Invitation } from "./InstallCommands";
import { useDevices, type Target } from "./useDevices";
import styles from "./enrollment.module.css";

const confirmations = {
  cancel: ["取消授权", "邀请立即失效。取消换绑会保留原电脑。", "确认取消授权"],
  revoke: ["解除绑定", "将断开所有工作区连接，原凭据永久失效，释放此地址。电脑上的文件和聊天记录会保留。", "确认解绑"],
  pause: ["暂停访问", "已打开的连接将断开。地址和设备凭据会保留，随时可以恢复。", "确认暂停"],
  resume: ["恢复访问", "将允许这台电脑使用原凭据重新连接。", "确认恢复"],
  transfer: ["换绑到新电脑", "新电脑领取邀请前，当前电脑继续工作。领取后旧凭据立即失效，新电脑使用同一地址和独立工作区。文件和聊天记录不会迁移。", "生成换绑邀请"],
};
const titles = {
  setup: "接入电脑", pair: "确认接入", details: "设备详情", edit: "编辑设备",
  command: "快速邀请", invite: "快速邀请",
};
type Action = "invite" | "approve" | "edit" | keyof typeof confirmations;
type Panel = { view: keyof typeof titles | keyof typeof confirmations; host?: string; code?: string;
  id?: number; revision?: number; pendingUntil?: string; computer?: string; system?: string };
const notices = {
  approve: "已确认接入，请保持电脑终端运行，等待领取配置。",
  edit: "设备信息已更新。", pause: "已暂停访问，正在断开连接。", resume: "已恢复访问，等待电脑连接。",
  cancel: "已取消授权。", revoke: "已解除绑定，旧凭据已失效。",
};

export default function Enrollment({onExpired}: {onExpired: () => void}) {
  const {targets, loading, stale, updated, zone, load, invites, setInvites, notice, setNotice} = useDevices(onExpired);
  const [panel, setPanel] = useState<Panel>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const write = useRef<AbortController | null>(null);

  function show(view: Panel["view"], host?: string, device?: Target) {
    setError("");
    setPanel({view, host, id: device?.id, revision: device?.revision, pendingUntil: device?.pendingUntil});
  }

  useEffect(() => {
    const readCode = () => {
      const fields = new URLSearchParams(location.hash.slice(1));
      const match = /^([0-9a-f]{32})$/.exec(fields.get("pair") || "");
      if (!match || write.current) return;
      history.replaceState(history.state, "", location.pathname + location.search);
      setError("");
      const computer = (fields.get("computer") || "").replace(/[\x00-\x1f\x7f]/g,"").trim().slice(0,48);
      const systems: Record<string,string> = {win32:"Windows", darwin:"macOS", linux:"Linux"};
      const os = fields.get("os") || "";
      setPanel({view: "pair", code: match[1], computer, system: Object.hasOwn(systems,os) ? systems[os] : undefined});
    };
    readCode();
    window.addEventListener("hashchange", readCode);
    return () => window.removeEventListener("hashchange", readCode);
  }, [busy]);

  useEffect(() => () => { write.current?.abort(); write.current = null; }, []);

  async function submit(action: Action, host: string, name?: string, address?: string) {
    if (write.current || stale) return;
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setNotice("");
    setError("");
    const timer = window.setTimeout(() => controller.abort(), 9000);
    try {
      const management = action !== "invite" && action !== "approve" && action !== "cancel";
      const suffix = management ? "/manage" : action === "invite" ? "/invite" : "";
      const res = await fetch("/api/enrollment" + suffix, {
        method: action === "cancel" ? "DELETE" : "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(management ? {host, id: panel?.id, revision: panel?.revision, action, name, address} : action === "cancel" ? {host, pendingUntil: panel?.pendingUntil} : {host, name, code: panel?.code}),
        signal: controller.signal,
      });
      if (res.status === 401) return onExpired();
      if (res.status === 409) {
        setError(action === "invite" || action === "edit" ? "地址已占用或设备状态已改变，请刷新后重试。" : action === "approve"
          ? "地址或编号已使用，请更换地址或重新发起接入。" : "设备状态已改变，请重新查看。");
      } else if (res.status === 400) setError("请检查设备名称和访问地址。");
      else if (!res.ok) throw Error();
      else {
        if (action === "invite" || action === "transfer") {
          const item: Invitation = await res.json();
          if (item.host !== host || !/^[A-Z2-7]{26}$/.test(item.invite) || !Number.isFinite(Date.parse(item.expiresAt))) throw Error();
          setInvites(items => [...items.filter(i => i.host !== host), item]);
          show("command", host);
        } else {
          setInvites(items => items.filter(i => i.host !== host));
          setPanel(undefined);
          setNotice(notices[action]);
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

  const target = targets.find(t => t.host === panel?.host && (panel?.id
    ? t.id === panel.id && t.revision === panel.revision : !t.revokedAt));
  const confirmation = panel && Object.hasOwn(confirmations,panel.view) ? panel.view as keyof typeof confirmations : undefined;
  const suggested = panel?.computer?.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,32).replace(/^-+|-+$/g,"");
  const base = suggested && !suggested.startsWith("ws-") ? suggested : "pc-" + panel?.code?.slice(0,6);
  const taken = (label:string) => targets.some(t=>!t.revokedAt && t.host===label+"."+zone);
  let prefix=base;
  for (let n=2; taken(prefix); n++) prefix=base.slice(0,26)+"-"+n;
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
    {panel && <Dialog title={confirmation ? confirmations[confirmation][0] : titles[panel.view as keyof typeof titles]} busy={busy} close={() => setPanel(undefined)}>
      {stale && retry}
      {!updated && !stale && <p>正在获取设备…</p>}
      {view === "setup" && <>
        <p>在电脑上运行一次。新电脑会请求确认，已绑定电脑自动更新并重连。</p>
        <InstallCommands disabled={busy}/>
        {updated && !zone && !available.length && <p>暂无空闲入口，仅可重连已登记电脑。</p>}
        {zone && <button className={styles.advanced} disabled={disabled} onClick={() => show("invite")}>快速邀请 · 预先指定名称和地址</button>}
      </>}
      {view === "invite" && zone && <>
        <p>持有命令的人可以在 15 分钟内领取一次，无需再次确认。请只交给目标电脑。</p>
        <DeviceForm zone={zone} busy={disabled} submit={(host, name) => submit("invite", host, name)} label="生成邀请"/>
      </>}
      {view === "pair" && <>
        <p>{panel.system && panel.system+" · "}请核对电脑终端里的编号。设备名称由电脑提供，可在下方修改。</p>
        <code className={styles.command}>{panel.code}</code>
        {zone && <DeviceForm key={panel.code} initialName={panel.computer || "我的电脑"} initialPrefix={prefix} zone={zone} busy={disabled} submit={(host, name) => submit("approve", host, name)}/>}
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
        open={action => show(action, target.host, target)}/> : <p>此授权已结束。</p>)}
      {view === "edit" && (target && !target.revokedAt && zone ?
        <DeviceForm editing zone={zone} initialName={target.name} initialPrefix={target.host.split(".")[0]}
          busy={disabled} label="保存修改" submit={(address,name)=>submit("edit",target.host,name,address)}/> :
        <p>设备状态已改变，请重新查看。</p>)}
      {confirmation && (target && (confirmation === "cancel" ? (target.pending || target.transfer) && target.pendingUntil === panel.pendingUntil : target.id && !target.revokedAt) ? <>
        <strong>{target.name} · {target.host}</strong>
        <p>{confirmations[confirmation][1]}</p>
        <div className={styles.buttons}>
          <button className="secondary" disabled={busy} onClick={() => show("details", target.host,target)}>返回</button>
          <button className={confirmation==="resume" || confirmation==="transfer" ? "primary" : "danger"}
            disabled={disabled} onClick={() => submit(confirmation,target.host)}>{confirmations[confirmation][2]}</button>
        </div>
      </> : <p>设备状态已改变，请重新查看。</p>)}
      {error && <p role="alert">{error}</p>}
    </Dialog>}
  </>;
}
