# Install a pinned MemryNote sync server

Use this kit only after verifying both signatures and comparing the digests with
the release owner's recommendation. The kit needs Linux amd64 or arm64,
Docker Engine 28 or newer, Compose 2.20.2 or newer, jq and a trusted HTTPS proxy.

1. Keep the kit in its own private directory. Keep that directory and the Compose
   project name stable. A new project creates a different volume.
2. Run `cp .env.example .env`. Set `MEMRY_SYNC_ORIGIN` to the exact lowercase
   HTTPS origin your devices use. Omit the trailing slash, any path and port 443. The first start binds this address to the volume. Do not add secrets.
3. Run these commands from the kit directory:

   ```sh
   docker pull "$(jq -er .image release.json)"
   docker compose up -d --wait
   docker compose ps
   ```

4. Set the hostname and certificate paths in `nginx.conf`. Keep the upstream
   port in sync with `.env`. Include the file in nginx's `http` block.
   Test with `nginx -t` before reloading. Keep HTTP on loopback.
   For phones, expose only HTTPS on a private network or VPN.
   Every device must trust the certificate.
5. Check the actual origin from a device on that network. Do not bypass TLS
   warnings. Expect `true`. A proxy returning HTML is not a healthy server.

   ```sh
   curl -qfsS https://sync.example.test/ready | jq -e '.status == "ready"'
   ```

6. Open your origin and confirm the address in the app. Run
   `docker compose exec sync memry-sync login` in a private terminal.
   Compare instance IDs. Enter the single-use code only in the app.

Keep the host and proxy online for sync. Use `docker compose stop` to stop.
Protect the data volume. Never delete it or run a second writer.
Changing a recommendation does not upgrade this installation. Back up before
changing versions. Follow `BACKUP.md` for cold backup, verification, and restore.
Never run an incompatible binary on migrated storage.
See `protocol.md` for compatibility and recovery rules.

The server is AGPL-3.0-only. See `LICENSE` and the exact corresponding source
link in `release.json`. If you modify the server, prominently offer network
users the corresponding source of your version under the AGPL.
