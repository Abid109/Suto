# Sotto

End-to-end encrypted messaging, voice notes and calls. The whole app is one file,
[`www/index.html`](www/index.html), packaged as an Android APK with Capacitor and built by GitHub Actions.

**The APK contains `www/index.html` unchanged.** Every build verifies that (`cmp` step in the workflow).
All Android-specific behaviour lives outside it, in `scripts/MainActivity.java`.

## Get the APK

**[Download the latest APK](https://github.com/Abid109/Suto/releases/latest/download/sotto-debug.apk)** (built from `main`), or open
the **Releases** section on the right of the repo's Code page. Install `sotto-debug.apk`
(allow "install unknown apps"). If an older build is installed, back up your key
(Profile > Export key backup) and uninstall it first.

- Every push to `main` rebuilds the APK and replaces the **latest** release.
- Every push to another branch publishes a pre-release named `test-<branch>`, so a fix can be tried before merging.
- The raw build is also in the **Actions** tab (pick a **Build APK** run, download the **sotto-debug-apk** artifact).
- Push a tag like `v1.0.0` to also get the APK attached to a versioned release.

No secrets or accounts are needed. The APK is debug-signed: fine for sideloading, not for the Play Store.

## How it connects (free, no server)

On start the app looks for a relay server. If none answers, it uses the built-in
**public MQTT brokers** (EMQX, HiveMQ, Mosquitto test) over `wss://`, so it works with no
hosting and no credit card. Message contents are end-to-end encrypted by the app.

Things to know about that mode:
- Public brokers are shared test servers with no uptime promise, and they do not share messages with each other.
  So the app stays connected to **all** of them at once, publishes every message to each, and drops the duplicate
  copies on arrival. This is what lets two phones talk even if they can only reach different brokers.
- Brokers can see **metadata** (who connects, when, topic names), not message contents.
- Calls use public STUN only. On strict mobile/corporate networks a call may fail to connect without a TURN relay.
- **Back up your key** (Profile > Export key backup). Your identity lives only on the phone;
  losing it without a backup means losing your history and your identity.

## What the Android wrapper adds

| Problem in a WebView | Fix in `scripts/MainActivity.java` |
| --- | --- |
| `getUserMedia()` (voice notes, calls, QR scan) is silently denied | Permission handler that requests mic/camera, then grants |
| `<a download href="blob:...">` does nothing, so key backups, photos, files and QR codes would not save | Injected shim hands the bytes to Java, which writes to **Downloads** |
| Android 15 draws under the status bar | `adjustMarginsForEdgeToEdge: 'auto'` |
| Remote call audio will not autoplay | `setMediaPlaybackRequiresUserGesture(false)` |

`scripts/patch-android.mjs` adds the manifest permissions (INTERNET, RECORD_AUDIO, CAMERA,
MODIFY_AUDIO_SETTINGS, ACCESS_NETWORK_STATE, WAKE_LOCK) and `adjustResize` for the keyboard.

## Develop

- Edit `www/index.html`, push, and the workflow rebuilds the APK.
- Preview in a browser: `npm run serve`, then open http://localhost:8080 (mic/camera work on localhost).
- Local APK build (needs JDK 21 and the Android SDK):
  ```bash
  npm ci
  npx cap add android
  npm run icons
  npm run cap:sync
  cd android && ./gradlew assembleDebug
  ```
- Icons come from `assets/` (`icon-only.png`, `icon-foreground.png`, `icon-background.png`).

## Other branches

- `matrix-architecture`: React + Matrix + Supabase version (needs a self-hosted server).
- `supabase-react-wip`: unfinished Supabase-only rewrite. Its SQL schema and crypto tests passed; the app did not.

## License

MIT

## Voice and video calls

Calls go directly from phone to phone. On mobile data or strict networks that only works through a
**TURN relay**. If a call connects but nobody can hear or see each other, add one on both phones:
**Settings > Privacy > Call relay (TURN)**. A free account at [metered.ca](https://www.metered.ca/tools/openrelay/)
(20 GB/month free) gives you a TURN URL, username and password to paste there. The call screen shows
"Connecting…", "Connected" or why it failed.

## Message status

Your messages show **Sent**, **Delivered · Unseen**, **Seen** or **Not delivered · Tap to retry**, and chats show
"typing…". Both phones need a recent build for this. Read receipts and the typing indicator can be turned off in
Settings > Privacy.
