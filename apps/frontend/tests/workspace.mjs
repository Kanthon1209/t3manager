// Exercise the gateway's two real scripts under separate browser origins.
// The Go tests and the FRP smoke test verify the response headers and routing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

if (process.env.GITHUB_ACTIONS !== "true" && !process.env.TEST_CHROME) process.exit(0);
const browser = await chromium.launch(process.env.TEST_CHROME
  ? {executablePath: process.env.TEST_CHROME} : {channel: "chrome"});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const source = file => readFile(new URL("../../../internal/gateway/" + file, import.meta.url), "utf8");
  const shell = await source("workspace.html");
  const script = await source("navigation.js");
  const address = "https://desk.pc.example.org";
  let workspace = "https://ws-first.pc.example.org";
  let id = "12";
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === address) return route.fulfill({
      contentType:"text/html",
      headers: {"Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; script-src 'nonce-test'; style-src 'unsafe-inline'; frame-src "+workspace},
      body: shell.replaceAll("WORKSPACE_ORIGIN",workspace).replaceAll("DEVICE_ID",id).replaceAll("SCRIPT_NONCE","test")
    });
    if (url.origin !== workspace) return route.abort();
    assert.equal(url.search, "");
    assert.equal(route.request().headers().referer, undefined);
    return route.fulfill({
      contentType: "text/html",
      headers: {"Content-Security-Policy":"frame-ancestors "+address,"X-Frame-Options":"DENY"},
      body: '<!doctype html><head><script>'+script.replaceAll("PUBLIC_ORIGIN",address)+'</script></head><body>Workspace</body>'
    });
  });
  const child = () => page.frames().find(frame => frame.url().startsWith(workspace+"/"));
  await page.goto(address+"/pair?device=12#token=demo-key");
  assert.equal(page.url(), address+"/pair");
  assert.equal(child().url(), workspace+"/pair#token=demo-key");
  await child().evaluate(() => {
    localStorage.setItem("saved", "first");
    history.replaceState({}, "", "/draft/abc?private=1#private");
  });
  await page.waitForURL(address+"/draft/abc");
  await child().evaluate(() => history.pushState({}, "", "/projects/second"));
  await page.waitForURL(address+"/projects/second");
  await page.goBack();
  await page.waitForURL(address+"/draft/abc");
  await page.goForward();
  await page.waitForURL(address+"/projects/second");
  await page.reload();
  assert.equal(child().url(), workspace+"/projects/second");
  assert.equal(await child().evaluate(() => localStorage.getItem("saved")), "first");
  await page.evaluate(() => window.postMessage({type:"tm-navigation",path:"/spoofed"},location.origin));
  await child().evaluate(() => parent.postMessage({type:"tm-navigation",path:"//other.example.org"},"*"));
  await page.waitForLoadState("networkidle");
  assert.equal(page.url(),address+"/projects/second");
  id = "13";
  workspace = "https://ws-second.pc.example.org";
  for (const suffix of ["?device=12#token=demo-key", "#token=demo-key"]) {
    await page.goto(address+"/pair"+suffix);
    assert.equal(child().url(), workspace+"/pair");
    assert.equal(await child().evaluate(() => localStorage.getItem("saved")), null);
  }
  assert.deepEqual(errors,[]);
  console.log("Custom address, browser navigation, pairing and storage isolation verified");
} finally {
  await browser.close();
}
