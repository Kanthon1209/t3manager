import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "../Icons";
import styles from "./enrollment.module.css";

type Props = { title: string; busy: boolean; close: () => void; children: ReactNode };

export default function Dialog({title, busy, close, children}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    ref.current?.scrollTo(0, 0);
    ref.current?.querySelector("h2")?.focus();
  }, [title]);
  return <dialog ref={ref} className={styles.dialog} aria-labelledby="dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className={styles.top}>
      <h2 id="dialog-title" tabIndex={-1}>{title}</h2>
      <button className={styles.icon} aria-label="关闭" disabled={busy} onClick={close}><Icon name="close"/></button>
    </div>
    {children}
  </dialog>;
}
