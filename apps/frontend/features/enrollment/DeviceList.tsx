import { useState } from "react";
import { Icon } from "../Icons";
import { expiry, type Invitation } from "./InstallCommands";
import type { Target } from "./useDevices";
import styles from "./devices.module.css";

const labels = {
  online: "在线", offline: "离线", unavailable: "工作区不可用", unknown: "状态未知",
  paused: "已暂停", revoked: "已解绑", pending: "待接入", available: "可接入",
};

function stateOf(t: Target, stale: boolean): keyof typeof labels {
  if (t.revokedAt) return "revoked";
  if (t.pausedAt) return "paused";
  if (t.pending) return "pending";
  if (!t.claimed) return "available";
  return stale || !t.connection || t.connection === "unregistered" ? "unknown" : t.connection;
}

function timestamp(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

function activity(t: Target, state: keyof typeof labels) {
  if (t.revokedAt) return timestamp(t.revokedAt) + " 解绑";
  if (t.pausedAt) return timestamp(t.pausedAt) + " 暂停";
  if (t.transfer) return "等待新电脑接入";
  if (t.inviteUntil) return expiry(t.inviteUntil) + " 前领取";
  if (t.pending) return "等待电脑领取配置";
  if (!t.claimed) return "等待分配";
  if (state === "online") return t.checkedAt ? timestamp(t.checkedAt) + " 检查" : "连接正常";
  if (t.lastSeen) return timestamp(t.lastSeen) + " 在线";
  return state === "offline" ? "隧道未连接" : "暂无在线记录";
}

const filters = {
  active: "全部", online: "在线", attention: "需关注", pending: "待接入", paused: "已暂停", revoked: "已解绑",
};
type Filter = keyof typeof filters;
type Props = {
  targets: Target[];
  stale: boolean;
  invites: Invitation[];
  open: (action: "details" | "command" | "setup", host: string, target?: Target) => void;
};

export default function DeviceList({targets, stale, invites, open}: Props) {
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const rows = targets.map(target => ({ target, state: stateOf(target, stale) }));
  const groups = {
    active: rows.filter(r => r.state !== "revoked"),
    online: rows.filter(r => r.state === "online"),
    attention: rows.filter(r => ["offline", "unknown", "unavailable"].includes(r.state)),
    pending: rows.filter(r => r.state === "pending" || r.target.transfer),
    paused: rows.filter(r => r.state === "paused"),
    revoked: rows.filter(r => r.state === "revoked"),
  };
  const term = query.trim().toLowerCase();
  const matches = groups[filter].filter(({target: t}) =>
    [t.name, t.host].some(text => text?.toLowerCase().includes(term)));
  const empty = filter === "active" && !term;
  return <>
    <div className={styles.tools}>
      <div className={styles.filters} role="group" aria-label="按设备状态筛选">
        {(Object.keys(filters) as Filter[]).map(key =>
          <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {filters[key]}<span>{groups[key].length}</span>
          </button>)}
      </div>
      <label className={styles.search}>
        <Icon name="search"/>
        <input type="search" aria-label="搜索设备名称或域名" placeholder="搜索设备名称或域名"
          value={query} onChange={event => setQuery(event.target.value)}/>
      </label>
    </div>
    <div className={styles.list}>
      {matches.length > 0 ? <>
        <div className={styles.head} aria-hidden="true">
          <span>设备名称与地址</span><span>状态</span><span>最近动态</span><span>操作</span>
        </div>
        <ul>
          {matches.map(({target: t, state}) => {
            const command = invites.some(i => i.host === t.host && i.expiresAt === t.inviteUntil);
            return <li className={styles.row} key={t.id ?? t.host}>
              <div className={styles.identity}>
                <span className={styles.monitor}><Icon name="display"/></span>
                <div><strong>{t.name || t.host.split(".")[0]}</strong><p>{t.host}</p></div>
              </div>
              <span className={styles.badge} data-state={state}>{labels[state]}</span>
              <span className={styles.activity}>{activity(t, state)}</span>
              <div className={styles.actions}>
                {state === "online" && <a href={`https://${t.workspace || t.host}/`} target="_blank" rel="noopener noreferrer">
                  进入工作区<Icon name="external"/>
                </a>}
                {command && !t.transfer && <button disabled={stale} onClick={() => open("command", t.host)}>查看命令</button>}
                {state === "available" && <button onClick={() => open("setup", t.host)}>接入电脑</button>}
                <button className={styles.more} title="设备详情" aria-label={`查看 ${t.name || t.host} 的详情`}
                  onClick={() => open("details", t.host, t)}><Icon name="more"/></button>
              </div>
            </li>;
          })}
        </ul>
      </> : <div className={styles.empty}>
        <Icon name={empty ? "display" : "search"}/>
        <strong>{empty ? "还没有接入电脑" : term ? "没有匹配的设备" : "此分类下暂无设备"}</strong>
        {empty ? <><p>在电脑上运行一行命令，即可连接工作区。</p>
          <button className="secondary" onClick={() => open("setup", "")}>接入电脑</button></> :
          <button className="secondary" onClick={() => { setFilter("active"); setQuery(""); }}>清除筛选</button>}
      </div>}
    </div>
  </>;
}
