import {shortWindowsCommand} from "../features/enrollment/windows.mjs";
import {execFileSync} from "node:child_process";
import {mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const dir = mkdtempSync(join(tmpdir(),"command test "));
const origin = "https://console.example.org";
try {
  writeFileSync(join(dir,"mock.cjs"), `globalThis.fetch = async (url,opts)=>{
    if (url !== '${origin}/win' || opts.redirect !== 'error') throw Error('unexpected URL');
    return new Response('& { $global:source = "node"; $global:value = $T3Invite }');
  };`);
  const generic = shortWindowsCommand(origin);
  const invite = shortWindowsCommand(origin,"A".repeat(26));
  writeFileSync(join(dir,"test.ps1"), `$ErrorActionPreference = 'Stop'
$env:USERPROFILE = (Get-Location).Path
$env:NODE_OPTIONS = '--require=./mock.cjs'
function Invoke-RestMethod { '& { $global:source = "powershell"; $global:value = $T3Invite }' }
$path = (Get-Command node.exe | Select-Object -First 1).Source
${generic}
if ($source -ne 'node' -or $value) { throw 'system Node failed' }
$env:PATH = "$env:SystemRoot\\System32"
${invite}
if ($source -ne 'powershell' -or $value -ne ('A'*26) -or $T3Invite) { throw 'fresh PC failed' }
# Use an isolated home for the private executable lookup.
New-Item -ItemType Directory .t3-manager | Out-Null
Copy-Item $path .t3-manager/node-v22.24.0-win-x64.exe
${generic}
if ($source -ne 'node' -or $value) { throw 'private Node failed' }
`);
  execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-File","test.ps1"],{cwd:dir,stdio:"inherit"});
} finally {
  rmSync(dir,{recursive:true,force:true});
}
