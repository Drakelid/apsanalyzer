# Hosting APS Analyzer

The app is a folder of static files. The phone's browser talks directly to Nightscout, so the host does not receive health data. T1Pal sites are the one exception, see [below](#t1pal).

You need:

- a web host with HTTPS. Offline use and saved tokens do not work without it.
- a domain or subdomain used only for this app, for example `aps.example.com`. Everything on the same address shares browser storage, so another site there could read the app's data.
- a Nightscout site with HTTPS, version 15.0.9 or later.

## Coolify

Coolify builds the app from the GitHub repository and handles the domain name and the HTTPS certificate. It uses [docker-compose.yaml](../docker-compose.yaml). No environment variables or storage are needed.

1. Point the domain name, for example `aps.example.com`, to the Coolify server.
2. The repository is private, so Coolify needs access to it. In Coolify, open **Sources**, add a **GitHub App**, and install it for this repository only. A read-only deploy key also works, but then updates on push need a webhook.
3. In a project, choose **New** and **Private Repository (with GitHub App)**. Pick the repository and the branch to deploy.
4. Use these settings:

   | Setting | Value |
   |---|---|
   | Build pack | Docker Compose |
   | Base directory | `/` |
   | Docker Compose location | `/docker-compose.yaml` |

5. Under **Domains**, add `https://aps.example.com` for the service `app`. Start with `https://`, so that Coolify gets a certificate. No port is needed, because the app uses port 80 inside the container.
6. Choose **Deploy**. The image has its own health check, which Coolify uses. When it is done, open the address and continue with [step 3](#3-allow-the-app-in-nightscout).

With a GitHub App, Coolify deploys every push to the chosen branch. It does not wait for the GitHub checks, so deploy a branch that only receives checked changes, such as `main`.

Coolify passes environment variables to the build, so do not set `VITE_PREGNANCY_MODE` there, except as described under [Pregnancy mode](#pregnancy-mode).

If the deployment succeeds but the address does not open or shows a certificate warning, check that the domain name points to the server and that ports 80 and 443 are open.

## Docker without a proxy

On a server with Docker, where ports 80 and 443 are free and the domain name already points to the server:

```sh
git clone https://github.com/Drakelid/apsanalyzer.git
cd apsanalyzer
SITE_ADDRESS=aps.example.com docker compose -f deploy/compose.yaml up -d --build
```

This builds the app and serves it with Caddy, which gets and renews the HTTPS certificate and sets all the headers in step 2. Continue with step 3. To update, run `git pull` and the last command again.

If another web server already uses those ports, let it pass requests on to the image, which answers over plain HTTP on port 80 unless `SITE_ADDRESS` is set. Or build the app as in step 1 and let that server deliver the files.

## 1. Build the app

```sh
pnpm install
pnpm build
```

Upload the contents of `dist/`. The app also works in a subfolder. Do not put a Nightscout address or token in the build: users enter them in the app.

## 2. Set headers on the host

The build already contains a Content Security Policy. Some protections can only be set by the host:

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy` | `frame-ancestors 'none'` | Stops other sites from showing the app inside theirs. This part has no effect when set in the page itself |
| `X-Content-Type-Options` | `nosniff` | Files are only used as the type they are sent as |
| `Referrer-Policy` | `no-referrer` | Other sites are not told where a request came from |
| `Strict-Transport-Security` | `max-age=31536000` | The browser always uses HTTPS |
| `Cache-Control` for `index.html` and `sw.js` | `no-cache` | Updates are found. Files in `assets/` have a new name for each version and can be cached for a year |

[deploy/Caddyfile](../deploy/Caddyfile) does all of this for Caddy. Example for nginx:

```nginx
server {
    listen 443 ssl;
    server_name aps.example.com;
    # ssl_certificate and ssl_certificate_key go here
    root /var/www/aps-analyzer;

    add_header Content-Security-Policy "frame-ancestors 'none'" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header Cache-Control "no-cache" always;
}
```

This example uses `no-cache` for every file, which is simple and safe: the browser asks each time whether a file has changed.

## T1Pal

A guest link from T1Pal, such as `https://name-guest.t1pal.com`, opens without a token. Enter it as the address in the app, leave the token empty, and skip steps 3 and 4. For a T1Pal site that needs a token, skip step 3 only.

If you already saved a token for such a link, open the connection, tick **Remove the saved token**, and test it again.

T1Pal does not allow browsers to read its sites from another address. The Docker image therefore passes these requests on, under `/relay/`. The health data goes through your server, and so does the access token if there is one, but neither is stored or logged there. The relay only reads, only contacts `t1pal.com`, removes API secrets, and refuses pages of other sites. It has no sign-in and no limit on the number of requests, so someone who already has access to a T1Pal site could also read it through your server. It holds no addresses: the link is stored in the browser of the person who entered it.

Anyone who has a guest link can see the data behind it. Do not publish it, and do not put it in the repository or in Coolify. If it gets out, ask its owner to replace it.

With another web server than the image, copy the `/relay/` part of [deploy/Caddyfile](../deploy/Caddyfile), or T1Pal sites will not work. A proxy in front, such as Coolify's, may log addresses. Keep its access log off, which is the default in Coolify. A service that handles HTTPS for you, such as Cloudflare's proxy, can also read the data that passes through.

## 3. Allow the app in Nightscout

Browsers block requests from one address to another unless the receiving site allows them. Change these settings where Nightscout is hosted:

| Setting | Value |
|---|---|
| `ENABLE` | Add the word `cors` to the list that is already there |
| `CORS_ALLOW_ORIGIN` | The address of the app, for example `https://aps.example.com`, with no slash at the end |

Restart Nightscout afterwards. Avoid `*` as the value, because it allows every website.

## 4. Make a token

1. In Nightscout, open **Admin Tools**.
2. Under **Subjects**, add a subject with the role `readable`.
3. Copy its access token and enter it in the app under **Connections**.

Never use `API_SECRET`. It gives full control of the site, and the app does not need it. If a phone is lost, delete the subject in Nightscout and the token stops working.

## If the connection test fails

A browser does not say why a request was blocked, so "cannot be reached" can mean any of these:

- The address is wrong, or Nightscout is asleep or stopped. Open the address in the browser to check.
- `cors` is missing in `ENABLE`, or `CORS_ALLOW_ORIGIN` does not match the app's address exactly.
- Nightscout was not restarted after the change.
- A login page or firewall in front of Nightscout stops the request.

If you cannot change these settings, serve the app from the same address as Nightscout through a reverse proxy, for example under `/analyzer/`. The browser then allows the requests. The drawback is that Nightscout and the app share browser storage.

## Who can open the app

Anyone who knows the address can open the app, but they see an empty app and not your data. Offering it openly may count as distributing it, with regulatory consequences described in section 9 of [SPEC.md](../SPEC.md). Restrict access while the project is private. If you put a login in front of the app, check that adding it to the home screen and offline use still work, because this has not been tested.

## Pregnancy mode

Pregnancy mode is left out unless the app is built with `VITE_PREGNANCY_MODE=on`. Turn it on only for clinical review and testing. Section 9 of the specification requires review by a clinician with experience of diabetes in pregnancy before anyone relies on it.

## Updates

Coolify builds again when the branch changes. Otherwise, build again and replace the files. The app asks the user before it switches to the new version. Data in the browser is kept.
