// Run with the rendered installer and an isolated home directory (scripts_test.go).
const assert=require('node:assert/strict');
const test=require('node:test');
const answers=(...values)=>async()=>values.shift();
const sample={label:'Demo',url:'https://example.invalid/v1',model:'demo/one',custom:true,usable:true};
const mock=async()=>sample;
const original=path.join(home,'.codex');
fs.mkdirSync(root,{recursive:true});
fs.mkdirSync(original);
const initial=path.join(original,'config.toml');
atomic(initial,'# keep user settings');

test('prefer effective provider over cached ChatGPT account and distinguish API keys',async()=>{
  const account={account:{type:'chatgpt'}};
  assert.equal(classifyCodex({},account).official,true);
  assert.equal(classifyCodex({},{}).usable,false);
  assert.equal(classifyCodex({},{account:{type:'apiKey'}}).official,undefined);
  assert.equal(classifyCodex({model_provider:'other',model_providers:{other:{env_key:'DEMO'}}},account).needsEnv,true);
  assert.equal(classifyCodex({openai_base_url:sample.url},account).custom,true);
  const official=async()=>classifyCodex({},account);
  assert.equal((await chooseCodex(undefined,answers('2'),official)).dir,original);
  assert.equal((await chooseCodex(root,answers('3'),mock)).dir,original);
  await assert.rejects(chooseCodex(undefined,answers(''),async()=>({usable:false})));
  if (!process.stdin.isTTY) await assert.rejects(main(),/交互式终端/);
});

test('custom configuration, keep, repeat and change only the local key',async()=>{
  const key='synthetic-test-value';
  const configure=value=>chooseCodex(undefined,answers('1',sample.url,sample.model,value),mock);
  const choice=await configure(key);
  assert.equal(choice.restart,true);
  assert.equal((await chooseCodex(choice.dir,answers(''),mock)).dir,choice.dir);
  assert.equal((await configure(key)).restart,false);
  const file=path.join(choice.dir,'provider.key');
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  assert.equal(fs.readFileSync(file,'utf8'),key);
  assert.equal(fs.readFileSync(initial,'utf8'),'# keep user settings');
  const config=fs.readFileSync(path.join(choice.dir,'config.toml'),'utf8');
  assert.ok(!config.includes(key));
  assert.ok(config.includes('wire_api = "responses"'));
  assert.ok(config.includes('[model_providers.t3_custom.auth]'));
  assert.equal((await configure('replacement')).restart,true);
  assert.equal(fs.readFileSync(file,'utf8'),'replacement');
  fs.unlinkSync(file);
  await assert.rejects(chooseCodex(choice.dir,answers('1'),mock));
});

test('reject unsafe endpoints, invalid models and invalid Codex configurations',async()=>{
  for (const url of ['http://example.org','https://a:b@example.org','https://example.org/?key=x','invalid'])
    assert.throws(()=>validateURL(url));
  await assert.rejects(customProvider(answers(sample.url,'bad"model','x'),mock));
  await assert.rejects(customProvider(answers(sample.url,'demo',''),mock));
  await assert.rejects(customProvider(answers(sample.url,'different','x'),mock));
  assert.ok(!fs.readdirSync(root).some(d=>fs.existsSync(path.join(root,d,'provider.key'))));
});

test('model picker updates only installer defaults and keeps manual settings',()=>{
  const data=path.join(root,'data');
  const file=path.join(data,'userdata/settings.json');
  const first=syncModel(data,{model:'a'});
  const keep={model:'a'};
  syncModel(data,keep,first);
  assert.equal(keep.restart,undefined);
  const second=syncModel(data,{model:'b'},first);
  const settings=JSON.parse(fs.readFileSync(file));
  assert.deepEqual(settings.providerInstances.codex.config.customModels,['b']);
  assert.equal(settings.defaultModelSelection.model,'b');
  settings.defaultModelSelection={instanceId:'other',model:'manual'};
  atomic(file,JSON.stringify(settings));
  syncModel(data,{},second);
  assert.equal(JSON.parse(fs.readFileSync(file)).defaultModelSelection.model,'manual');
});

test('check actual versions and reuse an active, unchanged Linux service',async ()=>{
  const bin=path.join(root,'bin');
  fs.mkdirSync(bin);
  function fake(name,script) {
    const file=path.join(bin,name);
    fs.writeFileSync(file,'#!/bin/sh\n'+script+'\n',{mode:0o700});
    return file;
  }
  const previous=process.env.PATH;
  process.env.PATH=bin;
  try {
    tools.codex=fake('codex','echo codex-cli 0.180.0');
    tools.t3=fake('t3','echo t3 v0.1.18');
    tools.frpc=fake('frpc','echo 0.72.1');
    await prepareTools();
    assert.equal(versionMatches(tools.codex,'--version','codex-cli 0.18'),false);
    const log=path.join(root,'commands');
    fake('systemctl','echo "$2" >> "'+log+'"');
    const select={dir:original};
    service('server',[tools.t3],select);
    fs.truncateSync(log);
    service('server',[tools.t3],select);
    assert.equal(fs.readFileSync(log,'utf8'),'is-enabled\nis-active\n');
    service('server',[tools.t3],{dir:root});
    assert.match(fs.readFileSync(log,'utf8'),/restart/);
    const unit=fs.readFileSync(path.join(home,'.config/systemd/user/t3-manager-server.service'),'utf8');
    assert.ok(unit.includes('CODEX_HOME='+root));
    assert.ok(!unit.includes('synthetic-test-value'));
  } finally { process.env.PATH=previous; }
});

test('a new device asks for the endpoint immediately and never starts login',async()=>{
  const inspect=async dir=>dir===original ? classifyCodex({}, {}) : sample;
  const fields=[];
  const values=[sample.url,sample.model,'sample-value'];
  const selected=await chooseCodex(undefined,async(text,hidden)=>{
    fields.push({text,hidden});
    return values.shift();
  },inspect);
  assert.equal(fields.length,3);
  assert.match(fields[0].text,/Base URL/);
  assert.equal(fields[2].hidden,true);
  assert.equal(selected.model,sample.model);
  const official=async dir=>dir===original ? classifyCodex({},{account:{type:'chatgpt'}}) : sample;
  const next=await chooseCodex(undefined,answers('',sample.url,sample.model,'sample-value'),official);
  assert.equal(next.dir,selected.dir);
  assert.equal(fs.readFileSync(initial,'utf8'),'# keep user settings');
});

test('retry a dropped connection with one pairing nonce and a bounded delay',async()=>{
  const nonce=random();
  const calls=[],delays=[];
  const replies=[{failure:'curl 56'},{failure:'Node ECONNRESET'},{status:503},
    {status:202},{status:200,profile:{host:'example.org'}}];
  const client=id=>async(input,timeout)=>{
    assert.ok(input===nonce);
    assert.equal(timeout,10000);
    calls.push(id);
    return replies.shift();
  };
  const profile=await waitForProfile(nonce,[client(0),client(1)],async ms=>delays.push(ms));
  assert.equal(profile.host,'example.org');
  assert.deepEqual(calls,[0,1,0,0,0]);
  assert.deepEqual(delays,[1500,3000,6000,3000]);
});

test('do not retry refusal, an incomplete success, or past the deadline',async()=>{
  const noRetry=async()=>assert.fail('unexpected retry');
  for (const status of [400,403,409,200,302]) {
    await assert.rejects(waitForProfile(random(),[()=>({status})],noRetry),
      status===200 ? /未完整收到/ : new RegExp('HTTP '+status));
  }
  let clock=0;
  const busy=()=>({status:429});
  await assert.rejects(waitForProfile(random(),[busy,busy],async ms=>{clock+=ms;},()=>clock),/超时/);
  assert.equal(clock,600000);
});

test('curl sends the nonce over stdin only, never follows redirects or returns raw errors',()=>{
  const nonce=random();
  const success=curlRedeem(nonce,10000,(file,args,options)=>{
    assert.equal(file,'curl');
    assert.ok(!args.join(' ').includes(nonce));
    assert.ok(JSON.parse(options.input).nonce===nonce);
    assert.ok(args.includes('@-') && args.includes('--http1.1'));
    assert.ok(!args.includes('-L') && !args.includes('-k'));
    return {status:0,stdout:'{"host":"demo.example.org"}\n\n200'};
  });
  assert.equal(success.profile.host,'demo.example.org');
  assert.deepEqual(curlRedeem(nonce,10000,()=>({status:56,stderr:nonce,stdout:'\n000'})),{failure:'curl 56'});
  assert.deepEqual(curlRedeem(nonce,10000,()=>({status:18,stdout:'{\n200'})),{status:200,profile:null});
  assert.deepEqual(curlRedeem(nonce,10000,()=>({status:0,stdout:'\n202'})),{status:202,profile:null});
});

test('Node connection errors are reduced to diagnostic codes',async()=>{
  const originalFetch=global.fetch;
  try {
    global.fetch=async()=>{throw Object.assign(new Error('private'),{cause:{code:'ECONNRESET'}});};
    assert.deepEqual(await nodeRedeem(random(),10000),{failure:'Node ECONNRESET'});
    global.fetch=async()=>new Response('{',{status:200});
    assert.deepEqual(await nodeRedeem(random(),10000),{status:200,profile:null});
  } finally {global.fetch=originalFetch;}
});

test('issue fresh T3 pairing credentials for the saved workspace only in a terminal',()=>{
  const profile={host:'work.example.org',gateway:'work.example.org',proxy:'work',token:random()};
  const workspace=workspaceOrigin(tunnelConfig(profile,random()));
  const device={host:profile.host,workspace:profile.host,id:42};
  assert.equal(workspace,'https://work.example.org');
  for (const host of ['bad..example','work.example.org/other','name@other.org','-host.org',''])
    assert.throws(()=>workspaceOrigin('customDomains = ["'+host+'"]'));
  const data=path.join(root,'private data');
  const output=[];
  const terminal={isTTY:true,write:line=>output.push(line)};
  let calls=0;
  const create=(file,args,options)=>{
    assert.equal(file,tools.t3);
    assert.deepEqual(args,['auth','pairing','create','--base-dir',data,'--ttl','5m','--base-url',workspace,'--json']);
    assert.deepEqual(options.stdio,['ignore','pipe','pipe']);
    const credential='demo-code-'+(++calls);
    return JSON.stringify({credential,pairUrl:workspace+'/pair#token='+credential,extra:'unrelated'});
  };
  assert.throws(()=>showWorkspacePairing(data,device,{...terminal,isTTY:false},create),/交互式/);
  assert.equal(calls,0);
  for (let i=1;i<=2;i++) {
    showWorkspacePairing(data,device,terminal,create);
    const text=output[i-1];
    assert.ok(text.includes(workspace+'/pair#token=demo-code-'+i+'\n'));
    assert.ok(text.trimEnd().endsWith('demo-code-'+i));
    assert.ok(!text.includes('unrelated') && !text.includes(profile.token));
  }
  assert.equal(calls,2);
  showWorkspacePairing(data,{...device,workspace:'ws-test.example.org'},terminal,create);
  assert.ok(output[2].includes(workspace+'/pair?device=42#token=demo-code-3\n'));
  assert.ok(!output[2].includes('ws-test'));
});

test('pairing errors never echo CLI output or display a mismatched link',()=>{
  const workspace='https://work.example.org';
  const terminal={isTTY:true,write:()=>{writes++;}};
  let writes=0;
  for (const attempt of [
    ()=>{throw Error('private');},()=>'private',()=>'{}',
    ()=>JSON.stringify({credential:'private',pairUrl:'https://other.example.org/pair#token=private'}),
    ()=>JSON.stringify({credential:'private',pairUrl:workspace+'/pair#token=different'}),
    ()=>JSON.stringify({credential:'private\nvalue',pairUrl:workspace+'/pair#token=private\nvalue'})
  ]) assert.throws(()=>showWorkspacePairing(root,{host:'work.example.org',workspace:'work.example.org',id:1},terminal,attempt),
    error=>error.message.includes('隧道已连接') && !error.message.includes('private'));
  assert.equal(writes,0);
});

test('dedicated command redeems through the request body without interactive approval',async()=>{
  const invite='B'.repeat(26);
  const profile={host:'desk.pc.example.org'};
  const result=await pair(invite,async proof=>{
    assert.deepEqual(JSON.parse(redemptionBody(proof)),{invite});
    return profile;
  });
  assert.deepEqual(result,profile);
  await assert.rejects(pair('broken'),/不完整/);
  await assert.rejects(pair(random()),/重新复制/);
  curlRedeem(invite,10000,(file,args,options)=>{
    assert.ok(!args.join(' ').includes(invite));
    assert.deepEqual(JSON.parse(options.input),{invite});
    return {status:0,stdout:'\n410'};
  });
  for (const status of [202,410]) {
    await assert.rejects(waitForProfile(invite,[()=>({status})],()=>assert.fail('unexpected retry')),/失效/);
  }
});

test('tool download follows HTTPS redirects and rejects insecure destinations',async ()=>{
  const archive=path.join(root,'example.zip');
  const redirect=location=>new Response(null,{status:302,headers:{location}});
  const calls=[];
  await downloadTool('https://example.org/start',archive,async (url,options)=>{
    assert.equal(options.redirect,'manual');
    calls.push(url);
    return calls.length===1 ? redirect('/archive') : new Response('complete');
  });
  assert.deepEqual(calls,['https://example.org/start','https://example.org/archive']);
  assert.equal(fs.readFileSync(archive,'utf8'),'complete');
  await assert.rejects(downloadTool('https://example.org/start',archive,
    async ()=>redirect('http://example.org/unsafe')),/Expected HTTPS/);
});

test('Windows tasks recover after logon and only accept their own listener',()=>{
  const script=windowsTask('t3-manager-server',"C:\\User's Home\\worker.js",'abc',false);
  assert.match(script,/wscript\.exe/);
  assert.doesNotMatch(script,/powershell\.exe|-WindowStyle/i);
  assert.match(script,/-AtLogOn -User/);
  assert.match(script,/-RepetitionInterval \(New-TimeSpan -Minutes 1\)/);
  assert.match(script,/-MultipleInstances IgnoreNew/);
  assert.match(script,/-LogonType Interactive -RunLevel Limited/);
  assert.ok(!script.includes('T3_INVITE'));
  const pid=path.join(root,'t3-manager-server.pid');
  fs.writeFileSync(pid,'101');
  assert.equal(ownsListener('server',3773,' TCP 127.0.0.1:3773 0.0.0.0:0 LISTENING 101'),true);
  assert.equal(ownsListener('server',3773,' TCP 127.0.0.1:3773 0.0.0.0:0 LISTENING 102'),false);
  assert.equal(ownsListener('server',3773,' TCP 127.0.0.1:3773 127.0.0.1:9001 ESTABLISHED 101'),false);
});

test('install tm once per user and control only the two managed services',async()=>{
  installCLI();
  installCLI();
  const bin=path.join(root,'bin');
  const cli=path.join(bin,'tm');
  assert.match(run(cli,['version']),/^T3 Manager 1\.2\.3  Node.js v/);
  const profile=fs.readFileSync(path.join(home,'.profile'),'utf8');
  assert.equal(profile.split('# T3 Manager').length,2);
  assert.equal(run('/bin/sh',['-c','. "$HOME/.profile"; command -v tm']),cli);
  const {tm,service}=require(path.join(root,'tm.cjs'));
  const commands=[];
  const log=[];
  const exec=(file,args)=>{commands.push([file,...args]);return 'active';};
  const control=(name,action)=>service(name,action,'linux',exec);
  const write=text=>log.push(text);
  fs.writeFileSync(config,'private');
  assert.equal(await tm('status',control,async job=>!job.config,write),1);
  assert.match(log[0],/T3 +就绪/);
  assert.match(log[1],/隧道 +运行中/);
  assert.equal(await tm('status',control,async()=>true,write),0);
  assert.ok(!log.join('').includes('private'));
  commands.length=0;
  assert.equal(await tm('close',control,async()=>false,write),0);
  assert.equal(await tm('start',control,undefined,write),0);
  assert.deepEqual(commands,['tunnel','server','server','tunnel'].map((name,i)=>
    ['systemctl','--user',i<2?'disable':'enable','--now','t3-manager-'+name+'.service']));
  assert.equal(fs.readFileSync(config,'utf8'),'private');
  commands.length=0;
  for (const action of ['close','start']) service('t3-manager-server',action,'darwin',exec);
  assert.deepEqual(commands.map(c=>c[1]),['disable','print','bootout','enable','print','kickstart']);
  const operations=[];
  await assert.rejects(tm('close',name=>{operations.push(name);throw Error('private');}),/操作失败/);
  assert.deepEqual(operations,['t3-manager-tunnel','t3-manager-server']);
  fs.unlinkSync(config);
  await assert.rejects(tm('start',()=>assert.fail()),/尚未完成/);
  assert.equal(await tm('bogus',()=>assert.fail(),undefined,write),2);
});

test('tm reset requires confirmation and clears only a stopped, unchanged tunnel configuration',async()=>{
  installCLI();
  const cli=path.join(root,'bin','tm');
  const {tm}=require(path.join(root,'tm.cjs'));
  assert.match(run(cli,['help']),/tm reset/);
  const retained=['managed.json','data/userdata/settings.json','provider-test/provider.key'];
  for (const file of retained) {
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    atomic(path.join(root,file),'keep');
  }
  atomic(config,'synthetic-credential');
  const calls=[],log=[];
  const control=(name,action)=>calls.push([name,action]);
  const stopped=async()=>false;
  const write=text=>log.push(text);
  const yes=async()=>true;
  const piped=spawnSync(cli,['reset'],{input:'RESET\n',encoding:'utf8'});
  assert.equal(piped.status,1);
  assert.match(piped.stderr,/交互式终端/);
  assert.equal(await tm('reset',control,stopped,write,async()=>false),0);
  assert.deepEqual(calls,[]);
  await assert.rejects(tm('reset',()=>{throw Error('failed');},stopped,write,yes),/操作失败/);
  await assert.rejects(tm('reset',control,async job=>!!job.config,write,yes),/端口/);
  assert.equal(fs.readFileSync(config,'utf8'),'synthetic-credential');
  await assert.rejects(tm('reset',control,stopped,write,async()=>{
    atomic(config,'new-credential');
    return true;
  }),/配置已更改/);
  assert.equal(fs.readFileSync(config,'utf8'),'new-credential');
  calls.length=0;
  assert.equal(await tm('reset',control,stopped,write,yes),0);
  assert.deepEqual(calls,[['t3-manager-tunnel','close'],['t3-manager-server','close']]);
  assert.equal(fs.existsSync(config),false);
  for (const file of retained) assert.equal(fs.readFileSync(path.join(root,file),'utf8'),'keep');
  assert.equal(await tm('reset',assert.fail,stopped,write,assert.fail),0);
  await assert.rejects(tm('start',assert.fail,stopped,write),/专属命令/);
  assert.doesNotMatch(log.join(''),/credential/);
});

test('tm distinguishes service controls, binding status and confirmed logout',async()=>{
  installCLI();
  const {tm}=require(path.join(root,'tm.cjs'));
  const host='old.pc.example.org';
  const token=random();
  const text=tunnelConfig({host,gateway:host,proxy:'old',token},random());
  const info={id:2,name:'Desk',host:'desk.pc.example.org',workspace:'ws-demo.pc.example.org',paused:false,version:'1.2.3'};
  const calls=[],output=[],requests=[];
  const control=(name,action)=>{calls.push([name,action]);return true;};
  const log=line=>output.push(line);
  const stopped=async()=>false;
  const confirm=async word=>{assert.equal(word,'LOGOUT');return true;};
  const originalFetch=global.fetch;
  let status=200;
  atomic(config,text);
  try {
    global.fetch=async(url,options)=>{
      requests.push({url,options});
      return status===200 ? Response.json(info) : new Response(null,{status});
    };
    assert.equal(await tm('',control,async()=>true,log),0);
    assert.match(output.join(' '),/Desk.*desk\.pc\.example\.org/);
    calls.length=0;
    for (const action of ['stop','restart']) assert.equal(await tm(action,control,stopped,log),0);
    assert.deepEqual(calls.map(c=>c[1]),['close','close','close','close','start','start']);
    calls.length=0;
    await tm('logout',control,stopped,log,async()=>false);
    await assert.rejects(tm('logout',control,stopped,log,async()=>{atomic(config,text+'\n');return true;}),/配置已更改/);
    assert.equal(requests.length,1);
    for (status of [403,503]) {
      await assert.rejects(tm('logout',control,stopped,log,confirm),/凭据无效|未能确认/);
      assert.ok(fs.existsSync(config));
      assert.deepEqual(calls,[]);
    }
    status=204;
    assert.equal(await tm('logout',control,stopped,log,confirm),0);
    assert.ok(!fs.existsSync(config));
    assert.deepEqual(calls.map(c=>c[1]),['close','close']);
    status=410;
    atomic(config,text);
    assert.equal(await tm('logout',control,stopped,log,confirm),0);
    assert.ok(!fs.existsSync(config));
    for (const [i,{url,options}] of requests.entries()) {
      const action=i?'logout':'status';
      assert.equal(url,origin+'/api/enrollment/device');
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.Origin,origin);
      assert.deepEqual(JSON.parse(options.body),{host,action,
        proof:crypto.createHmac('sha256',token).update('tm/v1/'+action+'/'+host).digest('hex')});
    }
    assert.ok(!JSON.stringify([output,requests]).includes(token));
    assert.ok(!output.join('').includes(JSON.parse(requests[0].options.body).proof));
    await assert.rejects(deviceInfo(text,origin,'status',async()=>Response.json({...info,workspace:'desk.other.example.org'})),/不完整/);
    await assert.rejects(deviceInfo(text.replace(host,'relay.example.org'),origin,'logout'),/不匹配/);
    const fallback=curlDevice(origin+'/api/enrollment/device',origin,'private',(file,args,opts)=>{
      assert.equal(opts.input,'private');
      assert.ok(!args.join('').includes('private'));
      return {status:0,stdout:'\n410'};
    });
    assert.equal(fallback.status,410);
    assert.equal((await chooseCodex(original,assert.fail,mock,true)).dir,original);
  } finally {global.fetch=originalFetch;}
});

test('tm updates only from its management origin and never passes invitations',async()=>{
  installCLI();
  const {tm,runInstaller}=require(path.join(root,'tm.cjs'));
  await assert.rejects(tm('pair'),/交互式/);
  await assert.rejects(tm('update'),/交互式/);
  await assert.rejects(tm('login'),/交互式/);
  const descriptors=[process.stdin,process.stdout].map(stream=>Object.getOwnPropertyDescriptor(stream,'isTTY'));
  const body='#!/bin/sh\n# '+origin;
  let file;
  try {
    for (const stream of [process.stdin,process.stdout]) Object.defineProperty(stream,'isTTY',{configurable:true,value:true});
    process.env.T3_INVITE='test-only';
    for (const action of ['update','configure','login']) {
      process.env.T3_MANAGER_UPDATE='1';
      process.env.T3_MANAGER_CONFIGURE='1';
      await runInstaller(action,async(url,opts)=>{
        assert.equal(url,origin+'/install.sh');
        assert.equal(opts.redirect,'error');
        return new Response(body);
      },(bin,args,{env})=>{
        assert.equal(bin,'/bin/sh');
        assert.equal(env.T3_INVITE,undefined);
        assert.equal(env.T3_MANAGER_UPDATE,action==='update'?'1':undefined);
        assert.equal(env.T3_MANAGER_CONFIGURE,action==='configure'?'1':undefined);
        file=args[0];
        assert.equal(fs.readFileSync(file,'utf8'),body);
        return {status:0};
      });
      assert.equal(fs.existsSync(file),false);
    }
    await assert.rejects(runInstaller('update',async()=>new Response('#!/bin/sh\n# different'),assert.fail),/不匹配/);
  } finally {
    delete process.env.T3_INVITE;
    delete process.env.T3_MANAGER_UPDATE;
    delete process.env.T3_MANAGER_CONFIGURE;
    [process.stdin,process.stdout].forEach((stream,i)=>{
      if (descriptors[i]) Object.defineProperty(stream,'isTTY',descriptors[i]);
      else delete stream.isTTY;
    });
  }
});

test('retired fixed profiles can be cleaned locally without contacting either gateway',async()=>{
  installCLI();
  const {tm}=require(path.join(root,'tm.cjs'));
  const host='work.example.org',gateway='relay.example.org',token=random();
  const profile={host,gateway:host,proxy:'work',token};
  assert.throws(()=>tunnelConfig({...profile,gateway},random()),/Invalid gateway/);
  const old=tunnelConfig(profile,random()).replaceAll('= "'+host+'"','= "'+gateway+'"');
  assert.equal(retiredProfile(old),true);
  assert.deepEqual(await deviceInfo(old,origin,'status',assert.fail),{revoked:true,retired:true});
  const calls=[],output=[];
  const control=(name,action)=>calls.push([name,action]);
  const log=value=>output.push(value);
  const stopped=async()=>false;
  const originalFetch=global.fetch;
  global.fetch=async()=>{calls.push('unexpected request');throw Error();};
  try {
    for (const action of ['logout','reset']) {
      atomic(config,old);
      const yes=async word=>{assert.equal(word,action==='logout'?'LOGOUT':'RESET');return true;};
      for (const command of ['start','restart'])
        await assert.rejects(tm(command,control,stopped,log),/已停用/);
      await tm(action,control,stopped,log,async()=>false);
      assert.equal(fs.readFileSync(config,'utf8'),old);
      assert.deepEqual(calls,[]);
      await assert.rejects(tm(action,()=>{throw Error();},stopped,log,yes),/操作失败/);
      assert.equal(fs.readFileSync(config,'utf8'),old);
      await tm(action,control,stopped,log,yes);
      assert.equal(fs.existsSync(config),false);
      assert.deepEqual(calls.splice(0),[['t3-manager-tunnel','close'],['t3-manager-server','close']]);
    }
    assert.ok(!output.join('').includes(token));
    assert.doesNotMatch(output.join(''),/需联系管理员|仍需|管理台已解绑/);
    assert.equal(fs.readFileSync(path.join(root,'managed.json'),'utf8'),'keep');
  } finally {global.fetch=originalFetch;}
});
