# Sotto

End-to-end encrypted messaging, voice notes and calls. The whole app is one file,
[`www/index.html`](www/index.html), packaged as an Android APK with Capacitor and built by GitHub Actions.

**The APK contains `www/index.html` unchanged.** Every build verifies that (`cmp` step in the workflow).
All Android-specific behaviour lives outside it, in `scripts/MainActivity.java`.

## Get the APK

1. Open the **Actions** tab, pick the latest **Build APK** run (or click **Run workflow**).
2. Download the **sotto-debug-apk** artifact, unzip it, install `sotto-debug.apk`
   (allow "install unknown apps"). If an older build is installed, uninstall it first.
3. Push a tag like `v1.0.0` to also get the APK attached to a GitHub Release.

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
