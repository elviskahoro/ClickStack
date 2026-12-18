#!/usr/bin/env bash
# Explore the deployed ClickStack web app with Bombadil, signed in as the admin.
# Env: CLICKSTACK_ADMIN_EMAIL, CLICKSTACK_ADMIN_PASSWORD (required),
#      ORIGIN (default https://elviskahoro--clickstack-web.us-east.modal.run),
#      OUT (default $RWX_ARTIFACTS or bombadil-output), TIME_LIMIT (default 2m),
#      BOMBADIL_ARGS (default "--headless --no-sandbox").
set -uo pipefail
cd "$(dirname "$0")"
origin="${ORIGIN:-https://elviskahoro--clickstack-web.us-east.modal.run}"
out="$(mkdir -p "${OUT:-${RWX_ARTIFACTS:-bombadil-output}}" && cd "${OUT:-${RWX_ARTIFACTS:-bombadil-output}}" && pwd)"
read -r -a extra <<<"${BOMBADIL_ARGS:---headless --no-sandbox}"

[[ -d node_modules/@antithesishq/bombadil ]] ||
	npm install --no-save --no-package-lock --no-audit --no-fund \
		--prefix . @antithesishq/bombadil@0.8.0 >&2

jar="$(mktemp)"
trap 'rm -f "${jar}"' EXIT
# The first login after a deploy can 500 while the old container exits.
code=000
for _ in 1 2 3 4 5 6; do
	code=$(jq -n --arg e "${CLICKSTACK_ADMIN_EMAIL:?}" --arg p "${CLICKSTACK_ADMIN_PASSWORD:?}" \
		'{email: $e, password: $p}' |
		curl -s -c "${jar}" -o /dev/null -w '%{http_code}' -X POST \
			-H 'content-type: application/json' -d @- "${origin}/api/login/password")
	[[ ${code} == 303 ]] && break
	sleep 10
done
[[ ${code} == 303 ]] || { echo "login failed (HTTP ${code})" >&2; exit 1; }
sid="$(awk '$6=="connect.sid"{print $7}' "${jar}")"
[[ -n ${sid} ]] || { echo "no connect.sid cookie returned" >&2; exit 1; }

host="${origin#*://}"
bombadil browser test "${extra[@]}" --cookie "connect.sid=${sid}" \
	--allow-url "${origin%%://*}://${host%%/*}/*" \
	--output-path="${out}/clickstack" --output-path-overwrite \
	--time-limit="${TIME_LIMIT:-2m}" "${origin}/search" specification.ts 2>&1 |
	sed "s/${sid//\//\\/}/<session>/g"
