// Shared by both interactive installers. Windows supervisors run under Task Scheduler.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawnSync, spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { platform, arch } = process;
const win = platform === 'win32';
const mac = platform === 'darwin';
const home = os.homedir();
const root = path.join(home, '.t3-manager');
const stage = __dirname;
const offlineDir = win && process.argv[2] === '--offline' ? process.argv[3] : null;
const config = path.join(root, 'frpc.toml');
const invitation = process.env.T3_INVITE || '';
delete process.env.T3_INVITE;
const bundle = assets[platform + '-' + arch];
const exe = win ? '.exe' : '';
const tools = {};
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const random = () => crypto.randomBytes(32).toString('hex');
const psQuote = s => "'" + s.replaceAll("'", "''") + "'";
const xml = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const unitQuote = s => JSON.stringify(s.replaceAll('%', '%%'));
const quiet = { stdio: 'ignore', windowsHide: true };

function run(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, ...options });
  if (result.status !== 0) throw Error(path.basename(file) + ' failed. Check permissions and network access.');
  return (result.stdout || '').trim();
}
function atomic(file, text) {
  const tmp = file + '.' + random().slice(0, 12);
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
  fs.renameSync(tmp, file);
}
function writeChanged(file, text) {
  if (fs.existsSync(file) && fs.readFileSync(file,'utf8') === text) return false;
  atomic(file, text);
  return true;
}

function versionMatches(file, flag, expected) {
  if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) return false;
  const result = spawnSync(file,[flag],{encoding:'utf8',windowsHide:true,timeout:15000});
  return result.status === 0 && result.stdout.trim() === expected;
}

async function downloadTool(url, archive, request=fetch) {
  // GitHub release assets redirect to a signed URL. Keep every hop on HTTPS.
  const signal = AbortSignal.timeout(300000);
  for (let hop=0; hop<6; hop++) {
    if (new URL(url).protocol !== 'https:') throw Error('Expected HTTPS');
    const response = await request(url, {redirect:'manual',signal});
    if (response.status === 200 && response.body) {
      const { pipeline } = require('node:stream/promises');
      await pipeline(response.body, fs.createWriteStream(archive), {signal});
      return;
    }
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (![301,302,303,307,308].includes(response.status) || !location) break;
    url = new URL(location,url).href;
  }
  throw Error('Tool download failed');
}

async function install(name, relative, expected, flag = '--version') {
  const [url, digest] = bundle[name];
  const prefix = name + '-' + digest.slice(0,12);
  const binary = relative + exe;
  const program = path.basename(binary);
  const check = file => versionMatches(file,flag,expected);
  const local = fs.readdirSync(root).filter(d=>d===prefix || d.startsWith(prefix+'-repair-'))
    .map(d=>path.join(root,d,binary)).find(check);
  if (local) return local;
  if (!offlineDir) {
    const system = spawnSync(win ? 'where.exe' : '/bin/sh',
      win ? [program] : ['-c','command -v "$1"','sh',program], {encoding:'utf8',windowsHide:true});
    if (system.status === 0) {
      const match = system.stdout.trim().split(/\r?\n/).find(check);
      if (match) return match;
    }
  }
  console.log('Installing ' + name + '...');
  const archive = path.join(stage, path.basename(url));
  if (offlineDir) {
    fs.copyFileSync(path.join(offlineDir,path.basename(url)), archive, fs.constants.COPYFILE_EXCL);
  } else {
    let downloaded = false;
    if (win) {
      try {
        await downloadTool(url,archive);
        downloaded = true;
      } catch {
        console.log('Retrying with system curl...');
      }
    }
    if (!downloaded) run('curl' + exe, ['-q','-fSL','--proto','=https','--proto-redir','=https','--retry','2',url,'-o',archive],
        { stdio: 'inherit' });
  }
  if (sha(fs.readFileSync(archive)) !== digest) throw Error(name + ' checksum mismatch');
  const dir = path.join(stage, name);
  fs.mkdirSync(dir);
  run('tar' + exe, ['-xf', archive, '-C', dir]);
  fs.rmSync(archive);
  const nested = fs.readdirSync(dir, {withFileTypes:true}).filter(e => e.isDirectory());
  const src = [dir,...nested.map(e=>path.join(dir,e.name))].find(p=>check(path.join(p,binary)));
  if (!src) throw Error('Unexpected layout or version for ' + name);
  // Never overwrite a running Windows executable or an unrelated system install.
  let folder = path.join(root,prefix);
  if (fs.existsSync(folder)) folder += '-repair-' + random().slice(0,12);
  fs.renameSync(src,folder);
  return path.join(folder,binary);
}

async function prepareTools() {
  if (!bundle) throw Error('Unsupported system or CPU.');
  tools.codex = await install('codex','bin/codex','codex-cli 0.180.0');
  tools.t3 = await install('t3','t3','t3 v0.1.18');
  tools.frpc = await install('frp','frpc','0.72.1','-v');
  console.log('Codex 0.180.0, T3 0.1.18, frpc 0.72.1 ready.');
}

function linuxService(name, args, envPath, selection) {
  const dir = path.join(home,'.config/systemd/user');
  fs.mkdirSync(dir,{recursive:true});
  const unit = name + '.service';
  const changed = writeChanged(path.join(dir,unit), [
    '[Unit]', 'Description=T3 Manager ' + name,'StartLimitIntervalSec=0',
    '[Service]','WorkingDirectory=%h','UMask=0077',
    'Environment=' + unitQuote('PATH=' + envPath),
    ...(selection ? ['Environment='+unitQuote('CODEX_HOME='+selection.dir)] : []),
    'ExecStart=:' + args.map(unitQuote).join(' '),
    'Restart=always','RestartSec=8','StandardOutput=null','StandardError=null',
    '[Install]', 'WantedBy=default.target',''
  ].join('\n'));
  if (changed) run('systemctl',['--user','daemon-reload']);
  if (spawnSync('systemctl',['--user','is-enabled','--quiet',unit],quiet).status!==0)
    run('systemctl',['--user','enable',unit]);
  if (changed || selection?.restart) run('systemctl',['--user','restart',unit]);
  else if (spawnSync('systemctl',['--user','is-active','--quiet',unit],quiet).status!==0)
    run('systemctl',['--user','start',unit]);
}

function macService(name, args, envPath, selection) {
  const label = 'org.t3manager.' + name;
  const dir = path.join(home, 'Library/LaunchAgents');
  const plist = path.join(dir,label+'.plist');
  const domain = 'gui/' + process.getuid();
  fs.mkdirSync(dir,{recursive:true});
  const str = value => '<string>' + xml(value) + '</string>';
  const changed = writeChanged(plist, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
    '<key>Label</key>' + str(label) + '<key>ProgramArguments</key><array>' + args.map(str).join('') +
    '</array><key>WorkingDirectory</key>' + str(home) +
    '<key>EnvironmentVariables</key><dict><key>PATH</key>' + str(envPath) +
    (selection ? '<key>CODEX_HOME</key>'+str(selection.dir) : '') + '</dict>' +
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>8</integer>' +
    '<key>StandardOutPath</key><string>/dev/null</string><key>StandardErrorPath</key><string>/dev/null</string></dict></plist>');
  run('plutil',['-lint',plist]);
  const target=domain+'/'+label;
  run('launchctl',['enable',target]);
  const job=spawnSync('launchctl',['print',target],{encoding:'utf8'});
  if (job.status===0 && changed) run('launchctl',['bootout',target]);
  if (job.status!==0 || changed) run('launchctl',['bootstrap',domain,plist]);
  else if (selection?.restart) run('launchctl',['kickstart','-k',target]);
  else if (!job.stdout.includes('state = running')) run('launchctl',['kickstart',target]);
}

// WScript is a GUI host. Wait for Node so the scheduler sees the real lifetime
// and exit status, without creating an intermediate console on the desktop.
function windowsLauncher(node, runner) {
  const command = JSON.stringify('"'+node+'" "'+runner+'"')
    .replace(/[^\x20-\x7e]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  return 'var shell = new ActiveXObject("WScript.Shell");\r\n'+
    'if (WScript.Arguments(0) == "check") WScript.Quit(0);\r\n'+
    'WScript.Quit(shell.Run('+command+', 0, true));\r\n';
}

function windowsTask(name, launcher, revision, restart) {
  const action = '//B //NoLogo //E:JScript "'+launcher+'" '+revision;
  const target = psQuote(path.win32.dirname(launcher))+' '+psQuote(name.split('-').at(-1));
  return [
    "$ErrorActionPreference='Stop'",
    windowsProcesses,
    '$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name',
    '$name=' + psQuote(name+'-'+os.userInfo().username),
    "$hostPath=Join-Path $env:SystemRoot 'System32\\wscript.exe'",
    '$a=New-ScheduledTaskAction -Execute $hostPath -WorkingDirectory $env:USERPROFILE -Argument ' + psQuote(action),
    '$old=Get-ScheduledTask -TaskPath \'\\\' -TaskName $name -ErrorAction SilentlyContinue',
    '$changed=(!$old -or !$old.Settings.Enabled -or $old.Actions[0].Arguments -cne $a.Arguments -or $old.Actions[0].Execute -ne $a.Execute -or $old.Triggers.Count -ne 2)',
    '$running=$old -and $old.State -eq "Running"',
    'if ($running -and !$changed -and '+(restart?'$false':'$true')+' -and (Get-T3WorkerState '+target+' $true) -ne "conflict") { return }',
    'if ($old -and $old.Settings.Enabled) { Disable-ScheduledTask -InputObject $old | Out-Null }',
    'if ($running) { Stop-ScheduledTask -InputObject $old }',
    'Stop-T3Workers '+target,
    'if ($changed) { $p=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
    '$login=New-ScheduledTaskTrigger -AtLogOn -User $user',
    '$retry=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)',
    '$s=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew',
    'Register-ScheduledTask -TaskPath \'\\\' -TaskName $name -Action $a -Principal $p -Trigger @($login,$retry) -Settings $s -Force | Out-Null',
    '} else { Enable-ScheduledTask -InputObject $old | Out-Null }',
    'Start-ScheduledTask -TaskPath \'\\\' -TaskName $name'
  ].join('; ');
}

function windowsService(name, args, envPath, selection) {
  const runner = path.join(root,name+'.cjs');
  const pid = path.join(root,name+'.pid');
  const env = {PATH:envPath};
  if (selection) env.CODEX_HOME = selection.dir;
  const job = {args,home,env,pid,config:selection ? undefined : config};
  const source = "const {supervise}=require('./windows-runner.cjs');\nsupervise("+JSON.stringify(job)+').catch(()=>process.exit(1));\n';
  const launcher = path.join(root,name+'.js');
  const wrapper = windowsLauncher(process.execPath,runner);
  const updated = writeChanged(launcher,wrapper);
  // Check host availability before stopping a working installation.
  try {
    run(path.join(process.env.SystemRoot,'System32','wscript.exe'),
      ['//B','//NoLogo','//E:JScript',launcher,'check'],{timeout:10000});
  } catch {
    throw Error('无法使用 Windows 脚本宿主启动后台任务，请检查系统策略。');
  }
  const changed = writeChanged(runner,source);
  const script = windowsTask(name,launcher,sha(wrapper+windowsRunner+source),updated || changed || selection?.restart || !fs.existsSync(pid));
  try {
    run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{timeout:45000});
  } catch {
    throw Error('无法启动 Windows 后台任务 '+name+'，请检查任务计划程序和当前账号权限。');
  }
}

// A healthy response alone may come from an old foreground process.
function ownsListener(name, port, listing) {
  try {
    const pid = fs.readFileSync(path.join(root,'t3-manager-'+name+'.pid'),'utf8').trim();
    if (!/^[1-9]\d*$/.test(pid)) return false;
    const rows = listing ?? run('netstat.exe',['-ano','-p','tcp'],{timeout:5000,maxBuffer:4194304});
    return rows.split(/\r?\n/).some(line=>{
      const fields = line.trim().split(/\s+/);
      return fields[0]==='TCP' && fields[1]==='127.0.0.1:'+port && fields[2]==='0.0.0.0:0' && fields.at(-1)===pid;
    });
  } catch { return false; }
}

function service(name, args, selection) {
  const envPath = selection
    ? [path.dirname(tools.codex),path.dirname(tools.t3),process.env.PATH].join(path.delimiter)
    : process.env.PATH;
  (win ? windowsService : mac ? macService : linuxService)('t3-manager-'+name,args,envPath,selection);
}

async function waitUntil(check, failure) {
  for (let i=0; i<60; i++) {
    if (await check()) return;
    await sleep(1000);
  }
  throw Error(failure);
}
async function available(port) {
  return new Promise((resolve,reject)=>{
    const listener=net.createServer();
    listener.once('error',err=>err.code==='EADDRINUSE'?resolve(false):reject(err));
    listener.listen(port,'127.0.0.1',()=>listener.close(()=>resolve(true)));
  });
}
async function t3Ready() {
  try {
    const response = await fetch('http://127.0.0.1:3773/api/auth/session',{redirect:'error',signal:AbortSignal.timeout(1800)});
    const session = await response.json();
    return response.ok && session.authenticated===false && session.auth?.bootstrapMethods?.includes('one-time-token');
  } catch { return false; }
}

function redemptionBody(proof) {
  if (typeof proof==='string' && /^[0-9a-f]{64}$/.test(proof)) return JSON.stringify({nonce:proof});
  if (typeof proof==='string' && /^[A-Z2-7]{26}$/.test(proof)) return JSON.stringify({invite:proof});
  throw Error('专属命令不完整，请重新复制。');
}

// Keep curl as a fallback for networks where Node cannot connect. Never put the nonce
// on the command line or log the response, which can contain a gateway token.
function curlRedeem(proof,timeout,execute=spawnSync) {
  const result=execute('curl'+exe,[
    '-q','-sS','--http1.1','--proto','=https','--max-time',String(timeout/1000),
    '-H','Origin: '+origin,'-H','Content-Type: application/json',
    '--data-binary','@-','--write-out','\\n%{http_code}',origin+'/api/enrollment/redeem'
  ],{input:redemptionBody(proof),encoding:'utf8',timeout:timeout+1000,windowsHide:true,maxBuffer:65536});
  const raw=result.stdout || '';
  const status=Number(raw.slice(-3));
  if (result.status!==0) {
    if (raw.endsWith('\n200')) return {status:200,profile:null};
    return {failure:'curl '+(result.status ?? 'timeout')};
  }
  return {status,profile:status===200 ? parseProfile(raw.slice(0,-4)) : null};
}

function parseProfile(body) {
  try { return JSON.parse(body); } catch { return null; }
}

async function nodeRedeem(proof,timeout) {
  let response;
  try {
    response=await fetch(origin+'/api/enrollment/redeem',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
      headers:{Origin:origin,'Content-Type':'application/json'},body:redemptionBody(proof)
    });
    if (response.status===200) return {status:200,profile:parseProfile(await response.text())};
    await response.body?.cancel();
    return {status:response.status};
  } catch (error) {
    if (response?.status===200) return {status:200,profile:null};
    const code=error.cause?.code;
    return {failure:error.name==='TimeoutError' ? 'Node timeout' :
      'Node '+(/^[A-Z0-9_]{1,60}$/.test(code) ? code : 'network error')};
  }
}

async function waitForProfile(proof,clients=[nodeRedeem,curlRedeem],
                              pause=sleep,now=Date.now) {
  const invited=proof.length===26;
  const deadline=now()+600000;
  let client=0, failures=0;
  while (now()<deadline) {
    const {status,profile,failure}=await clients[client](proof,Math.max(1,Math.min(10000,deadline-now())));
    if (status===200) {
      if (!profile) throw Error('接入配置未完整收到，请先在管理台检查设备是否已登记。');
      return profile;
    }
    if (invited && (status===410 || status===202))
      throw Error('专属命令已失效或已使用。请在管理台检查设备状态，未登记时重新生成命令。');
    if (status===202) {
      if (failures) console.log('已恢复连接，继续等待确认。');
      failures=0;
    } else {
      if (!failure && ![408,429,500,502,503,504].includes(status))
        throw Error('管理台拒绝接入（HTTP '+status+'），请检查设备登记状态。');
      if (failure) client=1-client;
      failures++;
      if (failures<=2 || failures%5===0)
        console.log('连接管理台失败（'+(failure || 'HTTP '+status)+'），正在重试。');
    }
    const delay=failures ? Math.min(15000,1500 * 2**Math.min(failures-1,4)) : 3000;
    await pause(Math.min(delay,Math.max(0,deadline-now())));
  }
  if (invited) throw Error('连接超时，请在管理台检查专属命令是否仍有效。');
  throw Error('确认超时。请先检查管理台登记状态，若未登记请重新运行接入命令。');
}

async function pair(invite='',redeem=waitForProfile) {
  if (invite) {
    redemptionBody(invite);
    if (invite.length!==26) throw Error('请重新复制专属命令。');
    console.log('正在领取专属接入配置…');
    return redeem(invite);
  }
  const nonce = random();
  const code = sha(nonce).slice(0,32);
  const computer=os.hostname().replace(/[\x00-\x1f\x7f]/g,'').slice(0,48);
  const link = origin + '/#pair=' + code + '&computer=' + encodeURIComponent(computer) + '&os=' + platform;
  console.log('请在 10 分钟内打开链接并确认接入，保持终端运行。\n' + link);
  if (!process.env.SSH_CONNECTION && (win || mac || process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    const opener = win ? 'explorer.exe' : mac ? 'open' : 'xdg-open';
    const browser = spawn(opener,[link],{...quiet,detached:true});
    browser.on('error',()=>{});
    browser.unref();
  }
  return redeem(nonce);
}

function tunnelConfig(p,password) {
  if (p.host!==p.gateway || !/^[a-z0-9.-]+$/.test(p.host) || p.proxy!==p.host.split('.')[0] ||
      !/^[a-z0-9-]+$/.test(p.proxy) || !/^[a-f0-9]{64}$/.test(p.token)) throw Error('Invalid gateway settings.');
  return [
    'serverAddr = "'+p.gateway+'"','serverPort = 443','loginFailExit = false',
    'auth.method = "token"','auth.token = "'+p.token+'"',
    'auth.additionalScopes = ["HeartBeats", "NewWorkConns"]',
    'transport.protocol = "wss"','transport.tls.useSystemCa = true','transport.tls.serverName = "'+p.gateway+'"',
    'webServer.addr = "127.0.0.1"','webServer.port = 3774','webServer.user = "status"',
    'webServer.password = "'+password+'"','log.level = "warn"',
    '[[proxies]]','name = "'+p.proxy+'"','type = "http"','localIP = "127.0.0.1"','localPort = 3773',
    'customDomains = ["'+p.host+'"]',''
  ].join('\n');
}
async function startTunnel() {
  if (!fs.existsSync(config)) {
    if (!await available(3774)) throw Error('Local status port 3774 is busy.');
    const p=await pair(invitation);
    atomic(config,tunnelConfig(p,random()));
  }
  const text = fs.readFileSync(config,'utf8');
  const password = text.match(/^webServer\.password = "([a-f0-9]{64})"$/m)?.[1];
  const proxy = text.match(/^name = "([a-z0-9-]+)"$/m)?.[1];
  if (!password || !proxy) throw Error('Unexpected local configuration. Check the existing installation.');
  const workspace = workspaceOrigin(text);
  run(tools.frpc,['verify','-c',config],quiet);
  service('tunnel',[tools.frpc,'-c',config]);
  await waitUntil(async()=>{
    try {
      const response = await fetch('http://127.0.0.1:3774/api/status',{
        redirect:'error',headers:{Authorization:'Basic '+Buffer.from('status:'+password).toString('base64')},
        signal:AbortSignal.timeout(1800)
      });
      return response.ok && (await response.json()).http?.some(p=>p.name===proxy && p.status==='running');
    } catch { return false; }
  },'Tunnel registration failed. Check network and gateway settings, then repeat setup.');
  if (win) await waitUntil(()=>ownsListener('tunnel',3774),
    '隧道端口未由后台任务接管。请检查任务计划程序和本机端口 3774。');
  return workspace;
}

async function main() {
  const componentsOnly = offlineDir && process.argv[4] === 'components';
  if (!componentsOnly && (!process.stdin.isTTY || !process.stdout.isTTY))
    throw Error('请在交互式终端中运行接入命令。');
  if (!win) process.umask(0o077);
  if (invitation && !/^[A-Z2-7]{26}$/.test(invitation))
    throw Error('专属命令不完整，请重新复制。');
  const marker = path.join(root,'managed.json');
  let saved;
  try { saved = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker)) : null; }
  catch { throw Error('管理台来源文件损坏。请恢复 managed.json 后重试，原配置已保留。'); }
  if (fs.existsSync(marker) && saved?.origin!==origin)
    throw Error('Already managed by a different server.');
  if (componentsOnly) {
    await prepareTools();
    installCLI();
    return;
  }
  if (!saved && process.env.T3_MANAGER_UPDATE==='1' && !fs.existsSync(config) &&
      fs.existsSync(path.join(root,'tm.cjs'))) {
    installCLI();
    return;
  }
  if (!fs.existsSync(marker) && (fs.existsSync(config) || !await available(3773)))
    throw Error('An existing service or configuration was found. Port 3773 must be free. Nothing was replaced.');
  const updating=process.env.T3_MANAGER_UPDATE==='1';
  const configure=process.env.T3_MANAGER_CONFIGURE==='1';
  delete process.env.T3_MANAGER_CONFIGURE;
  delete process.env.T3_MANAGER_UPDATE;
  if (saved) installCLI();
  if (updating) {
    if (!saved) throw Error('请先运行接入命令。');
    console.log('本机 tm 已更新。服务运行状态保持不变。');
    if (fs.existsSync(config) && retiredProfile(fs.readFileSync(config,'utf8')))
      console.log('旧固定入口已停用。运行 tm logout 清理，或直接运行新版接入命令重新登记。');
    return;
  }
  if (configure && !fs.existsSync(config)) throw Error('请先运行接入命令。');
  let binding;
  if (saved && fs.existsSync(config)) {
    const text=fs.readFileSync(config,'utf8');
    try { binding=await deviceInfo(text,origin); }
    catch (error) {
      const detail=error.message+' 配置已保留。可运行 tm status 排查，本机配置损坏时用 tm reset 重新接入。';
      if (invitation) {
        console.log('未使用邀请。'+detail);
        return;
      }
      throw Error(detail);
    }
    if (invitation && !binding.revoked) {
      console.log('已保留原接入配置，未使用邀请。运行 tm 查看设备，改名或换地址请在管理台编辑设备。需要解除原绑定时用 tm logout。');
      return;
    }
    if (binding.paused) {
      console.log('管理台已暂停此设备，请先在设备详情恢复访问。');
      return;
    }
    if (binding.revoked) {
      if (configure) throw Error('请先运行新版接入命令重新登记设备。');
      console.log(binding.retired ? '检测到已停用的旧固定入口。输入 RESET 后将清除旧隧道配置并继续新版接入。' :
        '设备已经解绑。清除旧凭据后可重新接入，保留工作区数据。');
      if (fs.readFileSync(config,'utf8')!==text) throw Error('接入配置已更改，请重试。');
      const {tm}=require(path.join(root,'tm.cjs'));
      await tm('reset');
      if (fs.existsSync(config)) return;
      binding=undefined;
    }
  }
  if (platform==='linux') {
    if (spawnSync('systemctl',['--user','show-environment'],quiet).status !== 0)
      throw Error('A running systemd user session is required. Sign in directly as your regular Linux user.');
    if (run('loginctl',['show-user',String(process.getuid()),'-p','Linger','--value']) !== 'yes') {
      console.log('Enabling user services at boot. Linux may request authorization.');
      run('loginctl',['enable-linger',os.userInfo().username],{stdio:'inherit'});
    }
  }
  if (!fs.existsSync(config) && !await available(3774)) throw Error('Local status port 3774 is busy.');
  await prepareTools();
  const selection = await chooseCodex(saved?.codexHome,prompt,inspectCodex,!!saved?.codexHome && !configure);
  const data = path.join(root,'data');
  if (!fs.existsSync(marker) && !await available(3773)) throw Error('Port 3773 became busy. No tunnel was created.');
  const picker = syncModel(data,selection,saved?.picker);
  writeChanged(marker,JSON.stringify({origin,codexHome:selection.dir,picker,t3:tools.t3}));
  if (!saved) installCLI();
  service('server',[tools.t3,'serve','--mode','web','--host','127.0.0.1','--port','3773','--base-dir',data,'--no-browser'],selection);
  await waitUntil(t3Ready,'T3 did not report an unauthenticated session on 127.0.0.1:3773.');
  if (win) await waitUntil(()=>ownsListener('server',3773),
    'T3 端口未由后台任务接管。请检查任务计划程序和本机端口 3773。');
  console.log('T3 is ready. Checking the gateway...');
  await startTunnel();
  const current=await deviceInfo(fs.readFileSync(config,'utf8'),origin);
  if (current.revoked || current.paused) throw Error('绑定已变更，请在管理台核对设备状态。');
  console.log('设备 '+(current.name||'')+'  访问地址 https://'+current.host);
  console.log('T3 和隧道已连接，已设置自动启动。');
  if (win) console.log('后台任务已接管，重启后登录此账号会自动重连。');
  if (binding) console.log('已恢复原有接入。需要新的配对码时运行 tm pair。');
  else showWorkspacePairing(data,current);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
