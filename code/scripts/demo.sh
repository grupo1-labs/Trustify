#!/usr/bin/env bash
# The demo stack in one command, from code/: PostgreSQL and RustFS (Docker), the API (3000), the event indexer
# (3100) and the NGO dashboard (5173). Phones are not controlled here: they only need to reach the API.
#
#   pnpm demo            start everything (or restart it), check it, and stay in the foreground:
#                        Ctrl+C stops the API, the indexer, the dashboard and the containers
#   pnpm demo --detach   the same, but leave everything running and return
#   pnpm demo status     check the running stack
#   pnpm demo stop       stop the API, the indexer, the dashboard and the containers
#
# The containers stop with `docker compose stop`: their volumes (database, evidence, photos) stay.
#   pnpm demo logs api   follow one log: api, indexer or dashboard
#
# Logs and process ids go to .scratch/demo/ (not versioned).
set -euo pipefail

CODE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE="$CODE/../.scratch/demo"
HOTSPOT_API="http://192.168.77.1:3000"
SERVICES=(api indexer dashboard)
mkdir -p "$STATE"

bold=$'\e[1m'; green=$'\e[32m'; yellow=$'\e[33m'; red=$'\e[31m'; reset=$'\e[0m'
ok() { printf '%s✓%s %s\n' "$green" "$reset" "$*"; }
warn() { printf '%s!%s %s\n' "$yellow" "$reset" "$*"; }
fail() { printf '%s✗ %s%s\n' "$red" "$*" "$reset"; exit 1; }
step() { printf '\n%s==> %s%s\n' "$bold" "$*" "$reset"; }

port_of() { case "$1" in api) echo 3000 ;; indexer) echo 3100 ;; dashboard) echo 5173 ;; esac; }
dir_of() { echo "$CODE/apps/$1"; }
start_command() {
  case "$1" in
    api | indexer) echo "node --env-file-if-exists=../../.env src/main.ts" ;;
    dashboard) echo "node ../../node_modules/.bin/vite" ;;
  esac
}

# The value of a variable in code/.env, without quotes.
env_value() { grep -E "^$1=" "$CODE/.env" | tail -1 | cut -d= -f2- | tr -d '"' || true; }
lower() { tr '[:upper:]' '[:lower:]'; }

# Node processes of this repository that listen on the port of a service.
pids_on() {
  local port pid
  port="$(port_of "$1")"
  for pid in $(ss -ltnpH "sport = :$port" 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u); do
    [[ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" == "$CODE"/* ]] && echo "$pid"
  done
  return 0
}

stop_service() {
  local pids
  pids="$(pids_on "$1")"
  [[ -z "$pids" ]] && return 0
  kill $pids 2>/dev/null || true
  for _ in $(seq 1 20); do [[ -z "$(pids_on "$1")" ]] && break; sleep 0.5; done
  [[ -n "$(pids_on "$1")" ]] && kill -9 $(pids_on "$1") 2>/dev/null || true
  rm -f "$STATE/$1.pid"
  ok "stopped $1"
}

start_service() {
  local log="$STATE/$1.log"
  # exec: no shell stays around the service. setsid: its own session, so --detach survives the terminal.
  (cd "$(dir_of "$1")" && exec setsid $(start_command "$1") >"$log" 2>&1 </dev/null) &
  echo $! >"$STATE/$1.pid"
}

stop_services() { for service in "${SERVICES[@]}"; do stop_service "$service"; done; }

# Never `down -v`: the volumes hold the database, the evidence and the photos.
stop_docker() {
  (cd "$CODE" && docker compose stop >/dev/null 2>&1) && ok "stopped PostgreSQL and RustFS (their data stays in the volumes)" || warn "docker compose stop failed: run it in code/"
}

stop_all() {
  stop_services
  stop_docker
}

# Foreground: report a service that stops by itself; Ctrl+C, a closed terminal or kill stops them all.
watch_services() {
  trap 'trap "" INT TERM HUP; printf "\n"; step "Stopping"; stop_all; exit 0' INT TERM HUP
  printf '%sCtrl+C%s stops the API, the indexer, the dashboard and the containers.\n' "$bold" "$reset"
  local reported=""
  while true; do
    for service in "${SERVICES[@]}"; do
      if [[ -z "$(pids_on "$service")" && " $reported " != *" $service "* ]]; then
        warn "$service stopped by itself. Last lines of .scratch/demo/$service.log:"
        tail -5 "$STATE/$service.log" | cut -c1-200
        reported="$reported $service"
      fi
    done
    sleep 5 &
    wait $! || true
  done
}

# Waits until a URL answers with a body that matches a pattern.
wait_for() {
  local url="$1" pattern="$2" seconds="$3"
  for _ in $(seq 1 "$seconds"); do
    curl -s -m 3 "$url" 2>/dev/null | grep -qE "$pattern" && return 0
    sleep 1
  done
  return 1
}

check_config() {
  step "Configuration"
  [[ -f "$CODE/.env" ]] || fail "code/.env is missing: copy code/.env.example and fill it (docs/RUNBOOK.md)."
  local deployed env_contract app_contract rpc
  deployed="$(node -p "require('$CODE/contracts/deployments/11155111.json').proofOfAid" | lower)"
  env_contract="$(env_value PROOF_OF_AID_ADDRESS | lower)"
  app_contract="$(env_value EXPO_PUBLIC_PROOF_OF_AID_ADDRESS | lower)"
  [[ "$env_contract" == "$deployed" ]] || fail "PROOF_OF_AID_ADDRESS ($env_contract) is not the deployed contract ($deployed)."
  [[ "$app_contract" == "$deployed" ]] || warn "EXPO_PUBLIC_PROOF_OF_AID_ADDRESS ($app_contract) differs: the dashboard and new APKs would use another contract."
  ok "contract $deployed"
  rpc="$(env_value RPC_URL)"
  local answer=""
  for _ in 1 2 3; do
    answer="$(curl -s -m 8 -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$rpc" || true)"
    grep -q '"result"' <<<"$answer" && break
    sleep 3
  done
  if grep -q '"result":"0xaa36a7"' <<<"$answer"; then ok "RPC answers (Sepolia)"; else warn "RPC did not answer eth_chainId: ${answer:0:80}"; fi
}

start_docker() {
  step "PostgreSQL and RustFS"
  (cd "$CODE" && docker compose up -d --wait >/dev/null 2>&1) || fail "docker compose up failed: run it in code/ to see why."
  ok "containers healthy"
}

check_stack() {
  local contract status overview
  contract="$(node -p "require('$CODE/contracts/deployments/11155111.json').proofOfAid.toLowerCase()")"
  wait_for "http://localhost:3000/health" "\"contract\":\"$contract\"" 40 && ok "API on the deployed contract · http://localhost:3000" || fail "the API did not answer on the deployed contract: pnpm demo logs api"
  if wait_for "$HOTSPOT_API/health" '"ok":true' 3; then ok "API on the hotspot address · $HOTSPOT_API"; else warn "the hotspot address $HOTSPOT_API does not answer: run 'phones on', or the phones cannot reach the API"; fi
  wait_for "http://localhost:3100/status" '"syncedBlock":[0-9]' 90 && ok "indexer synced" || fail "the indexer did not sync: pnpm demo logs indexer"
  wait_for "http://localhost:5173/" '<html|<!doctype' 40 && ok "dashboard · http://localhost:5173" || fail "the dashboard did not start: pnpm demo logs dashboard"
  status="$(curl -s -m 5 localhost:3100/status)"
  overview="$(curl -s -m 5 localhost:3100/overview)"
  node -e '
    const [status, overview] = [JSON.parse(process.argv[1]), JSON.parse(process.argv[2])]
    const t = overview.totals, eth = (wei) => `${Number(BigInt(wei)) / 1e18} ETH`
    console.log(`  block ${status.syncedBlock}, ${status.events} events`)
    console.log(`  ${t.packages} packages: ${t.delivered} delivered, ${t.inTransit} in transit, ${t.atOrigin} at origin`)
    console.log(`  paid ${eth(t.paidWei)}, frozen ${eth(t.frozenWei)}, in escrow ${eth(t.budgetWei)}`)
    for (const a of overview.attention) console.log(`  attention: ${a.kind} ${a.packageId.slice(0, 10)}…`)
  ' "$status" "$overview"
}

up() {
  local detach="${1:-}"
  check_config
  start_docker
  step "API, indexer and dashboard"
  stop_services
  for service in "${SERVICES[@]}"; do start_service "$service"; done
  ok "started; logs in .scratch/demo/"
  step "Checks"
  check_stack
  printf '\n%sReady.%s Dashboard: http://localhost:5173 · phones: %s\n' "$bold" "$reset" "$HOTSPOT_API"
  if [[ "$detach" == "--detach" ]]; then
    printf 'Everything keeps running. Stop it with: pnpm demo stop\n'
  else
    watch_services
  fi
}

case "${1:-up}" in
  up | start) up "${2:-}" ;;
  --detach) up --detach ;;
  stop) stop_all ;;
  status) step "Checks" && check_stack ;;
  logs) tail -f "$STATE/${2:?pnpm demo logs api|indexer|dashboard}.log" ;;
  *) fail "unknown command '$1': use up, status, stop or logs <service>" ;;
esac
