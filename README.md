# Sotto

Production-style end-to-end encrypted messenger for Android: text, voice notes, and 1:1 audio/video calls.
React + Vite + TypeScript + Tailwind, wrapped as an APK with Capacitor and built by GitHub Actions.

**Hybrid architecture**

| Plane | Tech | Does |
| --- | --- | --- |
| Control | Supabase (Auth, Postgres + RLS, Edge Function) | Sign-up, profiles, friend discovery and requests |
| Data / E2EE | Matrix (`matrix-js-sdk`, Rust crypto) on a self-hosted Continuwuity server | Megolm-encrypted rooms, voice notes, call signalling |
| Calls | WebRTC via Matrix (`m.call.*`), Coturn for TURN, LiveKit + lk-jwt-service for MatrixRTC | 1:1 calls now; group-call infra ready |

Supabase never sees messages. Matrix stores only ciphertext. Voice notes are encrypted on the device (AES-256-CTR, per the Matrix spec) before upload.

## 1. Set up the backend

### Supabase
1. Create a project. In the SQL editor, run `supabase/schema.sql`.
2. Deploy the function and set its secrets:
   ```bash
   supabase functions deploy provision-matrix-user
   supabase secrets set MATRIX_BASE_URL=https://matrix.example.com \
     MATRIX_SERVER_NAME=example.com \
     MATRIX_REGISTRATION_TOKEN=<same as infra/.env> \
     MATRIX_PASSWORD_SECRET=$(openssl rand -hex 32)
   ```
   Keep `MATRIX_PASSWORD_SECRET` stable: each user's Matrix password is derived from it.
3. Auth settings: email confirmation can be left on or off. Both flows work.

### Matrix + TURN + LiveKit (one VPS)
```bash
cd infra
cp .env.example .env          # fill in the secrets (openssl rand -hex 24)
# replace example.com in continuwuity.toml, turnserver.conf, livekit.yaml
# make TURN_SECRET == static-auth-secret, LIVEKIT_KEY/SECRET == keys in livekit.yaml
docker compose up -d
```
DNS: `matrix.`, `livekit.`, `lk-jwt.` and `turn.` subdomains pointing at the server. Open ports are listed at the top of `docker-compose.yml`.

## 2. Build the APK

Add these **GitHub secrets** (Settings > Secrets and variables > Actions):

`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_MATRIX_BASE_URL`, `VITE_TURN_URL`, `VITE_TURN_USERNAME`, `VITE_TURN_CREDENTIAL`

Push to any branch (or run the workflow manually). Download **sotto-debug-apk** from the run's artifacts. Pushing a `v*` tag also attaches the APK to a GitHub Release. The APK is debug-signed (fine for sideloading; use your own keystore for the Play Store).

Local development:
```bash
cp .env.example .env     # fill in
npm install && npm run dev
npm run cap:add && npm run cap:sync   # needs JDK 21 + Android SDK to go further
```

## Notes on implementation choices
- One `MatrixClient` per session (module singleton in `src/lib/matrixClient.ts`) to avoid IndexedDB crypto-store corruption in WebView.
- Modern Rust crypto only: `initRustCrypto()` / `getCrypto()`.
- `@swc/core` is pinned (`overrides` in `package.json`) because newer releases break `vite-plugin-top-level-await`.
- The workflow uses JDK 21, not 17, because Capacitor 7 targets Java 21.
- `MainActivity` overrides the WebView permission handler so `getUserMedia()` works.

## Limits
- Not independently audited. Do not rely on it for high-risk use.
- Calls are 1:1 only in the UI; the LiveKit stack is provisioned for MatrixRTC group calls but not wired into the app yet.
- Federation is off by default.
- The Matrix password is derived server-side and returned to the signed-in owner; anyone who controls your Supabase service role could mint it. Treat Supabase secrets as the root of trust.
- `legacy/` holds the earlier prototype app and relay server for reference.

MIT licensed.
