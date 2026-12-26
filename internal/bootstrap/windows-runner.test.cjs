const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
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
const {windowsTask,windowsLauncher}=Function('os','psQuote',
  text.slice(text.indexOf('function windowsLauncher('),text.indexOf('function windowsService('))+
  '\nreturn {windowsTask,windowsLauncher};')(os,psQuote);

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

test('both scheduled actions migrate from PowerShell and keep their triggers',()=>{
  for (const service of ['server','tunnel']) {
    const command=windowsTask('fixture-'+service,"C:\\User's Home\\worker.js",'abc',false);
    // Construct real action and trigger objects, intercept all scheduler writes.
    const script=`
      $ErrorActionPreference='Stop'
      Import-Module ScheduledTasks
      function Get-ScheduledTask {
        [pscustomobject]@{Settings=@{Enabled=$true}; State='Running'; Triggers=@(1,2);
          Actions=@(@{Execute='powershell.exe'; Arguments='-WindowStyle Hidden'})}
      }
      function Stop-ScheduledTask { $global:stopped=$true }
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
    require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{stdio:'inherit'});
  }
});

test('tm disables recovery before stopping a managed task',()=>{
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
      ${windowsCommand(name,'close')}
      ${windowsCommand(name,'start')}
      if (($events -join ',') -ne 'disable,stop,enable') { throw 'incorrect task transition' }
    `;
    require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{stdio:'inherit'});
  }
});
