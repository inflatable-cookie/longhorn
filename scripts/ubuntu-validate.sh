#!/usr/bin/env bash
# The Linux tier's validation route: Ubuntu 24.04 x86_64, named crates only.
# See the platform-support statement in docs/knowledge/contracts/contract-index.md.
#
#   bash scripts/ubuntu-validate.sh
#
# Checks the host, records an environment receipt in a scratch directory, then
# runs `effigy check:ubuntu`. The ci.yml `ubuntu` job runs this same script, so a
# local host and the hosted runner share selectors, prerequisites and receipt.
#
# Scratch: each run gets a fresh directory under TMPDIR, or the directory named
# by UBUNTU_VALIDATE_SCRATCH (which must not already hold a receipt). TMPDIR, TMP
# and TEMP point there for the whole run, so tests that create temporary files
# keep them inside it. The script never removes scratch: the receipt and the log
# are the evidence.
#
# The route runs plain cargo, as the hosted runner does, by setting
# EFFIGY_OXIDE_ESCAPE=cargo. Oxide is not required on this host.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

fail() {
  printf 'ubuntu-validate: %s\n' "$*" >&2
  exit 1
}

[[ "$(uname -s)" == "Linux" ]] || fail "this route is the Ubuntu 24.04 x86_64 tier; host is $(uname -s)"
[[ "$(uname -m)" == "x86_64" ]] || fail "host architecture is $(uname -m); the tier is x86_64"
[[ -r /etc/os-release ]] || fail "/etc/os-release is missing; cannot identify the distribution"
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "ubuntu" && "${VERSION_ID:-}" == "24.04" ]] \
  || fail "the tier is Ubuntu 24.04; host is ${PRETTY_NAME:-unknown}"

for tool in cargo rustc git pkg-config effigy; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not on PATH"
done

# The pinned stable channel from rust-toolchain.toml, the same value ci.yml installs.
channel="$(bash scripts/rust-toolchain-channel.sh)"
[[ "$(rustc --version)" == "rustc ${channel} "* ]] \
  || fail "rustc is $(rustc --version); the pinned channel is ${channel}"

# Host prerequisites: the packages in scripts/ubuntu-packages.txt and the
# pkg-config modules they provide.
missing=()
while IFS= read -r package; do
  [[ -z "$package" || "$package" == \#* ]] && continue
  if ! dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'install ok installed'; then
    missing+=("$package")
  fi
done < scripts/ubuntu-packages.txt

modules=(glib-2.0 gtk+-3.0 webkit2gtk-4.1 javascriptcoregtk-4.1 libsoup-3.0)
unmet=()
for module in "${modules[@]}"; do
  pkg-config --exists "$module" || unmet+=("$module")
done

if ((${#missing[@]} > 0 || ${#unmet[@]} > 0)); then
  printf 'ubuntu-validate: host prerequisites are missing.\n' >&2
  ((${#missing[@]} > 0)) && printf '  packages: %s\n' "${missing[*]}" >&2
  ((${#unmet[@]} > 0)) && printf '  pkg-config modules: %s\n' "${unmet[*]}" >&2
  if ((${#missing[@]} > 0)); then
    printf '  install: sudo apt-get install -y --no-install-recommends %s\n' "${missing[*]}" >&2
  fi
  exit 1
fi

scratch="${UBUNTU_VALIDATE_SCRATCH:-}"
if [[ -z "$scratch" ]]; then
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/longhorn-ubuntu-validate.XXXXXX")"
else
  [[ ! -e "$scratch/receipt.txt" ]] || fail "$scratch already holds a receipt; choose a fresh directory"
  mkdir -p "$scratch"
fi
export TMPDIR="$scratch" TMP="$scratch" TEMP="$scratch"
export EFFIGY_OXIDE_ESCAPE=cargo

receipt="$scratch/receipt.txt"
{
  printf 'longhorn ubuntu tier receipt\n'
  printf 'time_utc: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'os: %s\n' "$PRETTY_NAME"
  printf 'kernel: %s\n' "$(uname -r)"
  printf 'arch: %s\n' "$(uname -m)"
  printf 'commit: %s\n' "$(git rev-parse HEAD)"
  printf 'worktree_dirty_entries: %s\n' "$(git status --porcelain | wc -l | tr -d ' ')"
  printf 'toolchain_channel: %s\n' "$channel"
  printf 'rustc: %s\n' "$(rustc --version)"
  printf 'cargo: %s\n' "$(cargo --version)"
  printf 'effigy: %s\n' "$(effigy --version 2>/dev/null | sed -n 1p)"
  printf 'git: %s\n' "$(git --version)"
  for module in "${modules[@]}"; do
    printf 'pkg-config %s: %s\n' "$module" "$(pkg-config --modversion "$module")"
  done
  printf 'scratch: %s\n' "$scratch"
} > "$receipt"
cat "$receipt"

status=0
effigy check:ubuntu 2>&1 | tee "$scratch/check-ubuntu.log" || status=$?
printf 'check_ubuntu_exit: %s\n' "$status" | tee -a "$receipt"
printf 'log: %s\n' "$scratch/check-ubuntu.log"

if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    printf '```text\n'
    cat "$receipt"
    printf '```\n'
  } >> "$GITHUB_STEP_SUMMARY"
fi

exit "$status"
