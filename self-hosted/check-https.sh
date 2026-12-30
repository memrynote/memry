#!/bin/sh
# Run from a device that should be able to reach the server.
set -eu
if [ "$#" -ne 1 ]; then
  echo 'Usage: sh check-https.sh https://sync.example.test' >&2
  exit 2
fi
status=$(curl -q --proto '=https' --silent --output /dev/null --write-out '%{http_code}' \
  --max-time 10 --url "$1/ready") || {
  case $? in
    35|51|60|77|90|91)
      echo 'TLS failed. Check the hostname, expiry and full certificate chain. Use a CA trusted by each device. Do not bypass the warning.' >&2 ;;
    *) echo 'Cannot reach the server. Check the HTTPS address, network and reverse proxy.' >&2 ;;
  esac
  exit 1
}
if [ "$status" != 200 ]; then
  echo "Readiness returned HTTP $status. Check the proxy and docker compose logs sync." >&2
  exit 1
fi
echo 'HTTPS verified. The sync server is ready.'
