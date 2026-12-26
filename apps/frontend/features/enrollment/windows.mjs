// The short command only downloads the one-line HTTPS launcher. The launcher
// handles architecture, pinned Node, integrity checks and the interactive setup.
export function shortWindowsCommand(origin, token) {
  return [
    "& {",
    token ? "$T3Invite='" + token + "';" : "",
    "$u='" + origin + "/win';",
    "$n=(gcm node.exe,$env:USERPROFILE\\.t3-manager\\node-v22.24.0-win-*.exe -ea 0|select -First 1).Source;",
    "$s=if($n){& $n -e \"fetch('$u',{redirect:'error',signal:AbortSignal.timeout(15000)}).then(r=>r.ok&&r.text()).then(s=>s&&console.log(s))\"};",
    "if(!$s){$s=irm $u -MaximumRedirection 0 -ea Stop};",
    "iex $s }"
  ].filter(Boolean).join(" ");
}
