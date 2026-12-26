import { useState, type FormEvent } from "react";
import { Brand, Icon } from "../Icons";
import metadata from "../../package.json";
import styles from "./login.module.css";

type Props = {
  busy: boolean;
  message: string;
  login: (event: FormEvent<HTMLFormElement>) => void;
};

export default function Login({busy, message, login}: Props) {
  const [visible, setVisible] = useState(false);
  return <main className={styles.login}>
    <div className={styles.content}>
      <Brand/>
      <h1>登录</h1>
      <p>使用管理员账号登录</p>
      <form onSubmit={event => { setVisible(false); login(event); }} method="post">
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
