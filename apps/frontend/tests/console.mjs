// Exercise the exported app in CI against an in-memory API, with no real accounts or tunnels.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { resolve } from "node:path";

if (process.env.GITHUB_ACTIONS !== "true" && !process.env.TEST_CHROME) process.exit(0);
const browser = await chromium.launch(process.env.TEST_CHROME
  ? {executablePath: process.env.TEST_CHROME} : {channel: "chrome"});
try {
  const origin = "https://console.example.org";
  const zone = "work.example.org";
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let signedIn = false;
  let unavailable = false;
  const devices = [
    {id: 12, revision: 1, host: "desk." + zone, workspace: "ws-test." + zone, name: "办公电脑", claimed: true, connection: "online"},
    {id: 14, revision: 1, name: "笔记本", host: "laptop." + zone, claimed: true, connection: "offline"},
    {id: 13, revision: 1, host: "old." + zone, name: "旧电脑", claimed: true, revokedAt: new Date().toISOString()},
  ];
  const code = "abcdef12".repeat(4);
  const launcher = "& { 'https://nodejs.org/dist/'; '" + origin + "/install.ps1' }";
  let failOnce = true;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {origin});
  let approved;
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    const method = req.method();
    if (path === "/api/installers/windows") {
      return route.fulfill({json: ["x64", "arm64"].map(arch => ({
        arch, version: "1.2.3", bytes: 420000000, file: "T3-Manager-Offline-1.2.3-" + arch + ".msi"
      }))});
    }
    if (path === "/win") {
      assert.equal(req.url(), origin + "/win");
      if (failOnce) {
        failOnce = false;
        return route.fulfill({contentType: "text/plain", body: launcher.slice(0,-1)});
      }
      return route.fulfill({contentType: "text/plain", body: launcher});
    }
    if (path === "/api/session") {
      if (method !== "GET") signedIn = method === "POST";
      return route.fulfill(signedIn
        ? {json: {username: "admin", version: "test", expiresAt: new Date(Date.now() + 3600000).toISOString()}}
        : {status: method === "DELETE" ? 204 : 401});
    }
    if (path === "/api/enrollment" && method === "GET") {
      return route.fulfill(unavailable ? {status: 503} : {json: devices, headers: {"X-Workspace-Zone": zone}});
    }
    if (path === "/api/enrollment/invite") {
      const {name, host} = req.postDataJSON();
      const expiresAt = new Date(Date.now() + 900000).toISOString();
      devices.push({name, host, pending: true, pendingUntil: expiresAt, inviteUntil: expiresAt});
      return route.fulfill({json: {host, invite: "A".repeat(26), expiresAt}});
    }
    if (path === "/api/enrollment") {
      const data = req.postDataJSON();
      if (method === "POST") approved = data;
      if (method === "DELETE") {
        const index = devices.findIndex(t => t.host === data.host);
        assert.equal(data.pendingUntil,devices[index].pendingUntil);
        if (devices[index].transfer) { delete devices[index].pendingUntil; delete devices[index].transfer; delete devices[index].inviteUntil; }
        else devices.splice(index, 1);
      }
      return route.fulfill({status: 204});
    }
    if (path === "/api/enrollment/manage") {
      const d = devices[0];
      const {action,host,id,revision,name,address} = req.postDataJSON();
      assert.deepEqual([host,id,revision],[d.host,d.id,d.revision]);
      if (action === "transfer") {
        d.transfer = true;
        d.pendingUntil = d.inviteUntil = new Date(Date.now()+900000).toISOString();
        return route.fulfill({json:{host,invite:"B".repeat(26),expiresAt:d.inviteUntil}});
      }
      if (action === "pause") d.pausedAt = new Date().toISOString();
      if (action === "resume") delete d.pausedAt;
      if (action === "edit") Object.assign(d,{name,host:address});
      if (action === "revoke") d.revokedAt = new Date().toISOString();
      d.revision++;
      return route.fulfill({status: 204});
    }
    if (path === "/" || path.startsWith("/_next/static/") || path === "/icon.svg" || path === "/favicon.svg") {
      return route.fulfill({path: resolve("out", path === "/" ? "index.html" : path.slice(1))});
    }
    return route.fulfill({status: 404});
  });

  const click = name => page.getByRole("button", {name, exact: true}).click();
  const dialog = page.getByRole("dialog");
  const rows = page.locator("main ul > li");
  const fit = async () => assert.equal(await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll("dialog[open]")].every(el => el.scrollWidth <= el.clientWidth + 1)), true);
  await page.goto(origin + "/#pair=" + code + "&computer=Desk&os=win32");
  const favicon = page.locator('head link[rel="icon"][type="image/svg+xml"]');
  assert.equal(await favicon.getAttribute("href"), "/favicon.svg");
  const mark = await page.evaluate(async () => (await fetch("/favicon.svg")).text());
  assert.match(mark, /<rect [^>]*fill="#000"/);
  assert.match(mark, /<path [^>]*fill="#fff"/);
  await page.getByLabel("账号", {exact: true}).fill("admin");
  await page.getByLabel("密码", {exact: true}).fill("example");
  await click("登录");
  await dialog.getByText(code).waitFor();
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(await dialog.getByPlaceholder("办公电脑").inputValue(),"Desk");
  assert.equal(await dialog.getByPlaceholder("office").inputValue(),"desk-2");
  await dialog.getByPlaceholder("办公电脑").fill("新电脑");
  await dialog.getByPlaceholder("office").fill("NEW");
  await click("确认接入");
  await dialog.waitFor({state: "hidden"});
  assert.deepEqual(approved, {host: "new." + zone, name: "新电脑", code});
  await page.getByRole("link", {name: "进入工作区"}).waitFor();
  assert.equal(await page.getByRole("link", {name: "进入工作区"}).getAttribute("href"), "https://desk." + zone + "/");
  assert.equal(await rows.count(), 2);
  await page.getByRole("searchbox").fill("LAPTOP.");
  assert.equal(await rows.count(), 1);
  await page.getByRole("searchbox").clear();
  await page.getByRole("button", {name: /^已解绑/}).click();
  await rows.getByText("旧电脑").waitFor();
  await page.getByRole("button", {name: /^全部/}).click();
  await fit();

  await page.setViewportSize({width: 360, height: 740});
  await fit();
  for (const prefix of ["home", "studio"]) {
    await click("接入电脑");
    await click("Windows");
    await click("复制命令");
    for (const arch of ["x64", "ARM64"]) {
      const file = "T3-Manager-Offline-1.2.3-" + arch.toLowerCase() + ".msi";
      const link = dialog.getByRole("link", {name: "下载 " + arch});
      assert.equal(await link.getAttribute("download"), file);
      assert.equal(await link.getAttribute("href"), "/api/installers/windows/" + file);
      assert.equal(await dialog.getByRole("link", {name: arch + " SHA-256"}).getAttribute("href"),
        "/api/installers/windows/" + file + ".sha256");
    }
    const short = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(short.length <= 70 && short === "irm " + origin + "/win -MaximumRedirection 0 | iex");
    assert.equal(await dialog.locator("code").innerText(), short);
    await fit();
    await click("下载失败？改用备用命令");
    if (prefix === "home") await click("加载失败，点击重试");
    await click("复制命令");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), launcher);
    await dialog.getByText("查看完整命令").click();
    assert.equal(await dialog.locator("code").innerText(), launcher);
    await fit();
    await click("快速邀请 · 预先指定名称和地址");
    await dialog.getByPlaceholder("办公电脑").fill(prefix);
    await dialog.getByPlaceholder("office").fill(prefix);
    await click("生成邀请");
    await dialog.getByText(prefix + "." + zone, {exact: true}).waitFor();
    await dialog.getByText(/tm logout/).waitFor();
    await click("Windows");
    await click("复制命令");
    assert.equal(await dialog.locator("a[download]").count(), 0);
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /T3Invite='A{26}'/);
    await click("下载失败？改用备用命令");
    await click("复制命令");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
      "& { $T3Invite='" + "A".repeat(26) + "'; " + launcher + " }");
    await click("macOS / Linux");
    assert.match(await dialog.locator("code").innerText(), /T3_INVITE=A{26} sh$/);
    await fit();
    await page.keyboard.press("Escape");
    await dialog.waitFor({state: "hidden"});
  }
  await rows.filter({hasText: "home."}).getByText("查看命令").click();
  await dialog.getByText("home." + zone, {exact: true}).waitFor();
  await click("关闭");
  await page.reload();
  await rows.getByText("home", {exact: true}).waitFor();
  assert.equal(await page.getByText("查看命令").count(), 0);
  await click("查看 home 的详情");
  await click("取消授权");
  await click("确认取消授权");
  await rows.getByText("home", {exact: true}).waitFor({state: "hidden"});
  unavailable = true;
  await click("刷新状态");
  await page.getByText(/无法更新设备状态/).waitFor();
  assert.equal(await page.getByRole("link", {name: "进入工作区"}).count(), 0);
  unavailable = false;
  await click("重试");
  await page.getByRole("link", {name: "进入工作区"}).waitFor();
  await click("查看 办公电脑 的详情");
  await click("暂停访问");
  await click("确认暂停");
  await rows.getByText("已暂停",{exact:true}).waitFor();
  assert.equal(await page.getByRole("link",{name:"进入工作区"}).count(),0);
  await click("查看 办公电脑 的详情");
  await click("恢复访问");
  await click("确认恢复");
  await page.getByRole("link",{name:"进入工作区"}).waitFor();
  await click("查看 办公电脑 的详情");
  await click("编辑名称和地址");
  await dialog.getByPlaceholder("办公电脑").fill("工作电脑");
  await dialog.getByPlaceholder("office").fill("office");
  await click("保存修改");
  await rows.getByText("office."+zone,{exact:true}).waitFor();
  await click("查看 工作电脑 的详情");
  await click("换绑到新电脑");
  await click("生成换绑邀请");
  await dialog.getByText("office."+zone,{exact:true}).waitFor();
  await click("关闭");
  await rows.getByText("等待新电脑接入").waitFor();
  await click("查看 工作电脑 的详情");
  await click("取消授权");
  await click("确认取消授权");
  await rows.getByText("等待新电脑接入").waitFor({state:"hidden"});
  await click("查看 工作电脑 的详情");
  await click("解除绑定");
  assert.equal(devices[0].revokedAt, undefined);
  await click("确认解绑");
  await rows.getByText("工作电脑", {exact: true}).waitFor({state: "hidden"});
  await click("退出登录");
  await page.getByRole("heading", {name: "登录"}).waitFor();
  assert.deepEqual(errors, []);
  console.log("Console desktop and mobile interaction checks passed");
} finally {
  await browser.close();
}
