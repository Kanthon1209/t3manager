import "./theme.css";
import type { Metadata } from "next";
export const metadata: Metadata = {
  title: "T3 Manager · 设备管理",
  description: "管理设备与远程工作区",
  robots: { index: false, follow: false },
};
export default function RootLayout({children}: {children: React.ReactNode}) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
