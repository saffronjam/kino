#!/usr/bin/env bash
# Run with env -i PATH="$PATH" bash scripts/bao-test.sh
set -euo pipefail
umask 077
work=$(mktemp -d)
pids=()
cleanup(){
 local result=$?
 for pid in "${pids[@]}";do kill "$pid" 2>/dev/null || true;done
 wait || true
 if ((result));then tail -n 8 "$work"/{server,worker}.log 2>/dev/null || true;fi
 rm -rf "$work"
}
trap cleanup EXIT
export HOME=$work BAO_ADDR=https://127.0.0.1:18443 BAO_CACERT="$work/vault-ca.pem"
export BAO_DEV_ROOT_TOKEN_ID="$(openssl rand -hex 32)"
bao server -dev -dev-tls -dev-no-store-token -dev-listen-address=127.0.0.1:18443 -dev-tls-cert-dir="$work" > "$work/bao.log" 2>&1 & pids+=("$!")
export BAO_TOKEN=$BAO_DEV_ROOT_TOKEN_ID
for _ in {1..100};do
 kill -0 "${pids[0]}"
 if [[ -f "$BAO_CACERT" ]] && bao status >/dev/null 2>&1;then break;fi
 sleep 0.1
done
[[ -s $BAO_CACERT ]] && kill -0 "${pids[0]}" || { echo "Temporary TLS instance unavailable";exit 1; }
openssl genrsa -out "$work/signer.key" 2048 2>/dev/null
openssl rsa -in "$work/signer.key" -pubout -out "$work/pub.pem" 2>/dev/null
bao auth enable -path=k3s jwt >/dev/null
bao write auth/k3s/config jwt_validation_pubkeys=@"$work/pub.pem" bound_issuer=kino-test >/dev/null
bao secrets enable -path=kino-pki pki >/dev/null
bao secrets tune -max-lease-ttl=87600h kino-pki >/dev/null
bao write -field=certificate kino-pki/root/generate/internal common_name="Test Workers" ttl=8760h > "$work/clients.pem"
bao write kino-pki/roles/kino-worker allowed_domains=worker.kino allow_subdomains=true allow_localhost=false allow_ip_sans=false allow_wildcard_certificates=false client_flag=true server_flag=false use_csr_sans=false use_csr_common_name=false max_ttl=168h >/dev/null
echo 'path "kino-pki/sign/kino-worker" { capabilities = ["update"] }' | bao policy write kino-server - >/dev/null
bao write auth/k3s/role/kino-server role_type=jwt user_claim=sub bound_subject=system:serviceaccount:kino:kino-server bound_audiences=openbao token_policies=kino-server token_ttl=60s >/dev/null
unset BAO_TOKEN BAO_DEV_ROOT_TOKEN_ID
export KINO_WORKER_PKI_PROVIDER=vault KINO_VAULT_ADDR=$BAO_ADDR KINO_VAULT_CACERT=$BAO_CACERT KINO_WORKER_CA_FILE="$work/clients.pem" KINO_VAULT_JWT_FILE="$work/jwt"
export KINO_DATA="$work/data" KINO_MEDIA="$work/media" KINO_BIND=127.0.0.1:3089 KINO_WORKER_BIND=127.0.0.1:7449 KINO_WORKER_URL=https://localhost:7449
mkdir "$KINO_MEDIA"
b64url(){ openssl base64 -A | tr '+/' '-_' | tr -d '='; }
jwt(){
 local header body unsigned sig
 header=$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | b64url)
 body=$(printf '{"iss":"kino-test","aud":["%s"],"sub":"system:serviceaccount:kino:kino-server","nbf":%d,"iat":%d,"exp":%d}' "$1" "$(date +%s)" "$(date +%s)" "$(( $(date +%s) + 600 ))" | b64url)
 unsigned="$header.$body"
 sig=$(printf %s "$unsigned"|openssl dgst -sha256 -sign "$work/signer.key"|b64url)
 printf '%s.%s' "$unsigned" "$sig" > "$KINO_VAULT_JWT_FILE"
}
jwt wrong-audience
target/debug/kino-server > "$work/server.log" 2>&1 & pids+=("$!")
for _ in {1..100};do
 kill -0 "${pids[1]}"
 if [[ $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3089/api/library) == 401 ]];then break;fi
 sleep .1
done
worker=(target/debug/kino-worker --server http://localhost:3089 --data "$work/node" --join-file "$work/join")
target/debug/kino-server join-token > "$work/join"
if timeout 10 "${worker[@]}" > "$work/worker.log" 2>&1;then exit 1;fi
[[ ! -f "$work/node/identity.json" && ! -f "$KINO_DATA/worker-ca.pem" ]]
jwt openbao
target/debug/kino-server join-token > "$work/join"
"${worker[@]}" > "$work/worker.log" 2>&1 & pids+=("$!")
for _ in {1..200};do
 kill -0 "${pids[2]}"
 if grep -q 'Connected to Kino' "$work/worker.log";then break;fi
 sleep .1
done
grep -q 'Connected to Kino' "$work/worker.log"
echo "Local OpenBao rejected a wrong audience, accepted the rotated JWT and issued the mTLS worker certificate."
