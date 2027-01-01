# Run MemryNote Sync with Docker Compose

Kit 0.1.0 runs one private sync server for one owner on Linux amd64 or arm64.
This is an integration build. The image and compatible apps have not been released.
A maintainer can [build the image](#build-and-test-the-image) on another computer.
The server host needs Docker Engine 28 or newer, Compose 2.20.2 or newer, and
a reverse proxy with a trusted HTTPS certificate. It needs no source checkout,
Node installation, Cloud account, password, or mail provider.

## Start a private server

1. Put `compose.yaml`, `.env.example`, `nginx.conf`, `check-https.sh`, and
   the matching image archive for your CPU in a private directory. Keep its
   name and Compose project name stable. A different project gets a new volume.
2. Load the image and create the configuration in that directory.

   ```sh
   docker load -i memry-sync-0.1.0.tar
   cp .env.example .env
   ```

3. In `.env`, set `MEMRY_SYNC_ORIGIN` to the exact HTTPS origin your devices
   will use. Use a lowercase hostname, no path, no trailing slash, and no
   `:443`. Include any other HTTPS port. Do not put secrets in this file.
   The first start binds this address to the volume.
4. Run `docker compose up -d --wait`. Check `docker compose ps`. The server
   publishes HTTP only on the host's loopback interface. If port 8080 is busy,
   change `MEMRY_SYNC_PORT` and the proxy upstream together. Never expose the
   HTTP port to the network.
5. Include [nginx.conf](nginx.conf) in the host nginx `http` block. Set the
   hostname, full certificate chain, and private key paths. Keep the key
   readable only by the proxy. Test the configuration with `nginx -t` before
   reloading nginx. An equivalent proxy must pass WebSocket upgrades,
   stream requests up to 10 MiB, and preserve paths without redirects.
   The server shares a rate limit across requests from the proxy by default.
6. The example listens only on loopback. To connect a phone, bind **nginx**
   to a private or VPN address and restrict the firewall to your devices.
   Point your hostname there. A phone's localhost is the phone. Every device
   must trust the certificate, even on the LAN. Do not bypass a TLS warning.
7. Run `sh check-https.sh https://sync.example.test` with your actual origin.
   Open that address on the device. If the check fails, correct the certificate
   or proxy first. Check `docker compose logs sync` for startup errors.
   `/health` reports liveness. `/ready` also requires recovered storage.

## Connect a device

Open the link or scan the QR on the connection page. Both propose only
the server address. Check that address in the app before continuing.

Run this command in a private terminal on the host:

```sh
docker compose exec sync memry-sync login
```

Compare the instance ID with the one in the app. If it matches, enter the
five-minute, single-use code **in the app**. Never put it in a URL, chat,
or screenshot. The first login claims the only owner. Each new device needs
a fresh login. To unlock existing data it also needs approval on a trusted
device or the recovery phrase. Keep the phrase offline.

## Stop or recreate the server

The host and proxy must stay online for sync. Devices can edit offline.
A separate host keeps syncing while the desktop is off.

Run `docker compose stop` to stop the writer. Use `docker compose up -d --wait`
to resume. The named volume `data` at `/var/lib/memry-sync` holds the instance,
signing material, SQLite database, and encrypted files. Protect it like a
secret. Use local storage with SQLite locking and durable writes. Never run
two writers, copy a live database, remove the volume, or use `down -v` on
an installation. An interrupted purge needs the same or a compatible newer
build. A retired volume cannot be reused. See the [protocol](protocol.md).
Follow [Back up and restore](backup/BACKUP.md) before an upgrade or a host change.

## Build and test the image

Maintainers only. From the repository root, choose the target platform.
The build installs the locked server dependencies and bundles them inside Docker.

```sh
platform=linux/arm64
docker build --platform "$platform" -f self-hosted/Dockerfile -t memry-sync:0.1.0 .
docker save -o memry-sync-0.1.0.tar memry-sync:0.1.0
```

For the local integration test, install the repository dependencies, nginx
with TLS, OpenSSL, curl, `script`, and Python 3 with Pillow and zxing-cpp.
Use a local Docker engine that runs the target platform.

```sh
pnpm --filter @memry/sync-harness build:core
DOCKER_DEFAULT_PLATFORM="$platform" MEMRY_COMPOSE_IMAGE=memry-sync:0.1.0 \
  pnpm --filter @memry/sync-harness exec vitest run tests/standalone-compose.test.ts
```

The test uses a temporary certificate, loopback ports, and a new Compose
project. It removes only that project's volume when it finishes.
