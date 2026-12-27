import { useEffect, useState } from "react";
import { Icon } from "../Icons";
import styles from "./enrollment.module.css";

type Installer = {arch: "x64" | "arm64"; version: string; file: string; bytes: number};
const endpoint = "/api/installers/windows";

export default function WindowsDownloads() {
  const [packages, setPackages] = useState<Installer[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    fetch(endpoint, {signal: controller.signal, cache: "no-store"})
      .then(response => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then(data => { if (!controller.signal.aborted) setPackages(data); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);

  if (failed) return <button onClick={() => setAttempt(n => n + 1)}>离线安装包加载失败，点击重试</button>;
  if (!packages.length) return null;
  return <section className={styles.downloads} aria-label="Windows 离线安装包">
    <strong>离线安装包</strong> <span>MSI · v{packages[0].version}</span>
    <div className={styles.packages}>
      {packages.map(pkg => {
        const url = endpoint + "/" + encodeURIComponent(pkg.file);
        const arch = pkg.arch === "x64" ? "x64" : "ARM64";
        return <div key={arch}>
          <a href={url} download={pkg.file}>
            <Icon name="download"/>下载 {arch}
          </a>
          <span>{Math.round(pkg.bytes / 1e6)} MB</span>
          <a href={url + ".sha256"} download={pkg.file + ".sha256"} aria-label={arch + " SHA-256"}>SHA-256</a>
        </div>;
      })}
    </div>
    <p>Intel 和 AMD 电脑选 x64，骁龙电脑选 ARM64。{packages[0].version === "0.14.0"
      ? "双击后输入 1 可离线安装组件，按 Enter 可联网接入。"
      : "双击即可离线安装组件和 tm。联网后打开新终端，运行 tm login 接入。"}</p>
  </section>;
}
