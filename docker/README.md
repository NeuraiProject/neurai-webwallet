# Neurai WebWallet with Docker Compose

Nginx serves the static wallet. For each unlocked tab the browser opens one socket to the website at `/ws/mainnet` or `/ws/testnet`. A private Node.js gateway connects to the selected Wallet Service over WSS and adds its access token. Key derivation and signing stay in the browser. The gateway can see wallet queries, subscribed addresses and signed transactions. Treat its operator and the upstream service as trusted for that data.

The **Use custom RPC server** option in Settings connects directly from the browser to the chosen node. The gateway never receives the custom RPC credentials. Ordinary static builds outside Docker keep their original direct WSS configuration.

## Local setup

Use Docker with Compose v2 and BuildKit. From the repository root, prepare the configuration once.

```sh
cd docker
cp .env.example .env
install -d -m 700 secrets
install -m 400 /secure/path/mainnet_token secrets/mainnet_token
install -m 400 /secure/path/testnet_token secrets/testnet_token
```

Replace the example paths with files containing **only the service token** for that network, without an `auth.` prefix. Use separate credentials issued for this deployment. Never supply wallet keys, recovery words or a PIN. The two files are required at startup. Alternatively set `MAINNET_TOKEN_FILE` and `TESTNET_TOKEN_FILE` in `.env` to existing private files outside the repository.

Compose mounts file secrets read-only. Protect the original files on the host. On Linux set `SERVICE_UID` and `SERVICE_GID` in `.env` to the non-root owner of the files (default 1000 and 1000). For files you installed as your user, check `id -u` and `id -g`. Only the gateway receives the two service tokens. Keep token values out of `.env`, build arguments and the wallet's public Parcel variables.

```sh
docker compose up -d --build --wait
docker compose ps
```

Open [http://localhost:8080](http://localhost:8080) and check **Settings → Wallet connection → Wallet gateway**. Use the exact host and port in `PUBLIC_ORIGIN`. For a different local port change both `HTTP_PORT` and `PUBLIC_ORIGIN`. The base file binds HTTP to IPv4 loopback only. Plain HTTP is supported only on localhost and 127.0.0.1.

## Public HTTPS

Set `PUBLIC_ORIGIN` to the exact public origin, for example `https://wallet.example.org`, without a path or trailing slash. Include the port for nonstandard HTTPS ports. Choose one TLS configuration.

### Terminate TLS in this stack

Point DNS at the server. Provide a trusted certificate chain and its private key as `certs/fullchain.pem` and `certs/privkey.pem`, or set `TLS_CERT_FILE` and `TLS_KEY_FILE`. The web process must be able to read them as `SERVICE_UID:SERVICE_GID`. Restrict access to the private key. The override adds an HTTPS listener on `HTTPS_BIND:HTTPS_PORT` (defaults to all IPv4 interfaces on 443). HTTP stays on loopback.

```sh
docker compose -f compose.yaml -f compose.tls.yaml up -d --build --wait
```

Use the same two `-f` arguments for subsequent Compose commands in this mode. Arrange certificate issuance and renewal separately. After replacing the certificate files, recreate the web container with `up -d --force-recreate --no-deps --wait web`.

### Use an existing HTTPS reverse proxy

Use the base file with the public HTTPS origin. Forward all routes to `http://127.0.0.1:8080` from the host. Preserve the public Host (including any nonstandard port), Origin and WebSocket subprotocol. Enable HTTP/1.1 WebSocket upgrades for both socket paths and allow at least 90 seconds of idle time. Exclude these paths from caching and request logging.

By default Nginx counts connections by the immediate peer IP. If the edge hides client addresses, all clients may share one quota. Configure the edge to **overwrite** X-Real-IP. Mount a file as `/etc/nginx/realip/edge.conf:ro` on the web service with `real_ip_header X-Real-IP;` and `set_real_ip_from` for the exact trusted peer address as seen by the container. Restrict access to this listener to that proxy. Never trust arbitrary forwarded addresses.

## Operations

- Change `MAINNET_WSS` and `TESTNET_WSS` in `.env` to switch upstream servers. Use full `wss://` URLs without credentials, query strings or fragments. Verify the DePIN pool identity if the service changes behind a stable gateway URL.
- Replace the token files and run `docker compose up -d --force-recreate --wait gateway` to rotate credentials. This also applies upstream or origin changes without rebuilding the web image. Existing sockets disconnect and unlocked tabs reconnect. Verify both networks with temporary wallets before revoking the old credentials.
- Health checks confirm local process readiness. To check upstream authentication, unlock a temporary wallet on each network and verify the chain and block height in Settings. No funds are required.
- The gateway accepts only the configured origin, two fixed routes, the wallet handshake and supported wallet methods. Limits include 8 sockets per IP, 500 total, 2 upgrades per second per IP with a burst of 10, and 30 small messages per second per socket with a burst of 100. Client messages are capped at 512 KiB and upstream messages at 16 MiB. Check upstream quotas for shared outbound IPs before launch. Browser origin checks do not authenticate users. A public gateway can be used by other clients within its limits.
- Nginx access logs are off. For aggregate counters available only inside the gateway container, run the following command.

```sh
docker compose exec -T gateway node -e "fetch('http://127.0.0.1:9000/healthz').then(r=>r.json()).then(console.log)"
```

Run `docker build --target test ./proxy` for isolated gateway tests with simulated services. Stop the local stack with `docker compose down`.

## Optional C7 proving files

The image excludes proving parameters. Follow the [Privacy Pool instructions](../README.md#privacy-pool) to verify and install them in `public/privacy-c7`. Add the following mount to the web service in a Compose override and include that file when starting the stack.

```yaml
services:
  web:
    volumes:
      - ../public/privacy-c7:/srv/wallet/privacy-c7:ro
```
