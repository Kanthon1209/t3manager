import styles from "./enrollment.module.css";

export type Target = {
  host: string;
  name?: string;
  revokedAt?: string;
  pending: boolean;
  inviteUntil?: string;
  claimed: boolean;
  connection: "unregistered" | "online" | "offline" | "unavailable" | "unknown";
  checkedAt?: string;
  lastSeen?: string;
};

const labels = {
  online: "在线",
  offline: "离线 · 隧道未连接",
  unavailable: "工作区不可用",
  unknown: "状态未知",
};

function timestamp(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

export default function Connection({target, stale}: {target: Target; stale: boolean}) {
  const state = stale || !target.connection || target.connection === "unregistered" ? "unknown" : target.connection;
  const last = state === "online" ? target.checkedAt : target.lastSeen;
  return <>
    <div className={styles.identity}>
      <div className={styles.name}>
        <strong>{target.name || target.host}</strong>
        <span className={styles.connection} data-state={state}>{labels[state]}</span>
      </div>
      <p>{target.name ? target.host : "已登记"}{last && <> · {state === "online" ? "检查于" : "上次在线"} <time dateTime={last}>{timestamp(last)}</time></>}</p>
    </div>
    {state === "online" && <a className={styles.workspace} href={`https://${target.host}/`}
      target="_blank" rel="noopener noreferrer">进入工作区 <span aria-hidden="true">↗</span></a>}
  </>;
}
