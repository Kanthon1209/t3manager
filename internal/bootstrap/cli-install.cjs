// Keep only the command shim on PATH, never the directory containing credentials.
function installCLI() {
  const bin=path.join(root,'bin');
  fs.mkdirSync(bin,{recursive:true,mode:0o700});
  if (win) writeChanged(path.join(root,'windows-processes.ps1'),windowsProcesses);
  writeChanged(path.join(root,'windows-runner.cjs'),windowsRunner);
  writeChanged(path.join(root,'tm.cjs'),tmSource);
  const target=path.join(bin,win?'tm.cmd':'tm');
  if (win) {
    // Use a relative path for a private Node, including in non-ASCII profiles.
    const node=path.dirname(process.execPath).toLowerCase()===root.toLowerCase()
      ? '%~dp0..\\'+path.basename(process.execPath) : /^[\x20-\x7e]+$/.test(process.execPath) ? process.execPath.replaceAll('%','%%') : 'node.exe';
    writeChanged(target,'@echo off\r\nsetlocal DisableDelayedExpansion\r\n"'+node+'" "%~dp0..\\tm.cjs" "%~1"\r\n');
  } else {
    const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
    writeChanged(target,'#!/bin/sh\nexec '+quote(process.execPath)+' '+quote(path.join(root,'tm.cjs'))+' "$@"\n');
    fs.chmodSync(target,0o700);
    unixCommandPath(bin);
  }
  console.log('运行 tm 查看设备，tm pair 获取配对码，tm help 查看所有命令。');
}

function unixCommandPath(bin) {
  const shell=path.basename(process.env.SHELL||'/bin/sh');
  const fish=shell==='fish';
  const profiles=fish ? ['.config/fish/conf.d/t3-manager.fish'] :
    shell==='zsh' ? ['.zshrc'] :
    shell==='bash' ? ['.bashrc',['.bash_profile','.bash_login','.profile'].find(f=>fs.existsSync(path.join(home,f)))||'.profile'] :
    ['.profile'];
  const line=fish ? 'fish_add_path --append --path "$HOME/.t3-manager/bin"' :
    'case ":$PATH:" in *":$HOME/.t3-manager/bin:"*) ;; *) export PATH="$PATH:$HOME/.t3-manager/bin" ;; esac';
  for (const file of profiles) {
    const profile=path.join(home,file);
    fs.mkdirSync(path.dirname(profile),{recursive:true});
    const text=fs.existsSync(profile)?fs.readFileSync(profile,'utf8'):'';
    if (!text.split('\n').includes(line))
      fs.appendFileSync(profile,'\n# T3 Manager\n'+line+'\n',{mode:0o600});
  }
  if (!process.env.PATH.split(':').includes(bin))
    console.log('请在新终端使用 tm。当前终端可直接运行 ~/.t3-manager/bin/tm status。');
}
