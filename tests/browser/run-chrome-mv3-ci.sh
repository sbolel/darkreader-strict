#!/usr/bin/env bash
set -euo pipefail

case "${CHROME_CHANNEL:?Chrome channel is required}" in
    stable|beta) ;;
    *) echo "Unexpected Chrome channel: $CHROME_CHANNEL" >&2; exit 1 ;;
esac

chrome=$(realpath -- "${CHROME_BIN:?Chrome executable is required}")
tool_cache=$(realpath -- "${RUNNER_TOOL_CACHE:?Runner tool cache is required}")
expected_chrome="$tool_cache/setup-chrome/chrome/$CHROME_CHANNEL/x64/chrome"
# The path is also embedded in an AppArmor profile, so reject pattern characters.
if [[ "$chrome" != "$expected_chrome" || ! "$chrome" =~ ^/[a-zA-Z0-9_./-]+$ || ! -x "$chrome" ]]; then
    echo "Unexpected Chrome executable: $chrome" >&2
    exit 1
fi
export CHROME_BIN="$chrome"

{
    printf 'Chrome executable: %s\n' "$chrome"
    "$chrome" --version
} | tee test-results-chrome-mv3-environment.log

probe_dir=$(mktemp -d)
profile="$probe_dir/chrome.apparmor"
profile_loaded=false

cleanup() {
    local status=$?
    if [[ "$profile_loaded" == true ]] && ! sudo -n apparmor_parser --remove "$profile"; then
        echo 'Could not remove the Chrome test AppArmor profile' >&2
        status=1
    fi
    rm -rf -- "$probe_dir"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

probe_chrome() {
    local attempt=$1
    local status=0
    LC_ALL=C timeout --kill-after=5s 15s "$chrome" --headless --no-first-run \
        --disable-background-networking --disable-sync --no-proxy-server \
        "--user-data-dir=$probe_dir/$attempt" --dump-dom about:blank \
        >"$probe_dir/$attempt.html" 2>"test-results-chrome-mv3-$attempt.stderr.log" || status=$?
    printf 'Chrome %s probe exit code: %s\n' "$attempt" "$status" | tee -a test-results-chrome-mv3-environment.log
    cat "test-results-chrome-mv3-$attempt.stderr.log" >&2
    return "$status"
}

if ! probe_chrome initial; then
    restriction=$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || true)
    printf 'AppArmor user-namespace restriction: %s\n' "${restriction:-unavailable}" | tee -a test-results-chrome-mv3-environment.log
    if ! grep -Fq 'No usable sandbox!' test-results-chrome-mv3-initial.stderr.log || [[ "$restriction" != 1 ]]; then
        echo 'Chrome startup failed without evidence of the AppArmor user-namespace restriction' >&2
        exit 1
    fi

    # Allow the downloaded Chrome binary to create the namespaces its sandbox needs.
    cat > "$profile" <<EOF
abi <abi/4.0>,
include <tunables/global>
profile darkreader-ci-chrome "$chrome" flags=(unconfined) {
    userns,
}
EOF
    sudo -n apparmor_parser --add "$profile"
    profile_loaded=true
    probe_chrome with-profile
fi

npm run test:chrome-mv3 -- --json --outputFile=test-results-chrome-mv3.json 2>&1 | tee test-results-chrome-mv3.log
