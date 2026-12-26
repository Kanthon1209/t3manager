// One scheduled task owns one child. Never search for or kill processes by name.
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');

async function reachable(job, request=fetch) {
  try {
    const options = {redirect:'error', signal:AbortSignal.timeout(4000)};
    if (!job.config) {
      const response = await request('http://127.0.0.1:3773/api/auth/session',options);
      await response.body?.cancel();
      return response.ok;
    }
    const text = fs.readFileSync(job.config,'utf8');
    const password = text.match(/^webServer\.password = "([a-f0-9]{64})"$/m)?.[1];
    const proxy = text.match(/^name = "([a-z0-9-]+)"$/m)?.[1];
    if (!password || !proxy) return false;
    options.headers = {Authorization:'Basic '+Buffer.from('status:'+password).toString('base64')};
    const response = await request('http://127.0.0.1:3774/api/status',options);
    return response.ok && (await response.json()).http?.some(p=>p.name===proxy && p.status==='running');
  } catch { return false; }
}

async function supervise(job, {probe=reachable, launch=spawn, pause=delay, interval=20000, retry=5000, signal}={}) {
  let backoff = retry;
  while (!signal?.aborted) {
    const child = launch(job.args[0],job.args.slice(1),{
      cwd:job.home, env:{...process.env,...job.env}, stdio:'ignore', windowsHide:true
    });
    let failures = 0;
    const exited = new AbortController();
    const done = new Promise(resolve=>{
      child.once('error',()=>{ if (!child.pid) { exited.abort(); resolve(); } });
      child.once('exit',()=>{ exited.abort(); resolve(); });
    });
    const stop = ()=>{ if (!exited.signal.aborted) child.kill(); };
    signal?.addEventListener('abort',stop,{once:true});
    try {
      if (child.pid) {
        try { fs.writeFileSync(job.pid,String(child.pid)); }
        catch (error) { stop(); await done; throw error; }
      }
      while (!exited.signal.aborted) {
        await delay(interval,undefined,{signal:exited.signal}).catch(()=>{});
        if (exited.signal.aborted) break;
        if (await probe(job)) {
          failures = 0;
          backoff = retry;
        } else if (++failures >= 6) {
          stop();
        }
      }
      await done;
    } finally {
      signal?.removeEventListener('abort',stop);
      fs.rmSync(job.pid,{force:true});
    }
    if (!signal?.aborted) await pause(backoff);
    backoff = Math.min(60000,backoff*2);
  }
}

module.exports = {reachable,supervise};
