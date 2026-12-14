# pichat server helpers; sourced from ~/.bashrc by `just lifecycle`.
# pi-serve-start / pi-serve-stop only from a Termux shell — never from a
# hosted pi session (restarting the server severs that conversation).
PICHAT_HOME="$HOME/projects/pichat"

# Starts the server via the boot script (no-op if already running).
pi-serve-start() {
  "$HOME/.termux/boot/start-pichat"
  pi-serve-status
}

# One screen of truth: supervisor pid, server pid, health, last server lines.
pi-serve-status() {
  local daemon server
  daemon=$(pgrep -f '^bash .*tools/pi-serve-daemon' | head -1)
  server=$(bash "$PICHAT_HOME/tools/pi-serve-pid")
  echo "supervisor: ${daemon:-stopped}"
  echo "server: ${server:-stopped}"
  if curl -sf -o /dev/null --max-time 2 --cacert "$HOME/.pichat/identity/cert.pem" https://127.0.0.1:7777/; then
    echo "health: up"
  else
    echo "health: down"
  fi
  tail -n 3 "$PICHAT_HOME/build/serve.log" 2>/dev/null
}

# Supervisor events, then the server log live (Ctrl-C stops the tail).
pi-serve-log() {
  tail -n 40 "$PICHAT_HOME/build/daemon.log" 2>/dev/null
  echo '--- server output (following; Ctrl-C stops) ---'
  tail -f -n 40 "$PICHAT_HOME/build/serve.log" 2>/dev/null
}

# Stops the supervisor first so it cannot resurrect the server mid-stop.
pi-serve-stop() {
  pkill -f '^bash .*tools/pi-serve-daemon' 2>/dev/null
  local server
  server=$(bash "$PICHAT_HOME/tools/pi-serve-pid") && kill "$server" 2>/dev/null
  pkill -f '^node src/main[.]mjs' 2>/dev/null
  echo 'pi-serve stopped'
}
