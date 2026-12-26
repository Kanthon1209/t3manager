import { useCallback, useEffect, useRef, useState } from "react";
import type { Invitation } from "./InstallCommands";

export type Target = {
  id?: number;
  revision?: number;
  workspace?: string;
  pausedAt?: string;
  transfer?: boolean;
  host: string;
  name?: string;
  revokedAt?: string;
  pending: boolean;
  pendingUntil?: string;
  inviteUntil?: string;
  claimed: boolean;
  connection: "unregistered" | "online" | "offline" | "unavailable" | "unknown";
  checkedAt?: string;
  lastSeen?: string;
};

export function useDevices(onExpired: () => void) {
  const [targets, setTargets] = useState<Target[]>([]);
  const [zone, setZone] = useState("");
  const [updated, setUpdated] = useState<Date>();
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [notice, setNotice] = useState("");
  const last = useRef<Target[]>([]);
  const request = useRef<AbortController | null>(null);
  const pending = targets.some(t => t.pending || t.transfer);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("/api/enrollment", {cache: "no-store", signal: controller.signal});
      if (request.current !== controller) return;
      if (res.status === 401) return onExpired();
      if (!res.ok) throw Error();
      const list: Target[] = await res.json();
      if (request.current !== controller) return;
      const waiting = new Set(last.current.filter(t => t.pending || t.transfer).map(t => t.host));
      const joined = list.filter(t => waiting.has(t.host) && t.claimed && !t.revokedAt && !t.transfer && !last.current.some(old => old.id === t.id && old.transfer));
      if (joined.length) setNotice(joined.map(t => t.name || t.host).join("、") + " 已接入，请在电脑终端完成 T3 配对。");
      last.current = list;
      setTargets(list);
      setZone(res.headers.get("X-Workspace-Zone") || "");
      setInvites(items => items.filter(item => list.some(t =>
        (t.pending || t.transfer) && t.host === item.host && t.inviteUntil === item.expiresAt)));
      setUpdated(new Date());
      setStale(false);
    } catch {
      if (request.current === controller) setStale(true);
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [onExpired]);

  useEffect(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  useEffect(() => {
    const refresh = () => {
      if (!document.hidden && !request.current) void load();
    };
    const timer = setInterval(refresh, pending ? 4000 : 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [pending, load]);

  useEffect(() => {
    if (!invites.length) return;
    const next = Math.min(...invites.map(i => Date.parse(i.expiresAt)));
    const timer = setTimeout(() => {
      setInvites(items => items.filter(i => Date.parse(i.expiresAt) > Date.now()));
    }, Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [invites]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  return { targets, zone, updated, stale, loading, load, invites, setInvites, notice, setNotice };
}
