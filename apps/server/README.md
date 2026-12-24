# Rocky server

`rocky-server` serves one vault and the web app from the same process. It uses
Rocky's fallback trash (`.rocky/trash/` in the vault) and sends external file
changes to signed-in browsers over WebSocket. A browser that loses the server
connects again by itself, reads what it missed and saves the edits made
meanwhile. Sessions are kept in memory, so after a restart it asks for the
password first; the open tabs stay.

## Run

Build the web app first, then start the server:

```sh
pnpm install
pnpm build
ROCKY_VAULT=/absolute/path/to/vault \
ROCKY_PASSWORD='choose a password' \
  cargo run --package rocky-server
```

The server listens on `127.0.0.1:8080` by default. Set `ROCKY_ADDR` to change
its listen address and `ROCKY_WEB_DIR` to serve a different web build. Instead
of `ROCKY_PASSWORD`, `ROCKY_PASSWORD_HASH` accepts an Argon2 PHC string.

The session cookie is Secure by default, so sign in through the HTTPS reverse
proxy below. `ROCKY_SECURE_COOKIE=false` is only for local development over
plain HTTP; do not disable it for an Internet-facing deployment.

## HTTPS reverse proxy

Keep Rocky listening on loopback and let your proxy terminate TLS. Proxy the
whole origin, including `/api/vault/events`, and allow WebSocket upgrades.
Rocky derives its WebSocket URL from the page origin, so the same proxy serves
HTTP API calls, the web app, and vault change events.

For example, with Caddy (`rocky.example.com` in your DNS):

```caddyfile
rocky.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Caddy obtains and renews the certificate automatically and handles WebSocket
upgrades. With nginx, an equivalent HTTPS server needs these proxy settings
inside its `location /` block:

```nginx
proxy_pass http://127.0.0.1:8080;
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
```

Configure nginx's certificate with your usual certificate tooling. Leave
`ROCKY_SECURE_COOKIE` at its default `true`; the browser then sends the session
cookie only over the HTTPS connection to the proxy.
