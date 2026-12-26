function workspaceOrigin(text) {
  const host = text.match(/^customDomains = \["([a-z0-9.-]+)"\]$/m)?.[1];
  if (!host || !host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw Error('无法确认工作区域名，请检查本机接入配置。');
  return 'https://' + host;
}

// Keep the pairing credential local to this interactive run. Never relay CLI
// diagnostics or the complete JSON response to the console or management API.
function showWorkspacePairing(data, device, terminal=process.stdout, execute=run,binary=tools.t3) {
  const workspace='https://'+device.host;
  if (!terminal.isTTY) throw Error('请在交互式终端中获取 T3 配对码。');
  try {
    const result = execute(binary,[
      'auth','pairing','create','--base-dir',data,'--ttl','5m','--base-url',workspace,'--json'
    ],{timeout:20000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
    const {credential,pairUrl} = JSON.parse(result);
    if (typeof credential!=='string' || !/^[a-zA-Z0-9_-]{6,128}$/.test(credential) ||
        pairUrl!==workspace+'/pair#token='+credential) throw Error();
    // Only a link minted for this registration may pass through a reused address.
    const link=device.host===device.workspace ? pairUrl :
      workspace+'/pair?device='+device.id+'#token='+credential;
    terminal.write('请在 5 分钟内打开下方链接，或在 T3 页面输入一次性配对码。请勿转发或截图。\n'+
      link+'\nT3 配对码（Token）  '+credential+'\n');
  } catch {
    throw Error('隧道已连接，但未能显示 T3 配对码。请在本机运行 tm pair 重试。');
  }
}

// Only the retired installer issued separate WSS and workspace names.
// A mismatched serverAddr alone may be a damaged current configuration.
function retiredProfile(text) {
  const gateway=text.match(/^serverAddr = "([a-z0-9.-]+)"$/m)?.[1];
  const host=text.match(/^customDomains = \["([a-z0-9.-]+)"\]$/m)?.[1];
  return !!(gateway && host && host!==gateway &&
    text.match(/^transport\.tls\.serverName = "([a-z0-9.-]+)"$/m)?.[1]===gateway &&
    /^auth\.token = "[a-f0-9]{64}"$/m.test(text) &&
    /^serverPort = 443$/m.test(text) && /^localPort = 3773$/m.test(text));
}

async function deviceInfo(text,origin,action='status',request=fetch) {
  const host=workspaceOrigin(text).slice(8);
  const gateway=text.match(/^serverAddr = "([a-z0-9.-]+)"$/m)?.[1];
  const token=text.match(/^auth\.token = "([a-f0-9]{64})"$/m)?.[1];
  if (retiredProfile(text)) return {revoked:true,retired:true};
  if (gateway!==host || !token) throw Error('隧道配置不完整或不匹配。');
  const proof=require('node:crypto').createHmac('sha256',token).update('tm/v1/'+action+'/'+host).digest('hex');
  const url=origin+'/api/enrollment/device';
  const body=JSON.stringify({host,action,proof});
  let res;
  try {
    res=await request(url,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Origin:origin,'Content-Type':'application/json'},body
    });
  } catch {
    // Retrying logout is safe. The same registration returns 410 once retired.
    res=curlDevice(url,origin,body);
  }
  if (res.status===410 || (res.status===204 && action==='logout')) return {revoked:true};
  if (res.status===403) throw Error('设备凭据无效，请核对管理台登记。');
  if (res.status!==200 || action!=='status') throw Error('未能确认设备状态，请稍后重试。');
  const data=await res.json().catch(()=>null);
  const suffix=host.slice(host.indexOf('.'));
  if (!data || ![data.host,data.workspace].every(h=>typeof h==='string' &&
      h.slice(h.indexOf('.'))===suffix && /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/.test(h.split('.')[0])) ||
      !Number.isSafeInteger(data.id) || data.id<=0 || typeof data.name!=='string' || /[\x00-\x1f\x7f]/.test(data.name) ||
      typeof data.paused!=='boolean') throw Error('管理台设备信息不完整。');
  return data;
}

function curlDevice(url,origin,body,execute=spawnSync) {
  const result=execute(process.platform==='win32'?'curl.exe':'curl',[
    '-q','-sS','--http1.1','--proto','=https','--max-time','10',
    '-H','Origin: '+origin,'-H','Content-Type: application/json',
    '--data-binary','@-','--write-out','\\n%{http_code}',url
  ],{input:body,encoding:'utf8',timeout:11000,windowsHide:true,maxBuffer:65536});
  if (result.status!==0 || !/\n\d{3}$/.test(result.stdout))
    throw Error('管理台连接失败，请检查网络。');
  return {status:Number(result.stdout.slice(-3)),json:async()=>JSON.parse(result.stdout.slice(0,-4))};
}
