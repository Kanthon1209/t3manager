// Installed alongside windows-runner.cjs in the current user's private directory.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {reachable} = require('./windows-runner.cjs');
const {setTimeout: delay} = require('node:timers/promises');
const config = path.join(__dirname,'frpc.toml');
const services = ['server','tunnel'];
const jobs = {server:{},tunnel:{config}};

function execute(file,args) {
  const result = spawnSync(file,args,{windowsHide:true,encoding:'utf8',timeout:30000});
  if (result.status !== 0) throw Error(file+' 操作失败，请检查当前账号的服务权限。');
  return result.stdout.trim();
}

function windowsCommand(name,action,root=__dirname) {
  const quote = value=>"'"+value.replaceAll("'","''")+"'";
  const task = quote(name+'-'+os.userInfo().username);
  const target = quote(root)+' '+quote(name.slice('t3-manager-'.length));
  const script = [
    "$ErrorActionPreference='Stop'",
    fs.readFileSync(path.join(__dirname,'windows-processes.ps1'),'utf8'),
    "$task=Get-ScheduledTask -TaskPath '\\' -TaskName "+task,
    "if ($task.TaskName -ne "+task+") { throw 'Unexpected task' }"
  ];
  if (action==='close') script.push(
    '$running=$task.State -eq "Running"',
    'if ($task.State -ne "Disabled") { Disable-ScheduledTask -InputObject $task | Out-Null }',
    'if ($running) { Stop-ScheduledTask -InputObject $task }',
    'Stop-T3Workers '+target
  );
  else if (action==='start') script.push(
    'if ($task.State -ne "Running") { Stop-T3Workers '+target+' }',
    'Enable-ScheduledTask -InputObject $task | Out-Null',
    'if ($task.State -ne "Running") { Start-ScheduledTask -InputObject $task }'
  );
  else if (action==='enabled') script.push('if ($task.Settings.Enabled) { "enabled" }');
  else script.push('Get-T3WorkerState '+target+' ($task.State -eq "Running")');
  return script.join('; ');
}

function service(name,action,platform=process.platform,run=execute) {
  if (platform==='win32') {
    const state=run('powershell.exe',['-NoProfile','-NonInteractive','-Command',windowsCommand(name,action)]);
    return ['orphan','conflict','pending'].includes(state) ? state : state==='running';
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

async function confirmReset(word='RESET') {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('请在交互式终端中确认操作。');
  const input=require('node:readline').createInterface({input:process.stdin,output:process.stdout});
  try {
    input.setPrompt('输入 '+word+' 确认，其他输入取消：');
    input.prompt();
    for await (const line of input) return line===word;
    return false;
  } finally { input.close(); }
}

// A disconnected tunnel can still own its status port and use the credential.
function portBusy(job) {
  return new Promise(resolve=>{
    const server=require('node:net').createServer();
    server.once('error',()=>resolve(true));
    server.listen(job.config?3774:3773,'127.0.0.1',()=>server.close(()=>resolve(false)));
  });
}

async function changeServices(action,control,probe) {
  const closing=action==='close';
  const failed=[];
  for (const key of closing ? [...services].reverse() : services) {
    try { control('t3-manager-'+key,action); }
    catch {
      failed.push(key==='server'?'T3':'隧道');
      if (!closing) break;
    }
  }
  if (failed.length) throw Error(failed.join('、')+' 操作失败，请检查当前账号的后台任务。');
  if (!closing) return;
  // A task being disabled alone does not mean its worker has stopped.
  let busy;
  for (let i=0;i<6;i++) {
    busy=await Promise.all(services.map(key=>probe(jobs[key])));
    if (!busy.some(Boolean)) return;
    await delay(500);
  }
  const ports=[3773,3774].filter((_,i)=>busy[i]);
  throw Error('端口 '+ports.join('、')+' 仍被占用，请检查后台任务和端口所属进程。');
}

// Use the same pinned HTTPS management origin as installation. Never use an
// address supplied by a device profile, command argument or redirect.
async function runInstaller(action,request=fetch,launch=spawnSync) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('请在交互式终端中运行此命令。');
  const win=process.platform==='win32';
  const response=await request(tmOrigin+(win?'/win':'/install.sh'),{
    redirect:'error',signal:AbortSignal.timeout(30000)
  });
  if (response.status!==200 || !response.headers.get('content-type')?.startsWith('text/plain'))
    throw Error('无法下载管理台安装脚本。');
  const body=await response.text();
  if (!body.startsWith(win?'& {':'#!/bin/sh\n') || !body.includes(tmOrigin)) throw Error('安装脚本来源不匹配。');
  const env={...process.env};
  delete env.T3_INVITE;
  delete env.T3_MANAGER_UPDATE;
  delete env.T3_MANAGER_CONFIGURE;
  if (action==='update') env.T3_MANAGER_UPDATE='1';
  if (action==='configure') env.T3_MANAGER_CONFIGURE='1';
  const dir=fs.mkdtempSync(path.join(__dirname,'upgrade-'));
  const file=path.join(dir,win?'install.ps1':'install.sh');
  try {
    if (!win) fs.writeFileSync(file,body,{mode:0o600});
    const result=win ? launch('powershell.exe',['-NoProfile','-Command',body],{env,stdio:'inherit'}) :
      launch('/bin/sh',[file],{env,stdio:'inherit'});
    if (result.status!==0) throw Error(action==='login'?'接入未完成，请检查上方提示。':'更新未完成，请检查上方提示。');
    return 0;
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

function autostart(name) {
  if (process.platform==='win32') return execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    windowsCommand(name,'enabled')])==='enabled';
  if (process.platform==='darwin') {
    const label='org.t3manager.'+name;
    const state=execute('launchctl',['print-disabled','gui/'+process.getuid()]);
    return fs.existsSync(path.join(os.homedir(),'Library/LaunchAgents',label+'.plist')) &&
      !state.split('\n').some(line=>line.includes('"'+label+'"') && /=>\s*(true|disabled)/.test(line));
  }
  return spawnSync('systemctl',['--user','is-enabled','--quiet',name+'.service']).status===0;
}

async function localPair(probe) {
  if (!process.stdout.isTTY || !process.stdin.isTTY) throw Error('请在交互式终端获取配对码。');
  if (!fs.existsSync(config)) throw Error('请先运行接入命令。');
  const info=await deviceInfo(fs.readFileSync(config,'utf8'),tmOrigin);
  if (info.revoked) throw Error('设备已解绑，请重新接入。');
  if (info.paused) throw Error('设备已暂停，请在管理台恢复访问。');
  if (!await probe(jobs.server) || !await probe(jobs.tunnel)) throw Error('工作区未就绪，请先运行 tm start。');
  let saved;
  try { saved=JSON.parse(fs.readFileSync(path.join(__dirname,'managed.json'))); } catch { /* repair below */ }
  if (saved?.origin!==tmOrigin || typeof saved.t3!=='string' || !path.isAbsolute(saved.t3) || !fs.existsSync(saved.t3))
    throw Error('请先运行一次通用接入命令以确认本机 T3 路径。');
  const run=(file,args,options)=>{
    const result=spawnSync(file,args,{...options,encoding:'utf8',windowsHide:true});
    if (result.status!==0) throw Error();
    return result.stdout;
  };
  showWorkspacePairing(path.join(__dirname,'data'),info,process.stdout,run,saved.t3);
  return 0;
}

async function summary(control,probe,log) {
  log('T3 Manager '+tmVersion);
  if (!fs.existsSync(config)) { log('尚未接入。联网后运行 tm login，或在管理台复制专属命令。');return 1; }
  let available=true;
  try {
    const info=await deviceInfo(fs.readFileSync(config,'utf8'),tmOrigin);
    available=!info.revoked && !info.paused;
    if (info.retired) log('旧固定入口已停用。运行 tm logout 清理，或直接运行新版接入命令重新登记。');
    else if (info.revoked) log('此设备已解绑。重新运行接入命令可清理旧配置。');
    else {
      if (info.id) log('设备  '+info.name+'  #'+info.id);
      log('访问地址  https://'+info.host);
      if (info.paused) log('管理台已暂停访问。');
      if (info.version && info.version!==tmVersion) log('管理台版本不同，运行 tm update 同步。');
    }
  } catch (err) { log(err.message);available=false; }
  const code=await tm('status',control,probe,log);
  try { log('自动启动  '+(services.every(key=>autostart('t3-manager-'+key))?'已启用':'未全部启用')); }
  catch { log('自动启动  状态不可用'); }
  log('运行 tm help 查看命令。');
  return available?code:1;
}

async function reset(control,probe,log,confirm,logout=false) {
  const before=fs.lstatSync(config,{throwIfNoEntry:false});
  if (!before) {
    log('本机没有接入配置，可直接运行新的接入命令。');
    return 0;
  }
  if (!before.isFile()) throw Error('接入配置不是普通文件，未清除。');
  const text=fs.readFileSync(config,'utf8');
  const retired=retiredProfile(text);
  log('将断开工作区、暂停自启并清除本机隧道凭据。保留工作区数据、T3 配对和 Codex 设置。');
  if (retired) log('旧固定入口已停用。本次只清除本机旧配置，不会影响新版设备。');
  else log(logout?'同时解除管理台绑定并释放地址，原凭据将失效。':'只清除本机配置，管理台的旧入口仍需单独解绑。');
  if (!await confirm(logout?'LOGOUT':'RESET')) {
    log('已取消，未更改接入配置。');
    return 0;
  }
  const unchanged=()=>{
    const current=fs.lstatSync(config,{throwIfNoEntry:false});
    if (!current?.isFile() || current.dev!==before.dev || current.ino!==before.ino || current.mtimeMs!==before.mtimeMs ||
        fs.readFileSync(config,'utf8')!==text)
      throw Error('接入配置已更改，未清除。请检查是否正在重新接入。');
  };
  unchanged();
  if (logout && !retired) {
    await deviceInfo(text,tmOrigin,'logout');
    log('管理台已解绑，正在清理本机配置。若停止失败，请排查后运行 tm reset。');
    unchanged();
  }
  await changeServices('close',control,probe);
  unchanged();
  fs.unlinkSync(config);
  if (retired) log('旧配置已清除，自启已暂停。可以使用新版接入命令。');
  else log(logout?'已解除绑定，已清除本机接入配置。':'已清除本机接入配置并暂停自启。旧入口仍需在管理台解绑。');
  return 0;
}

async function tm(action,control=service,probe=['reset','logout','restart','close','stop'].includes(action)?portBusy:reachable,log=console.log,confirm=confirmReset) {
  if (!action) return summary(control,probe,log);
  if (action==='stop') action='close';
  if (action==='pair') return localPair(probe);
  if (['login','update','configure'].includes(action)) return runInstaller(action);
  if (action==='logout' || action==='reset') return reset(control,probe,log,confirm,action==='logout');
  if (['start','restart'].includes(action) && fs.existsSync(config) && retiredProfile(fs.readFileSync(config,'utf8')))
    throw Error('旧固定入口已停用，请运行新版接入命令。');
  if (action==='restart') {
    if (!fs.existsSync(config)) throw Error('请先运行接入命令。');
    await changeServices('close',control,probe);
    action='start';
  }
  if (action==='version') {
    log('T3 Manager '+tmVersion+'  Node.js '+process.version);
    return 0;
  }
  if (!['start','close','status'].includes(action)) {
    log('tm 查看设备信息  ·  tm status 查看服务  ·  tm version 查看版本');
    log('tm login 接入设备或恢复连接');
    log('tm start 启动  ·  tm stop 或 tm close 暂停  ·  tm restart 重启');
    log('tm update 更新本机命令  ·  tm configure 设置模型  ·  tm pair 获取配对码');
    log('tm logout 解除管理台绑定并清除本机配置');
    log('tm reset 停止服务并清除本机接入配置，保留工作区数据和 Codex 设置。');
    return !action || ['help','--help','-h'].includes(action) ? 0 : 2;
  }
  if (action==='status') {
    let ready=true;
    for (const key of services) {
      let running;
      try { running=control('t3-manager-'+key,action); } catch { /* Report the other service too. */ }
      const label=key==='server'?'T3  ':'隧道  ';
      if (running==='orphan') {
        ready=false;
        log(label+'计划任务已停止，仍有残留进程。请运行 tm close 或 tm reset。');
        continue;
      }
      if (running==='conflict') {
        ready=false;
        log(label+'检测到重复进程或端口 '+(key==='server'?3773:3774)+' 归属异常。请检查占用并运行 tm restart。');
        continue;
      }
      const ok=running===true && await probe(jobs[key]);
      ready &&= ok;
      log(label+(ok?(key==='server'?'就绪':'已连接'):running?'运行中，尚未就绪':running===false?'未运行':'状态不可用'));
    }
    return ready ? 0 : 1;
  }
  if (action==='start' && !fs.existsSync(config)) throw Error('尚未完成接入，请运行通用命令或新的专属命令。');
  await changeServices(action,control,probe);
  log(action==='close'?'已停止 T3 和隧道，已暂停自启。运行 tm start 恢复。':'已请求启动并恢复自启。运行 tm status 查看连接状态。');
  return 0;
}

if (require.main===module) tm(process.argv[2]).then(code=>{process.exitCode=code;})
  .catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={tm,service,windowsCommand,runInstaller};
