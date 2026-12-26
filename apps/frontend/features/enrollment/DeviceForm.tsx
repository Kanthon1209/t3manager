import {useState} from "react";
import styles from "./enrollment.module.css";

type Props = {
  zone: string;
  label?: string;
  busy: boolean;
  submit: (host: string, name: string) => void;
};

export default function DeviceForm({zone, busy, submit, label="确认接入"}: Props) {
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const valid = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/.test(prefix) && !prefix.startsWith("xn--");
  return <form className={styles.form} onSubmit={event=>{
    event.preventDefault();
    if (!busy && valid && name.trim()) submit(prefix+"."+zone, name.trim());
  }}>
    <label>设备名称
      <input required maxLength={48} disabled={busy} placeholder="办公电脑" value={name}
        onChange={event=>setName(event.target.value)} />
    </label>
    <label>访问地址
      <span className={styles.address}>
        <input required autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={32}
          disabled={busy} placeholder="office" value={prefix} onChange={event=>setPrefix(event.target.value.trim().toLowerCase())} />
        <span>.{zone}</span>
      </span>
    </label>
    <p role={prefix && !valid ? "alert" : undefined}>{prefix && !valid ? "请使用小写字母和数字，连字符只能放在中间，不能以 xn-- 开头。" :
      "领取后地址将绑定这台电脑，撤销后也不能重复使用。"}</p>
    <button className="primary" disabled={busy || !valid || !name.trim()}>{label}</button>
  </form>;
}
