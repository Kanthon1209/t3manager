// Read effective routing and account type through Codex itself. Its raw replies can
// contain credentials and must never be logged or included in pairing requests.
function codexEnv(dir) {
  const env = {...process.env, CODEX_HOME: dir};
  for (const key of ['OPENAI_BASE_URL','OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN'])
    delete env[key];
  return env;
}

function inspectCodex(dir) {
  const unknown = {label:'配置无法读取', usable:false,unreadable:true};
  if (!fs.existsSync(dir)) return Promise.resolve({label:'未配置', usable:false});
  return new Promise(resolve=>{
    const child = spawn(tools.codex,['app-server'],{
      cwd:home, env:codexEnv(dir), stdio:['pipe','pipe','ignore'],windowsHide:true
    });
    const lines = require('node:readline').createInterface({input:child.stdout});
    const timer = setTimeout(()=>finish(unknown),20000);
    let config, finished=false;
    function finish(state) {
      if (finished) return;
      finished=true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      resolve(state);
    }
    function request(id,method,params) {
      child.stdin.write(JSON.stringify({id,method,params})+'\n');
    }
    child.on('error',()=>finish(unknown));
    child.stdin.on('error',()=>finish(unknown));
    child.on('exit',()=>finish(unknown));
    lines.on('line',line=>{
      try {
        const {id,result,error} = JSON.parse(line);
        if (error) return finish(unknown);
        if (id===1) {
          child.stdin.write('{"method":"initialized"}\n');
          request(2,'config/read',{});
        } else if (id===2) {
          config=result.config;
          request(3,'account/read',{refreshToken:false});
        } else if (id===3) finish(classifyCodex(config,result));
      } catch { finish(unknown); }
    });
    request(1,'initialize',{clientInfo:{name:'t3_manager_setup',version:'1'}});
  });
}

function classifyCodex(config,account) {
  const id = config.model_provider || 'openai';
  const provider = config.model_providers?.[id];
  const url = id==='openai' ? config.openai_base_url : provider?.base_url;
  if (id!=='openai' || (url && new URL(url).origin!=='https://api.openai.com')) {
    const host = url ? new URL(url).hostname : '';
    const label = host ? '自定义服务商 ('+host+')' : '自定义服务商';
    const needsLogin = account.requiresOpenaiAuth && !account.account;
    const needsEnv = !!provider?.env_key || Object.keys(provider?.env_http_headers || {}).length>0;
    return {label:label+(needsLogin?'，需要登录':''),usable:!needsLogin,custom:true,needsEnv,
      model:config.model, url};
  }
  const type = account.account?.type;
  if (type==='chatgpt') return {label:'已登录 ChatGPT 官方账号',official:true,usable:true};
  if (type==='apiKey') return {label:'OpenAI API Key',usable:true};
  return {label:'未登录 ChatGPT',usable:false};
}

// Avoid echoing the key, including on terminals with line editing enabled.
async function prompt(text,secret=false) {
  const output = secret ? new (require('node:stream').Writable)({
    write(chunk,encoding,done) { done(); }
  }) : process.stdout;
  const rl = require('node:readline/promises').createInterface({
    input:process.stdin,output,terminal:true,historySize:0
  });
  const abort = new AbortController();
  rl.once('SIGINT',()=>abort.abort());
  rl.once('close',()=>abort.abort());
  try {
    if (secret) process.stdout.write(text);
    return (await rl.question(secret?'':text,{signal:abort.signal})).trim();
  } catch { throw Error('已取消设置。'); }
  finally {
    rl.close();
    if (secret) process.stdout.write('\n');
  }
}

function validateURL(input) {
  let url;
  try { url=new URL(input); } catch {}
  if (!url || url.protocol!=='https:' || url.username || url.password || url.search || url.hash ||
      /[\s?#\\]/.test(input)) throw Error('请使用不含账号、密钥或查询参数的 HTTPS 地址。');
  return url.href.replace(/\/+$/,'');
}

async function customProvider(ask,inspect) {
  const url=validateURL(await ask('服务商 Base URL（支持 Responses API，如 https://example.com/v1）: '));
  const model=await ask('模型名称: ');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$/.test(model)) throw Error('模型名称无效。');
  const key=await ask('API Key（隐藏输入，仅保存在本机）: ',true);
  if (!/^[!-~]{1,8192}$/.test(key)) throw Error('API Key 无效。');
  // A changed endpoint must never get a previous endpoint's key.
  const dir=path.join(root,'provider-'+sha(JSON.stringify([url,model])).slice(0,24));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const keyFile=path.join(dir,'provider.key');
  const args=['-e',"process.stdout.write(require('node:fs').readFileSync(process.argv[1]))",keyFile];
  const content=[
    'model_provider = "t3_custom"','model = '+JSON.stringify(model),
    '[model_providers.t3_custom]','name = "Custom"','wire_api = "responses"',
    'base_url = '+JSON.stringify(url),'[model_providers.t3_custom.auth]',
    'command = '+JSON.stringify(process.execPath),'args = '+JSON.stringify(args),''
  ].join('\n');
  const configFile=path.join(dir,'config.toml');
  const previous=fs.existsSync(configFile) ? fs.readFileSync(configFile,'utf8') : null;
  const changed=writeChanged(configFile,content);
  const state=await inspect(dir);
  if (!state.custom || !state.usable || state.url!==url || state.model!==model) {
    if (changed) {
      if (previous===null) fs.unlinkSync(configFile);
      else atomic(configFile,previous);
    }
    throw Error('Codex 未能加载新服务商，未保存密钥。');
  }
  const rotated=writeChanged(keyFile,key);
  return {dir,model,restart:changed || rotated};
}

async function chooseCodex(saved,ask=prompt,inspect=inspectCodex) {
  const original=path.resolve(process.env.CODEX_HOME || path.join(home,'.codex'));
  const dir=saved || original;
  const state=await inspect(dir);
  if (path.dirname(dir)===root && path.basename(dir).startsWith('provider-') &&
      (!state.custom || !fs.existsSync(path.join(dir,'provider.key')))) {
    state.usable=false;
    state.label='专用服务商配置或密钥缺失，请重新配置';
  }
  console.log('当前 Codex 方式：'+state.label);
  if (state.needsEnv) console.log('此配置依赖环境变量。请确认后台服务可读取它，或选 3 单独配置密钥。');
  const options = [
    ...(state.usable?['1 保留当前设置（默认）']:[]),
    '2 ChatGPT 官方登录','3 自定义服务商',
    ...(dir!==original?['4 使用电脑原有的 Codex 配置']:[])
  ];
  const choice=await ask(options.join('  ')+'\n请选择: ');
  if (state.usable && (choice==='' || choice==='1')) return {dir,model:state.custom ? state.model : undefined};
  if (choice==='3') return customProvider(ask,inspect);
  if (choice==='4' && dir!==original) {
    const local=await inspect(original);
    if (!local.usable) throw Error('原有 Codex 配置不可用，请重新选择。');
    console.log('已选择电脑原有配置：'+local.label);
    if (local.needsEnv) console.log('请确认后台服务能读取此配置依赖的环境变量。');
    return {dir:original,model:local.custom ? local.model : undefined};
  }
  if (choice!=='2') throw Error('请选择列出的方式后重试。');
  if (state.official) return {dir};
  if (dir!==original && (await inspect(original)).official) return {dir:original};
  const official=path.join(root,'official');
  fs.mkdirSync(official,{recursive:true,mode:0o700});
  const current=await inspect(official);
  if (!current.official) {
    if (current.custom || current.usable || current.unreadable)
      throw Error('专用登录目录已有其他配置，请检查后重试。');
    run(tools.codex,['login',...(process.env.SSH_CONNECTION?['--device-auth']:[])],
        {cwd:home,env:codexEnv(official),stdio:'inherit'});
    if (!(await inspect(official)).official) throw Error('未能确认 ChatGPT 登录。');
  }
  return {dir:official};
}

// T3 maintains its own model picker. Preserve manual defaults and unrelated settings.
function syncModel(data,selection,previous) {
  const model=selection.model;
  if (!model && !previous) return;
  const dir=path.join(data,'userdata');
  const file=path.join(dir,'settings.json');
  let settings;
  try { settings=fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {}; }
  catch { throw Error('请检查本机 T3 设置文件，原文件已保留。'); }
  const before=JSON.stringify(settings);
  const current=settings.defaultModelSelection;
  const managed=previous?.default && current?.instanceId==='codex' && current.model===previous.model &&
    Object.keys(current).every(k=>k==='model' || k==='instanceId');
  const existing=settings.providerInstances?.codex?.config;
  if (previous?.added && previous.model!==model && existing?.customModels) {
    existing.customModels=existing.customModels.filter(m=>m!==previous.model);
  }
  if (managed && !model) delete settings.defaultModelSelection;
  let next;
  if (model) {
    settings.providerInstances ??= {};
    const instance=settings.providerInstances.codex ??= {driver:'codex'};
    instance.config ??= {};
    const list=instance.config.customModels ??= [];
    const add=!list.some(m=>m===model || m?.slug===model);
    if (add) list.push(model);
    if (!current || managed) settings.defaultModelSelection={...current,instanceId:'codex',model};
    next={model,added:add || (previous?.model===model && previous.added),default:!current || !!managed};
  }
  if (JSON.stringify(settings)!==before) {
    fs.mkdirSync(dir,{recursive:true});
    atomic(file,JSON.stringify(settings,null,2)+'\n');
    selection.restart=true;
  }
  return next;
}
