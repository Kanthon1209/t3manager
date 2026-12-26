import {shortWindowsCommand} from "../features/enrollment/windows.mjs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";

const origin = "https://console.example.org";
const generic = shortWindowsCommand(origin);
const invite = shortWindowsCommand(origin,"A".repeat(26));
assert.ok(generic.length <= 70 && invite.length <= 120);
execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",`
$ErrorActionPreference = 'Stop'
$env:PATH = "$env:SystemRoot\\System32"
function Invoke-RestMethod($Uri, $MaximumRedirection) {
  if ($Uri -cne '${origin}/win' -or $MaximumRedirection -ne 0) { throw 'unexpected request' }
  '& { $global:count++; $global:value = $T3Invite }'
}
${generic}
if ($count -ne 1 -or $value) { throw 'generic command failed' }
${invite}
if ($count -ne 2 -or $value -cne ('A'*26) -or $T3Invite) { throw 'invitation failed' }
${generic}
if ($count -ne 3 -or $value) { throw 'invitation leaked' }
`],{stdio:"inherit"});
