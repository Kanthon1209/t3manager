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

test('PowerShell builds both scheduled triggers without registering a task',()=>{
  const text=fs.readFileSync(path.join(__dirname,'setup.cjs'),'utf8');
  const psQuote=s=>"'"+s.replaceAll("'","''")+"'";
  const task=Function('os','psQuote',text.slice(text.indexOf('function windowsTask('),text.indexOf('function windowsService('))+'\nreturn windowsTask;')(os,psQuote);
  const command=task('fixture',"C:\\User's Home\\worker.cjs",'abc',false);
  // Construct actual Windows task objects, intercept all scheduler writes.
  const script=`
    $ErrorActionPreference='Stop'
    Import-Module ScheduledTasks
    function Get-ScheduledTask {}
    function Register-ScheduledTask($Trigger,$Settings,$Action,$Principal) {
      if ($Trigger.Count -ne 2 -or $Trigger[1].Repetition.Interval -ne 'PT1M') {throw 'bad triggers'}
      if ($Action.Arguments -notlike '*worker.cjs*' -or $Settings.MultipleInstances -ne 'IgnoreNew') {throw 'bad action'}
      $global:registered=$true
    }
    function Start-ScheduledTask { $global:started=$true }
    ${command}
    if (!$registered) {throw 'missing registration'}
    if (!$started) {throw 'missing start'}
  `;
  require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{stdio:'inherit'});
});
