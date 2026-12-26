const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {supervise,reachable} = require('./windows-runner.cjs');

function fixture(t) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'task test '));
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
  return {home,pid:path.join(home,'child.pid'),args:[process.execPath,'-e','setInterval(()=>{},1000)']};
}

test('restart clean and failed exits, then replace a hung child without overlap',{timeout:15000},async t=>{
  const job=fixture(t);
  const abort=new AbortController();
  const waits=[];
  let child, starts=0, checks=0;
  t.after(()=>{abort.abort();child?.kill();});
  await supervise(job,{
    signal:abort.signal,interval:10,retry:5,
    launch(file,args,opts) {
      assert.ok(!child || child.exitCode!==null || child.signalCode);
      assert.equal(opts.windowsHide,true);
      assert.equal(opts.stdio,'ignore');
      starts++;
      child=spawn(file,starts<3?['-e','process.exit('+(starts-1)+')']:args,opts);
      return child;
    },
    pause:async ms=>waits.push(ms),
    probe:async ()=>{
      if (starts<3) return false;
      assert.equal(fs.readFileSync(job.pid,'utf8'),String(child.pid));
      if (starts===4) { abort.abort();return true; }
      return ++checks===4;
    }
  });
  assert.equal(starts,4);
  assert.equal(checks,10);
  assert.deepEqual(waits,[5,10,5]);
  assert.equal(fs.existsSync(job.pid),false);
});

test('loopback health requires this proxy, and does not follow redirects',async t=>{
  const job=fixture(t);
  assert.equal(await reachable(job, async ()=>new Response('{}')),true);
  job.config=path.join(job.home,'frpc.toml');
  fs.writeFileSync(job.config,'name = "fixture"\nwebServer.password = "'+'a'.repeat(64)+'"');
  for(const [name,status,ok] of [['fixture','running',true],['other','running',false],['fixture','offline',false]]) {
    assert.equal(await reachable(job,async (url,options)=>{
      assert.equal(url,'http://127.0.0.1:3774/api/status');
      assert.equal(options.redirect,'error');
      return Response.json({http:[{name,status}]});
    }),ok);
  }
  assert.equal(await reachable(job,async ()=>{throw Error('offline');}),false);
});

const text=fs.readFileSync(path.join(__dirname,'setup.cjs'),'utf8');
const psQuote=s=>"'"+s.replaceAll("'","''")+"'";
const windowsProcesses=fs.readFileSync(path.join(__dirname,'windows-processes.ps1'),'utf8');
const {windowsTask,windowsLauncher}=Function('os','path','psQuote','windowsProcesses',
  text.slice(text.indexOf('function windowsLauncher('),text.indexOf('function windowsService('))+
  '\nreturn {windowsTask,windowsLauncher};')(os,path,psQuote,windowsProcesses);

// Loading ScheduledTasks for New-ScheduledTaskAction can shadow mocks. Rename
// all scheduler calls and their stubs together so a missing stub fails closed.
function isolateScheduler(script) {
  const isolated=script.replace(/\b(\w+)-ScheduledTask\b/gi,'$1-FixtureScheduledTask');
  assert.doesNotMatch(isolated,/\b(?!New-)\w+-ScheduledTask/i);
  return isolated;
}

test('windowless host waits for the worker and forwards its exit code',t=>{
  const {home}=fixture(t);
  const launcher=path.join(home,"User's 后台.js");
  const runner=path.join(home,"User's 后台.cjs");
  const marker=path.join(home,'finished');
  fs.writeFileSync(runner,"setTimeout(()=>{require('fs').writeFileSync('finished','ok');process.exit(23)},100);");
  const source=windowsLauncher(process.execPath,runner);
  assert.match(source,/, 0, true\)/);
  assert.doesNotMatch(source,/powershell|cmd\.exe/i);
  fs.writeFileSync(launcher,source);
  const invoke=arg=>require('node:child_process').spawnSync(
    path.join(process.env.SystemRoot,'System32','wscript.exe'),
    ['//B','//NoLogo','//E:JScript',launcher,arg],{cwd:home,timeout:10000});
  assert.equal(invoke('check').status,0);
  assert.equal(fs.existsSync(marker),false);
  assert.equal(invoke('abc').status,23);
  assert.equal(fs.readFileSync(marker,'utf8'),'ok');
});

test('both scheduled actions migrate from PowerShell and keep their triggers',t=>{
  const {home}=fixture(t);
  for (const service of ['server','tunnel']) {
    const command=windowsTask('fixture-'+service,path.join(home,"User's worker.js"),'abc',false);
    // Construct real action and trigger objects, intercept all scheduler writes.
    const script=`
      $ErrorActionPreference='Stop'
      Import-Module ScheduledTasks
      function Get-ScheduledTask {
        [pscustomobject]@{Settings=@{Enabled=$true}; State='Running'; Triggers=@(1,2);
          Actions=@(@{Execute='powershell.exe'; Arguments='-WindowStyle Hidden'})}
      }
      function Disable-ScheduledTask { $global:disabled=$true }
      function Enable-ScheduledTask { throw 'expected new task' }
      function Stop-ScheduledTask { if (!$disabled) {throw 'recovery enabled'}; $global:stopped=$true }
      function Register-ScheduledTask($Trigger,$Settings,$Action,$Principal) {
        if (!$stopped) {throw 'old task still running'}
        if ($Trigger.Count -ne 2 -or $Trigger[1].Repetition.Interval -ne 'PT1M') {throw 'bad triggers'}
        if ($Action.Execute -ne (Join-Path $env:SystemRoot 'System32\\wscript.exe')) {throw 'unexpected host'}
        if ($Action.Arguments -notlike '//B //NoLogo //E:JScript "*worker.js" abc' -or $Settings.MultipleInstances -ne 'IgnoreNew') {throw 'bad action'}
        $global:registered=$true
      }
      function Start-ScheduledTask { $global:started=$true }
      ${command}
      if (!$registered -or !$started) {throw 'incomplete registration'}
    `;
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',isolateScheduler(script)],{stdio:'inherit',windowsHide:true});
  }
});

test('tm disables recovery before stopping a managed task',t=>{
  const {home}=fixture(t);
  const {windowsCommand}=require('./tm.cjs');
  for (const name of ['t3-manager-server','t3-manager-tunnel']) {
    const script=String.raw`
      $ErrorActionPreference='Stop'
      $global:events=@()
      function Get-ScheduledTask($TaskName,$TaskPath) {
        if ($TaskPath -ne '\' -or $TaskName -ne '${name}-${os.userInfo().username.replaceAll("'","''")}') { throw 'unexpected target' }
        [pscustomobject]@{TaskName=$TaskName;State='Running'}
      }
      function Disable-ScheduledTask { $global:events+='disable' }
      function Stop-ScheduledTask { $global:events+='stop' }
      function Enable-ScheduledTask { $global:events+='enable' }
      function Start-ScheduledTask { $global:events+='start' }
      ${windowsCommand(name,'close',home)}
      ${windowsCommand(name,'start',home)}
      if (($events -join ',') -ne 'disable,stop,enable') { throw 'incorrect task transition' }
    `;
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',isolateScheduler(script)],{stdio:'inherit',windowsHide:true});
  }
});

function installedCLI(root) {
  // The installer bundles the shared client helpers into tm.cjs.
  const source=['client.cjs','tm.cjs'].map(name=>fs.readFileSync(path.join(__dirname,name),'utf8')).join('\n');
  fs.writeFileSync(path.join(root,'tm.cjs'),source);
  for (const name of ['windows-processes.ps1','windows-runner.cjs'])
    fs.copyFileSync(path.join(__dirname,name),path.join(root,name));
  return require(path.join(root,'tm.cjs'));
}

test('setup repairs conflicting workers without restarting a healthy task',t=>{
  const {home}=fixture(t);
  const command=windowsTask('fixture-server',path.join(home,'worker.js'),'abc',false);
  const workers=`
    function Get-T3WorkerState { $workerState }
    function Stop-T3Workers { $global:events+='cleanup' }
  `;
  const script=`
    $ErrorActionPreference='Stop'
    function Get-ScheduledTask {
      [pscustomobject]@{Settings=@{Enabled=$true}; State='Running'; Triggers=@(1,2); Actions=@($a)}
    }
    function Disable-ScheduledTask { $global:events+='disable' }
    function Stop-ScheduledTask { $global:events+='stop' }
    function Enable-ScheduledTask { $global:events+='enable' }
    function Start-ScheduledTask { $global:events+='start' }
    function Register-ScheduledTask { throw 'task did not change' }
    foreach ($workerState in 'running','conflict') {
      $global:events=@()
      & { ${command.replace(windowsProcesses,()=>workers)} }
      if ($workerState -eq 'running' -and $events.Count) { throw 'healthy task interrupted' }
      if ($workerState -eq 'conflict' -and ($events -join ',') -ne 'disable,stop,cleanup,enable,start') { throw 'conflicting workers ignored' }
    }
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',isolateScheduler(script)],{stdio:'inherit',windowsHide:true});
});

test('running tasks must own the listener before tm probes it',async()=>{
  const {tm,service}=require('./tm.cjs');
  // Exercise the actual status script with a synthetic process tree and
  // listener table. Never probe the developer's local services.
  const control=(name,action)=>service(name,action,'win32',(file,args)=>{
    const script=args.at(-1);
    const shim=`
      function Get-ScheduledTask($TaskName) { [pscustomobject]@{TaskName=$TaskName;State='Running'} }
      function Get-T3Workers {
        foreach ($kind in 'supervisor','child') {
          [pscustomobject]@{Kind=$kind;Process=[Diagnostics.Process]::GetCurrentProcess()}
        }
      }
      function Get-NetTCPConnection($State,$LocalAddress,$LocalPort) {
        if ($State -ne 'Listen' -or $LocalAddress -ne '127.0.0.1') { throw 'unexpected socket' }
        if ($LocalPort -eq 3773) { [pscustomobject]@{OwningProcess=$PID} }
        if ($LocalPort -eq 3774) { [pscustomobject]@{OwningProcess=0} }
      }
    `;
    args[args.length-1]=isolateScheduler(script.replace(windowsProcesses,()=>windowsProcesses+'\n'+shim));
    return execFileSync(file,args,{encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  });
  const log=[],probes=[];
  assert.equal(await tm('status',control,async job=>{probes.push(job);return true;},line=>log.push(line)),1);
  assert.deepEqual(probes,[{}]);
  assert.match(log[0],/T3 +就绪/);
  assert.match(log[1],/隧道 .*3774.*tm restart/);
  assert.equal(await tm('status',()=>'pending',assert.fail,line=>log.push(line)),1);
  assert.ok(log.slice(-2).every(line=>line.includes('尚未就绪')));
});

test('reset reaps disabled, PID-less supervisors and their own workers only',{timeout:45000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"tm's 测试 "));
  const children=[];
  t.after(async()=>{
    for (const child of children) {
      if (child.exitCode!==null || child.signalCode) continue;
      const done=once(child,'exit');
      child.kill();
      await done;
    }
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
  });
  const {tm,service}=installedCLI(root);
  const config=path.join(root,'frpc.toml');
  fs.writeFileSync(config,'test configuration');
  const log=[];
  // The only real processes touched here live under a disposable profile.
  // Suppress all task mutations, including on regression.
  let state='Running';
  const shim=`
    function Get-ScheduledTask($TaskName) { [pscustomobject]@{TaskName=$TaskName;State=$taskState} }
    function Disable-ScheduledTask { throw 'already disabled' }
    function Stop-ScheduledTask { throw 'already stopped' }
    function Enable-ScheduledTask { throw 'unexpected enable' }
    function Start-ScheduledTask { throw 'unexpected start' }
  `;
  const control=(name,action)=>service(name,action,'win32',(file,args)=>{
    args[args.length-1]=isolateScheduler("$taskState='"+state+"';"+shim+args.at(-1));
    return execFileSync(file,args,{encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  });
  const launch=(file,args)=>{
    const child=spawn(file,args,{cwd:root,windowsHide:true,stdio:'ignore'});
    children.push(child);
    return child;
  };
  // A tiny inert executable accepts the production argument layout without
  // starting an actual server or opening either of the user's ports.
  const server=path.join(root,'t3-0123456789ab','t3.exe');
  const tunnel=path.join(root,'frp-0123456789ab-repair-abc123456789','frpc.exe');
  for(const file of [server,tunnel]) fs.mkdirSync(path.dirname(file));
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "Add-Type -OutputAssembly "+psQuote(server)+" -OutputType ConsoleApplication -TypeDefinition 'public class Fixture { public static void Main() { System.Threading.Thread.Sleep(60000); } }'"],{windowsHide:true});
  fs.copyFileSync(server,tunnel);
  const node=path.join(root,'node-v22.24.0-win-x64.exe');
  fs.copyFileSync(process.execPath,node);
  const loops=[];
  for (const role of ['server','tunnel']) {
    const script=path.join(root,'t3-manager-'+role+'.cjs');
    fs.writeFileSync(script,'setInterval(()=>{},1000)');
    loops.push(launch(node,[script]));
    if (role==='server') loops.push(launch(node,[script,'a'.repeat(64)]));
  }
  // Two verified supervisors for one task, even without a live child.
  assert.equal(control('t3-manager-server','status'),'conflict');
  const ours=[
    ...loops,
    launch(server,['serve','--mode','web','--host','127.0.0.1','--port','3773','--base-dir',path.join(root,'data'),'--no-browser']),
    launch(tunnel,['-c',config])
  ];
  const other=launch(tunnel,['-c',config+'.other']);
  // A stale PID must never authorize stopping an unrelated process.
  fs.writeFileSync(path.join(root,'t3-manager-tunnel.pid'),String(other.pid));
  const exited=Promise.all(ours.map(child=>once(child,'exit')));
  // A private worker without the verified supervisor as its parent is stale.
  assert.equal(control('t3-manager-tunnel','status'),'conflict');
  state='Disabled';
  assert.equal(await tm('status',control,assert.fail,line=>log.push(line)),1);
  assert.equal(log.filter(line=>line.includes('残留进程')).length,2);
  const cancelled=async()=>false;
  assert.equal(await tm('reset',assert.fail,assert.fail,line=>log.push(line),cancelled),0);
  assert.ok(ours.every(child=>process.kill(child.pid,0)));
  assert.equal(fs.readFileSync(config,'utf8'),'test configuration');
  assert.equal(await tm('reset',control,async()=>false,line=>log.push(line),async()=>true),0);
  await exited;
  assert.ok(!fs.existsSync(config));
  assert.equal(other.exitCode,null);
  assert.equal(other.signalCode,null);
  assert.ok(process.kill(other.pid,0));
  assert.equal(control('t3-manager-server','status'),false);
  assert.equal(control('t3-manager-tunnel','status'),false);
});

test('reset retains credentials and reports a conflicting port after task cleanup',async t=>{
  const {home}=fixture(t);
  const {tm}=installedCLI(home);
  const config=path.join(home,'frpc.toml');
  fs.writeFileSync(config,'fixture');
  const operations=[];
  const stop=(name,action)=>operations.push([name,action]);
  await assert.rejects(tm('reset',stop,async job=>!!job.config,()=>{},async()=>true),/端口 3774 /);
  assert.deepEqual(operations,[['t3-manager-tunnel','close'],['t3-manager-server','close']]);
  assert.equal(fs.readFileSync(config,'utf8'),'fixture');
});
