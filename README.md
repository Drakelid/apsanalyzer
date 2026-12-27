# APS Analyzer

A read-only web app that analyses glucose, insulin, carb and loop data from AndroidAPS (AAPS), and explains repeating patterns in plain language. It runs in the phone's browser and can be added to the home screen, with no APK or app store.

**Status:** version 0.1, not yet tried on a real phone or with real data. Tests use synthetic data and a mock Nightscout server. Compare its figures with AAPS Statistics before you trust them.

## What it does

- Lets you connect your own data sources in the app: one or more Nightscout sites, and CSV or JSON files.
- Analyses the data in the browser. Nothing is sent to a server run by this project. T1Pal sites are read through the server you host the app on, which stores nothing.
- Shows standard reports: time in range, ambulatory glucose profile (AGP), daily profiles, trends, lows and highs, insulin and meals.
- Points out patterns, with the days and events behind each one.
- Compares two periods, such as before and after a profile change.
- Takes slow food absorption, illness and single slow meals into account.
- Makes a report for a clinic visit with the browser's print function.
- Has a demo with made-up data, so you can try it without connecting anything.

Pregnancy mode is built but turned off, because its rules and texts need a clinical review first. Tidepool, Dexcom and LibreLinkUp are not supported yet.

[SPEC.md](SPEC.md) holds the full specification, including what is left to do.

## Safety

This is not a medical device and must not be used for treatment decisions. It does not control a pump, calculate doses or recommend setting values. Discuss any change to your treatment with your care team.

## Use it

1. Put the app on a web host with HTTPS, for example with Coolify, and allow the app in Nightscout. See [docs/hosting.md](docs/hosting.md).
2. Open the address on the phone, choose **Connect Nightscout**, and enter the site address and a token with the `readable` role, or a shared link that opens without a token, such as a T1Pal guest link. Never enter your `API_SECRET`.
3. Add the app to the home screen. The browser is then less likely to delete its data.
4. Save a backup file from **Settings**. Targets, health context and tags exist only in your browser.

## Develop

Needs Node.js 22.12 or later and pnpm.

```sh
pnpm install
pnpm dev        # http://localhost:5173
```

| Command | What it does |
|---|---|
| `pnpm build` | Checks types and writes the app to `dist/` |
| `pnpm preview` | Serves `dist/` locally |
| `pnpm lint` | Checks code style and that `src/analysis` stays independent |
| `pnpm test` | Unit and integration tests |
| `pnpm coverage` | The same tests, with coverage limits |
| `pnpm e2e` | Builds the app and tests it in Chromium and WebKit. Run `pnpm exec playwright install chromium webkit` once first |
| `docker compose -f deploy/compose.yaml up -d --build` | Serves the app with HTTPS on a server. See [docs/hosting.md](docs/hosting.md) |
| `pnpm icons` | Makes the PNG icons from `public/icon.svg` |

```
src/analysis   Metrics, event detection and insight rules. Pure functions, no browser access
src/data       Connectors, file import, storage in IndexedDB, sync, backup
src/app        Screens, charts, texts and the analysis worker
e2e            Browser tests against demo data and a mock Nightscout
deploy         Web server settings for the Docker image, and a compose file for a server without a proxy
               (docker-compose.yaml in the top folder is for Coolify)
```

The thresholds for all insights are in [src/analysis/rules/config.ts](src/analysis/rules/config.ts).

To add a data source, implement the `Connector` interface in [src/data/connectors/types.ts](src/data/connectors/types.ts) and register it in `registry.ts` beside it. The interface has no way to write to a source, and that should stay so.

## Contributing data

Never commit real health data, Nightscout addresses or access tokens. Test data must be synthetic.
