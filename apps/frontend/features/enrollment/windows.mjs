// Keep the first request independent of Node. Invitations never enter a URL.
export function shortWindowsCommand(origin, token) {
  const command = "irm " + origin + "/win -MaximumRedirection 0 | iex";
  return token ? "& { $T3Invite='" + token + "'; " + command + " }" : command;
}
