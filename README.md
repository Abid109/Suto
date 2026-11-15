# Sotto

End-to-end encrypted messaging, voice notes and calls. One codebase, three pieces:

- `public/` the web app (single `index.html`, Web Crypto + WebRTC)
- `server/` the relay server (Node, Express, ws). It stores only public keys, wrapped room keys and ciphertext
- Android APK built by GitHub Actions through Capacitor

## How the crypto works

| Purpose | Algorithm |
| --- | --- |
| Identity | ECDH P-256 (key agreement) + ECDSA P-256 (signatures), generated in the browser |
| Room key | AES-256-GCM, wrapped per member with an ECDH-derived key |
| Messages / voice notes | AES-256-GCM, room and sender bound as AAD, ECDSA-signed |
| Calls | WebRTC DTLS-SRTP, signalled over the relay |

Private keys never leave the device. They sit in browser/WebView storage, so use **Identity > Export backup** and keep that file safe: losing it means losing the identity and access to old messages.

## Run the server locally

```bash
npm install
npm start            # http://localhost:3000
```

Open it in two browser tabs (or two devices on the same network), create two identities, and start a chat. Camera and microphone need `https://` or `localhost`.

Environment variables: `PORT` (default 3000), `DATA_DIR` (default `./data`).

Docker: `docker build -t sotto . && docker run -p 3000:3000 -v sotto-data:/data sotto`

## Build the Android APK

The workflow in `.github/workflows/android.yml` runs on every push to `main`, on tags, and manually (Actions > Build Android APK > Run workflow).

1. Open the finished run and download the **sotto-debug-apk** artifact.
2. Unzip it and install `sotto-debug.apk` (allow "install unknown apps").
3. Push a tag like `v1.0.0` to also get the APK attached to a GitHub Release.

The app needs a relay server it can reach. Either:

- set a repository variable **SOTTO_SERVER_URL** (Settings > Secrets and variables > Actions > Variables), e.g. `https://sotto.example.com`, before building, or
- leave it empty and type the server URL on the first-run screen.

Local build (needs JDK 21 and the Android SDK):

```bash
npm install
npx cap add android
npx cap sync android && node scripts/patch-android.mjs
cd android && ./gradlew assembleDebug
```

This produces a **debug-signed** APK, fine for testing and sideloading. For Play Store distribution you need a release build signed with your own keystore.

## Deploying the server

Any host that supports Node and WebSockets works (Render, Fly.io, Railway, a VPS). Use HTTPS so calls and microphone access work. Mount persistent storage at `DATA_DIR`, or message history is lost on restart.

## Known limits

- Calls use public STUN only. Users behind strict NATs need a TURN server; add one to `ICE_SERVERS` in `public/index.html`.
- The relay identifies users by their key-registered ID; there is no account recovery besides the key backup.
- Keys are not rotated when a member leaves, and there is no forward secrecy per message.
- This project has not had an independent security audit. Do not rely on it for high-risk use.

## License

MIT
