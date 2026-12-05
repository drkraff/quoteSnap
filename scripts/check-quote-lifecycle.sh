#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

mode="code"
if [[ "${1:-}" == "--spec" ]]; then
  mode="spec"
elif [[ "${1:-}" != "" ]]; then
  echo "usage: bash scripts/check-quote-lifecycle.sh [--spec]" >&2
  exit 2
fi

marker() {
  local file="$1"
  local needle="$2"
  if [[ "$mode" == "spec" ]]; then
    echo TRUE
    return
  fi
  if [[ ! -f "$file" ]]; then
    echo FALSE
    return
  fi
  if grep -q -F "$needle" "$file"; then
    echo TRUE
  else
    echo FALSE
  fi
}

reject="$(marker apps/backend/src/quotes/approval-page.ts 'seenMatchesIssuedSnapshot(row.payload, seen)')"
adopt="$(marker apps/mobile/src/sync/sync-queue.ts 'await adoptDecidedQuote(localQuote)')"
block="$(marker apps/mobile/src/quotes/send-customer-quote.ts '?? approvalConflictKeepsStoredLink')"
copy="$(marker "apps/mobile/app/(app)/quote/[id].tsx" 'shouldCopyDecidedServerStatus(remoteQuote.status)')"

src="docs/quote-lifecycle/QuoteLifecycle.cfg"
cfg="$(mktemp --suffix=.cfg)"
awk \
  -v reject="$reject" \
  -v adopt="$adopt" \
  -v block="$block" \
  -v copy="$copy" \
  '
    /^[[:space:]]*RejectUnseen = / { print "RejectUnseen = " reject; next }
    /^[[:space:]]*AdoptDecided = / { print "AdoptDecided = " adopt; next }
    /^[[:space:]]*BlockReshare = / { print "BlockReshare = " block; next }
    /^[[:space:]]*CopyDecided = / { print "CopyDecided = " copy; next }
    { print }
  ' "$src" > "$cfg"
grep -q "^RejectUnseen = ${reject}$" "$cfg"
grep -q "^AdoptDecided = ${adopt}$" "$cfg"
grep -q "^BlockReshare = ${block}$" "$cfg"
grep -q "^CopyDecided = ${copy}$" "$cfg"

echo "mode=$mode"
echo "RejectUnseen=$reject AdoptDecided=$adopt BlockReshare=$block CopyDecided=$copy"
echo "invariants: $(grep '^INVARIANT ' "$cfg" | awk '{print $2}' | paste -sd ' ' -)"

jar="${TLA2TOOLS:-/tmp/tla2tools-1.7.4.jar}"
sha="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
url="https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar"
if [[ ! -f "$jar" ]] || ! echo "$sha  $jar" | sha256sum -c - >/dev/null 2>&1; then
  curl -fsSL -o "$jar" "$url"
fi
echo "$sha  $jar" | sha256sum -c -

cd docs/quote-lifecycle
exec "${JAVA:-java}" -XX:+UseParallelGC -jar "$jar" -workers 1 -config "$cfg" QuoteLifecycle.tla
