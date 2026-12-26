// Installed alongside windows-runner.cjs in the current user's private directory.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {reachable} = require('./windows-runner.cjs');
const {setTimeout: delay} = require('node:timers/promises');
const config = path.join(__dirname,'frpc.toml');
const services = ['server','tunnel'];

function execute(file,args) {
  const result = spawnSync(file,args,{windowsHide:true,encoding:'utf8',timeout:30000});
  if (result.status !== 0) throw Error(file+' 操作失败，请检查当前账号的服务权限。');
  return result.stdout.trim();
}

function windowsCommand(name,action) {
  const task = (name+'-'+os.userInfo().username).replaceAll("'","''");
  const script = [
    "$ErrorActionPreference='Stop'",
    "$task=Get-ScheduledTask -TaskPath '\\' -TaskName '"+task+"'",
    "if ($task.TaskName -ne '"+task+"') { throw 'Unexpected task' }"
  ];
  if (action==='close') script.push(
    '$running=$task.State -eq "Running"',
    'Disable-ScheduledTask -InputObject $task | Out-Null',
    'if ($running) { Stop-ScheduledTask -InputObject $task }'
  );
  else if (action==='start') script.push(
    'Enable-ScheduledTask -InputObject $task | Out-Null',
    'if ($task.State -ne "Running") { Start-ScheduledTask -InputObject $task }'
  );
  else script.push('if ($task.State -eq "Running") { "running" }');
  return script.join('; ');
}

function service(name,action,platform=process.platform,run=execute) {
  if (platform==='win32') {
    return run('powershell.exe',['-NoProfile','-NonInteractive','-Command',windowsCommand(name,action)])==='running';
  }
  if (platform==='darwin') {
    const domain='gui/'+process.getuid();
    const label='org.t3manager.'+name;
    const target=domain+'/'+label;
    const plist=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist');
    const loaded=()=>{
      try { return run('launchctl',['print',target]); }
      catch { return ''; }
    };
    if (action==='status') return loaded().includes('state = running');
    if (action==='close') {
      run('launchctl',['disable',target]);
      if (loaded()) run('launchctl',['bootout',target]);
    } else {
      run('launchctl',['enable',target]);
      const state=loaded();
      if (!state) run('launchctl',['bootstrap',domain,plist]);
      else if (!state.includes('state = running')) run('launchctl',['kickstart',target]);
    }
    return;
  }
  const unit=name+'.service';
  if (action==='status') return run('systemctl',['--user','show','--property=ActiveState','--value',unit])==='active';
  run('systemctl',['--user',action==='close'?'disable':'enable','--now',unit]);
}

async function tm(action,control=service,probe=reachable,log=console.log) {
  if (action==='version') {
    log('T3 Manager '+tmVersion+'  Node.js '+process.version);
    return 0;
  }
  if (!['start','close','status'].includes(action)) {
    log('tm version | status | close | start');
    return !action || ['help','--help','-h'].includes(action) ? 0 : 2;
  }
  const jobs = {server:{},tunnel:{config}};
  if (action==='status') {
    let ready=true;
    for (const key of services) {
      let running;
      try { running=control('t3-manager-'+key,action); } catch { /* Report the other service too. */ }
      const ok=running && await probe(jobs[key]);
      ready &&= ok;
      log((key==='server'?'T3  ':'隧道  ')+(ok?(key==='server'?'就绪':'已连接'):running?'运行中，尚未就绪':running===false?'未运行':'状态不可用'));
    }
    return ready ? 0 : 1;
  }
  const closing=action==='close';
  if (!closing && !fs.existsSync(config)) throw Error('尚未完成接入，请重新运行通用命令。');
  const failed=[];
  for (const key of closing ? [...services].reverse() : services) {
    try { control('t3-manager-'+key,action); }
    catch {
      failed.push(key==='server'?'T3':'隧道');
      if (!closing) break;
    }
  }
  if (failed.length) throw Error(failed.join('、')+' 操作失败，请检查当前账号的后台任务。');
  if (closing) {
    // A task being disabled alone does not mean its worker has stopped.
    for (let i=0;i<6;i++) {
      const results=await Promise.all(services.map(key=>probe(jobs[key])));
      if (!results.some(Boolean)) {
        log('已停止 T3 和隧道，已暂停自启。运行 tm start 恢复。');
        return 0;
      }
      await delay(500);
    }
    throw Error('服务仍在响应，请检查后台任务。');
  }
  log('已请求启动并恢复自启。运行 tm status 查看连接状态。');
  return 0;
}

if (require.main===module) tm(process.argv[2]).then(code=>{process.exitCode=code;})
  .catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={tm,service,windowsCommand};
