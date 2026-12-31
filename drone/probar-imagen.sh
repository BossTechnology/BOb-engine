#!/usr/bin/env bash
# The image as the customer installs it: docs/drone.md §10, with the same commands,
# an authority made here and a key that is no key. For CI: it writes in
# /opt/drone and needs sudo. It asks the provider nothing that needs an account.
set -euo pipefail
cd "$(dirname "$0")"
[ ! -e /opt/drone ] || { echo "/opt/drone exists: this is not for a server in use"; exit 1; }

docker build -q -t bob-drone:prueba .
export DRONE_IMAGEN=bob-drone:prueba

echo "== without configuration it does not start"
code=0; docker run --rm --read-only bob-drone:prueba || code=$?
[ "$code" = 2 ]

tmp=$(mktemp -d); trap 'docker compose down -t 5 >/dev/null 2>&1 || true; sudo rm -rf "$tmp" /opt/drone' EXIT
sudo install -d -m 0750 -o 65534 -g 65534 /opt/drone/secrets

echo "== the customer: key and request, on the server"
sudo openssl req -newkey rsa:3072 -nodes -subj /CN=drone -keyout /opt/drone/secrets/drone.key -out /opt/drone/drone.csr 2>/dev/null
echo no-es-una-llave | sudo tee /opt/drone/secrets/claude.key >/dev/null

echo "== us: the authority and the three certificates"
openssl req -x509 -newkey rsa:3072 -nodes -days 30 -subj /CN=autoridad-prueba -keyout "$tmp/ca.key" -out "$tmp/ca.pem" 2>/dev/null
echo 'subjectAltName=DNS:localhost' > "$tmp/drone.ext"
sudo cat /opt/drone/drone.csr | openssl x509 -req -CA "$tmp/ca.pem" -CAkey "$tmp/ca.key" -CAcreateserial -days 365 -extfile "$tmp/drone.ext" -out "$tmp/drone.pem" 2>/dev/null
for q in relay nadie; do
  openssl req -newkey rsa:3072 -nodes -subj "/CN=$q" -keyout "$tmp/$q.key" 2>/dev/null |
    openssl x509 -req -CA "$tmp/ca.pem" -CAkey "$tmp/ca.key" -CAcreateserial -days 30 -out "$tmp/$q.pem" 2>/dev/null
done
sudo cp "$tmp/ca.pem" "$tmp/drone.pem" /opt/drone/secrets/
sudo chown -R 65534:65534 /opt/drone/secrets

echo "== a key others can read: it does not start"
sudo chmod 0444 /opt/drone/secrets/claude.key
code=0; docker compose run --rm --no-deps -T drone || code=$?
[ "$code" = 2 ]
sudo chmod 0400 /opt/drone/secrets/claude.key /opt/drone/secrets/drone.key

echo "== well placed, it listens"
docker compose up -d
salud() { curl -s -o "$tmp/salida" -w '%{http_code}' --cacert "$tmp/ca.pem" "$@" https://localhost:8443/salud || true; }
for _ in $(seq 30); do [ "$(salud --cert "$tmp/relay.pem" --key "$tmp/relay.key")" = 200 ] && break; sleep 1; done
cat "$tmp/salida"; echo
grep -q '"sentimiento":"claude-' "$tmp/salida"
[ "$(salud)" = 000 ]
[ "$(salud --cert "$tmp/nadie.pem" --key "$tmp/nadie.key")" = 403 ]

echo "== comprobar, with a key that is no good, says so and leaves with 1"
code=0; docker compose run --rm --no-deps -T drone comprobar > "$tmp/comprobar" || code=$?
cat "$tmp/comprobar"
[ "$code" = 1 ]
grep -q '"que":"certificado","bien":true' "$tmp/comprobar"
! grep -q no-es-una-llave "$tmp/comprobar"

echo "== it stops by itself when told"
docker compose stop -t 10
[ "$(docker compose ps -a --format '{{.ExitCode}}')" = 0 ]
echo "the image: well"
