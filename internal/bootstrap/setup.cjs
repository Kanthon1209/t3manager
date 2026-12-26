// Shared by both interactive installers. Only T3 and frpc run after setup.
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
const config = path.join(root, 'frpc.toml');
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

function install(name, relative, expected, flag = '--version') {
  const [url, digest] = bundle[name];
  const prefix = name + '-' + digest.slice(0,12);
  const binary = relative + exe;
  const program = path.basename(binary);
  const check = file => versionMatches(file,flag,expected);
  const local = fs.readdirSync(root).filter(d=>d===prefix || d.startsWith(prefix+'-repair-'))
    .map(d=>path.join(root,d,binary)).find(check);
  if (local) return local;
  const system = spawnSync(win ? 'where.exe' : '/bin/sh',
    win ? [program] : ['-c','command -v "$1"','sh',program], {encoding:'utf8',windowsHide:true});
  if (system.status === 0) {
    const match = system.stdout.trim().split(/\r?\n/).find(check);
    if (match) return match;
  }
  console.log('Installing ' + name + '...');
  const archive = path.join(stage, path.basename(url));
  run('curl' + exe, ['-q','-fSL','--proto','=https','--proto-redir','=https','--retry','2',url,'-o',archive],
      { stdio: 'inherit' });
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

function prepareTools() {
  if (!bundle) throw Error('Unsupported system or CPU.');
  tools.codex = install('codex','bin/codex','codex-cli 0.180.0');
  tools.t3 = install('t3','t3','t3 v0.1.18');
  tools.frpc = install('frp','frpc','0.72.1','-v');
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
  const job=spawnSync('launchctl',['print',target],{encoding:'utf8'});
  if (job.status===0 && changed) run('launchctl',['bootout',target]);
  if (job.status!==0 || changed) run('launchctl',['bootstrap',domain,plist]);
  else if (selection?.restart) run('launchctl',['kickstart','-k',target]);
  else if (!job.stdout.includes('state = running')) run('launchctl',['kickstart',target]);
}

function windowsService(name, args, envPath, selection) {
  const command = (selection ? '$env:CODEX_HOME='+psQuote(selection.dir)+'; ' : '') +
    '$env:Path=' + psQuote(envPath.replaceAll('\u0022','')) + '; & ' + args.map(psQuote).join(' ') +
    ' *> $null; exit $LASTEXITCODE';
  const action = '-NoProfile -NonInteractive -WindowStyle Hidden -Command "' + command.replaceAll('"','\\"') + '"';
  const script = [
    "$ErrorActionPreference='Stop'",
    '$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name',
    '$name=' + psQuote(name+'-'+os.userInfo().username),
    '$a=New-ScheduledTaskAction -Execute (Get-Command powershell.exe).Source -WorkingDirectory $env:USERPROFILE -Argument ' + psQuote(action),
    '$old=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue',
    '$changed=(!$old -or !$old.Settings.Enabled -or $old.Actions[0].Arguments -cne $a.Arguments -or $old.Actions[0].Execute -ne $a.Execute)',
    'if ($old -and $old.State -eq "Running") { if (!$changed -and '+(selection?.restart?'$false':'$true')+') { return }; Stop-ScheduledTask -TaskName $name }',
    'if ($changed) {',
    '$p=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
    '$t=New-ScheduledTaskTrigger -AtLogOn -User $user',
    '$s=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew',
    'Register-ScheduledTask -TaskName $name -Action $a -Principal $p -Trigger $t -Settings $s -Force | Out-Null',
    '}',
    'Start-ScheduledTask -TaskName $name'
  ].join('; ');
  run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script]);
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

async function pair() {
  const nonce = random();
  const code = sha(nonce).slice(0,32);
  const link = origin + '/#pair=' + code;
  console.log('Confirm this computer in T3 Manager within 10 minutes:\n' + link);
  if (!process.env.SSH_CONNECTION && (win || mac || process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    const opener = win ? 'explorer.exe' : mac ? 'open' : 'xdg-open';
    const browser = spawn(opener,[link],{...quiet,detached:true});
    browser.on('error',()=>{});
    browser.unref();
  }
  const deadline = Date.now() + 600000;
  while (Date.now()<deadline) {
    const r = await fetch(origin + '/api/enrollment/redeem', {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({nonce})
    });
    if (r.status===200) return await r.json();
    if (r.status!==202) throw Error('Pairing refused. Check the assigned device in T3 Manager.');
    await sleep(3000);
  }
  throw Error('Confirmation timed out. Run setup again.');
}

function tunnelConfig(p,password) {
  if (![p.host,p.gateway].every(v=>/^[a-z0-9.-]+$/.test(v)) ||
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
    const p=await pair();
    atomic(config,tunnelConfig(p,random()));
  }
  const text = fs.readFileSync(config,'utf8');
  const password = text.match(/^webServer\.password = "([a-f0-9]{64})"$/m)?.[1];
  const proxy = text.match(/^name = "([a-z0-9-]+)"$/m)?.[1];
  if (!password || !proxy) throw Error('Unexpected local configuration. Check the existing installation.');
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
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('请在交互式终端中运行接入命令。');
  if (!win) process.umask(0o077);
  const marker = path.join(root,'managed.json');
  const saved = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker)) : null;
  if (saved && saved.origin!==origin)
    throw Error('Already managed by a different server.');
  if (!fs.existsSync(marker) && (fs.existsSync(config) || !await available(3773)))
    throw Error('An existing service or configuration was found. Port 3773 must be free. Nothing was replaced.');
  if (platform==='linux') {
    if (spawnSync('systemctl',['--user','show-environment'],quiet).status !== 0)
      throw Error('A running systemd user session is required. Sign in directly as your regular Linux user.');
    if (run('loginctl',['show-user',String(process.getuid()),'-p','Linger','--value']) !== 'yes') {
      console.log('Enabling user services at boot. Linux may request authorization.');
      run('loginctl',['enable-linger',os.userInfo().username],{stdio:'inherit'});
    }
  }
  if (!fs.existsSync(config) && !await available(3774)) throw Error('Local status port 3774 is busy.');
  prepareTools();
  const selection = await chooseCodex(saved?.codexHome);
  const data = path.join(root,'data');
  if (!fs.existsSync(marker) && !await available(3773)) throw Error('Port 3773 became busy. No tunnel was created.');
  const picker = syncModel(data,selection,saved?.picker);
  writeChanged(marker,JSON.stringify({origin,codexHome:selection.dir,picker}));
  service('server',[tools.t3,'serve','--mode','web','--host','127.0.0.1','--port','3773','--base-dir',data,'--no-browser'],selection);
  await waitUntil(t3Ready,'T3 did not report an unauthenticated session on 127.0.0.1:3773.');
  console.log('T3 is ready. Checking the gateway...');
  await startTunnel();
  console.log('Connected. T3 and the tunnel are set to start automatically. Workspace access requires separate approval.');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
