# Sotto

End-to-end encrypted messaging, voice notes and calls. The whole app is one file,
[`www/index.html`](www/index.html), packaged as an Android APK with Capacitor and built by GitHub Actions.

**The APK contains `www/index.html` unchanged.** Every build verifies that (`cmp` step in the workflow).
All Android-specific behaviour lives outside it, in `scripts/MainActivity.java`.

## Download / open Sotto

The website opens on a **home page** ([`www/welcome.html`](www/welcome.html)) for new visitors: a **Continue on web** button and download cards for Android, Windows, Mac, Linux and iPhone/iPad (the card for the visitor's own device is highlighted). Visitors who already have an account, chose *Continue on web* before, use the installed web app, or open an invite link go straight to the app; the sign-in screen has an *Apps & downloads* link back to the home page. The home page can be read in **English, বাংলা and العربية** (Arabic switches the page to right-to-left); the picker is at the top, the browser's language is used the first time, and `?lang=bn` or `?lang=ar` opens a language directly. The Android and desktop apps never show it. Download links point at `Abid109/Sotto-releases` when that public repo has builds, otherwise at this repo.

| Platform | Link |
|---|---|
| **Web (any browser, iPhone: Share > Add to Home Screen)** | **[sutto.abidabrar1212.workers.dev](https://sutto.abidabrar1212.workers.dev)** |
| **Android** | [Download the APK](https://github.com/Abid109/Suto/releases/latest/download/sotto-debug.apk) |
| **Windows** | [Installer](https://github.com/Abid109/Suto/releases/download/desktop-latest/Sotto-Windows-Setup-x64.exe) · [Portable](https://github.com/Abid109/Suto/releases/download/desktop-latest/Sotto-Windows-Portable-x64.exe) |
| **Mac** | [Apple Silicon (M1 and newer)](https://github.com/Abid109/Suto/releases/download/desktop-latest/Sotto-Mac-arm64.dmg) · [Intel](https://github.com/Abid109/Suto/releases/download/desktop-latest/Sotto-Mac-x64.dmg) |
| **Linux** | [AppImage](https://github.com/Abid109/Suto/releases/download/desktop-latest/Sotto-Linux-x86_64.AppImage) · [.deb](https://github.com/Abid109/Suto/releases/download/desktop-latest/Sotto-Linux-amd64.deb) |

All desktop builds are on the [desktop-latest release](https://github.com/Abid109/Suto/releases/tag/desktop-latest). They are not code-signed:
Windows > *More info* > *Run anyway*; Mac > right-click the app > *Open*; Linux > `chmod +x` the AppImage.

## Get the APK

**[Download the latest APK](https://github.com/Abid109/Suto/releases/latest/download/sotto-debug.apk)** (built from `main`), or open
the **Releases** section on the right of the repo's Code page. Install `sotto-debug.apk`
(allow "install unknown apps"). If an older build is installed, back up your key
(Profile > Recovery code & file, or Key backup) and uninstall it first.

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
- **Back up your key** (Profile > Recovery code & file). Your identity lives only on the phone;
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

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). You may use, study, change and share Sotto, but anyone who distributes a modified version, **or runs one as a network service (for example a modified web version)**, must publish their full source code under the same license.

## Automatic checks

- **Dependabot** (`.github/dependabot.yml`) opens a pull request each week for newer versions of the npm packages (app and desktop) and of the GitHub Actions used by the build. Major upgrades of Capacitor and Electron are skipped on purpose (they can break the Android and desktop apps); security fixes are still proposed for them.
- **CodeQL** (`.github/workflows/codeql.yml`) scans the app code (including the JavaScript inside `www/index.html`) and the workflow files for security problems on every push to `main`, on every pull request and once a week. Results appear under the repository's **Security > Code scanning** tab.

## Intro screen
New web visitors (and people back after 30 days) first see a dark **intro** ([`www/intro.html`](www/intro.html)): a dotted world map that lights up in a ripple, glowing lines that arc out to cities with small lights travelling along them, the dot-matrix **SOTTO** title appearing letter by letter, and a **Continue** button (also Enter, scroll down or swipe up). The map follows the mouse or phone tilt. A light wash grows from the middle and the home page fades in. Not shown in the apps. The map is drawn from a small built-in land mask (Natural Earth, public domain).

## Delete account
Settings > Danger zone > **Delete account** permanently removes your account. It asks for your phone lock (PIN, pattern or fingerprint) and for you to type DELETE. It then leaves your groups, clears your account backup and username from the relays, asks the push server to forget your phone (needs the updated `push` function: `supabase functions deploy push --no-verify-jwt`), clears notification history on Android, and wipes everything stored on the device. Messages you already sent stay with the people who received them.

## Camera, scan to PDF and PDF viewer
In a chat, tap the attach button:
- **Camera** takes a photo inside the app (front/back switch, or pick from the gallery) and sends it as an image after a preview.
- **Auto scan** (on by default, toggle "Auto: on/off"): the scanner finds the page in the live picture, outlines it, captures by itself when it holds still, and crops and straightens it. Move to the next page and it captures again. Pages from the gallery are cropped the same way.
- The **Camera** button opens your phone's own camera app, then a **photo tray** like WhatsApp: add more photos with **+ Camera** or **+ Gallery** (the Photo/Video button also lets you pick several at once), edit each one (**Crop**, **Draw**, **Text & emoji**, **Filters**), write a caption for each, then send them all together.
- **Page editor** (tap a scanned page, or Edit / Sign): **Crop** with four draggable corners (or Auto detect), **Sign** (draw your signature with a finger; signatures are saved on the phone for reuse), **Text** (type, colour, size, rotate, move), **Look** (Original / Clean / Black & white, rotate). Before sending choose the PDF **page size** (Fit, A4, Letter) and **quality** (High, Medium, Small file).
- **Scan to PDF** captures as many pages as you want, then lets you choose Original / Clean / Black & white per page, rotate, reorder or delete pages, add more, and sends one PDF. The PDF is built on the phone; nothing is uploaded anywhere else.
- **Android: Google document scanner.** On Android, Scan to PDF opens Google's document scanner (automatic edge detection, crop, shadow clean-up, up to 20 pages) and sends the PDF it returns. If that is not available (no Google Play services, or it fails), the built-in scanner above is used. Everywhere else the built-in scanner is used.
- **Open** on any PDF in a chat shows it inside the app (scroll, zoom, Save). The viewer uses [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0, in `www/vendor/pdfjs/`), loaded only when you open a PDF.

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

## In-app updates (Settings > App update)

The app checks the **latest** release of this repo, downloads the APK and hands it to Android's installer. Because the new APK is installed *over* the old one, chats and keys are kept.

This only works when every build is signed with the **same key**. Add two repository secrets once (Settings > Secrets and variables > Actions):

| Secret | Value |
| --- | --- |
| `SIGNING_KEYSTORE_BASE64` | the keystore file, base64 encoded (`base64 -w0 sotto-release.jks`) |
| `SIGNING_PASSWORD` | the keystore password (key alias is `sotto`) |

Keep a private copy of the keystore. Never commit it: whoever has it can publish updates that install over your app. The repository must stay public so the app can read the releases. The first build signed with this key needs one uninstall/reinstall (export your key backup first); every update after that keeps your data.

## Notifications (Android app)

- **Heads-up alerts** (with sound and vibration, not silent) for new messages and incoming calls, using the Sotto logo.
  Messages can be **replied to** and **marked as read** straight from the notification; calls can be **answered or declined**
  from it too. "Seen" is sent to the sender when you mark as read or reply.
- **Background connection:** a small foreground service ("Sotto is connected") keeps the app alive so alerts arrive with the
  app on the home screen. Turn it off in Settings > Notifications.
- On first launch the app asks for notification permission (Android 13+) and to be **exempt from battery optimisation**.
  Both can be changed later in Settings > Notifications.
- Limits: there is no push server, so alerts need the app process to be alive. Swiping Sotto away from the recent-apps list
  (or a phone maker's aggressive "app killer") stops alerts until the app is opened again. A reply typed while the app is
  not running is sent when you next open Sotto.

## Message yourself

**Notes** (sidebar) or New chat > "Message yourself" opens a private chat that only exists on your phone: nothing about it is sent to a relay.

## Optional account (same identity on any phone)

On the start screen choose **Sign in with an account**. Your keys are derived from username + password, so signing in on a new phone (or after reinstalling) gives the same identity, and an encrypted snapshot of your chat list (plus the latest text messages) is restored from the relays. Quick start (no account) still works and stays on one phone. There is no password reset, and a long password matters: it is the only protection for the account keys.

## Recovery code and recovery file

Profile > **Recovery code & file** makes a random 20-character code (shown once, never stored) and an encrypted
`sotto-recovery-<name>.json` that holds your identity keys, locked by that code (PBKDF2 + AES-256-GCM). Keep the
file and the code in different places. On the sign-in screen, **Forgot password? Recover with recovery file** (or
**Import backup**) takes the file, asks for the code and restores the same account and identity on any phone.
It works for account and quick-start identities alike. The old **Key backup (plain file)** still works but holds
the private keys unprotected, so prefer the recovery file for anything stored online. A password itself cannot be
reset or changed: your keys are calculated from it.

## Sending to an offline phone

Every message is also stored encrypted on the relays in a per-recipient mailbox, so the receiver gets it the moment they are back online (or when the background service reconnects and shows a notification). If the sender has no internet, the message waits in a local outbox (shown as "Waiting for connection") and is sent automatically when the connection returns.

## Disappearing messages

Choose Off, 10 seconds, 1 hour or 24 hours per chat (chat info > Appearance) or as the default for all chats (Settings > Privacy). Messages you send get an expiry time; the sender's copy is removed when it passes, and a received copy starts counting once it has been read (never sooner than 10 s after reading). A small hourglass badge shows the time left. The sweep runs every 5 seconds while the app is open and when it returns to the foreground. This is best effort: a modified client can keep what it received.

## Link a new phone with a QR code

On the new phone choose "Link from another phone (show QR)" on the sign-in screen: it shows an orange QR. On the signed-in phone open Settings > Link a new device (phone lock) and scan it; both phones show the same 4-digit check code and the main phone confirms (phone lock again). Your chat list and recent text messages (not photos or files) travel with it, encrypted with the same key. The two phones derive a one-time AES-256-GCM key (ephemeral ECDH P-256), the account keys travel encrypted over a one-time relay topic, and the new phone opens signed in. The code expires after 5 minutes.

## Voice speed

The speed button on a voice message cycles 1x, 1.5x, 2x, applies instantly and is remembered for the next voice message.

## Chat features (links, replies, edits, blocking, zoom, big files)

- **Links** are tappable. When you send one, your phone looks up its title/description and includes it in the encrypted message (receivers never contact the site). Turn off in Settings > Privacy > Link previews.
- **Swipe left** on a message to reply.
- **Edit** your own text messages for 20 minutes after sending (long-press > Edit). Edited messages show "edited".
- **Block / unblock** from a contact's info (tap the name in a chat) or Settings > Privacy > Blocked users. Blocked people's messages, calls, typing and status are ignored; the composer is replaced by an Unblock bar.
- **Zoom**: pinch, double-tap, mouse wheel or +/- buttons in the photo/video viewer.
- **Large files (up to 2 GB)**: files over 3 MB are cut into encrypted pieces (512 KB up to 400 MB, 2 MB above that, so a 2 GB file is about 1,024 pieces and the relay never gets a packet bigger than its limit), each encrypted separately (AES-256-GCM, own IV, signed, bound to message + position) and streamed. The sender sees live upload progress; the receiver sees receiving progress, missing pieces are re-requested automatically, and the file is joined and verified at the end. The sender should stay online until the receiver has it.

## Contact QR vs device-link QR
- **Contact QR** (QR button / Profile > Contact QR): "My QR Code" and "Scan QR Code" tabs, for adding friends. It refuses device-link codes.
- **Device-link QR** is a separate, orange code with its own scanner. The **new phone shows** it on the sign-in screen ("Link from another phone"); the **main phone scans** it in **Settings > Link a new device**.
- **Settings > Link a new device is protected by the phone lock** (PIN / pattern / password / fingerprint), and linking a phone asks for the lock again. Profile itself opens normally. If the phone has no screen lock set, the app shows a tip and opens normally.

## Push notifications when the app is closed (Firebase + Supabase)

Without push, Sotto can only alert you while its process is alive. With push, a small Supabase function sends a Firebase wake-up ("new message" / "incoming call", no text, nothing readable) to your phone even if the app was closed. Everything is optional: with none of the steps below the app builds and works as before.

1. **Firebase:** console.firebase.google.com > Add project > Add Android app with package name `app.sotto.messenger` > download `google-services.json`. In the repo on GitHub: Settings > Secrets and variables > Actions > New secret `GOOGLE_SERVICES_JSON`, paste the whole file.
2. **Service account:** Firebase > Project settings > Service accounts > Generate new private key (a JSON file). Keep it private.
3. **Supabase:** create a project, SQL editor > run `supabase/schema.sql`. Then, with the Supabase CLI: `supabase secrets set FCM_SERVICE_ACCOUNT="$(cat service-account.json)"` and `supabase functions deploy push --no-verify-jwt`.
4. **Point the app at it:** in `www/index.html` set `PUSH_ENDPOINT` to `https://<project-ref>.supabase.co/functions/v1/push`, commit, and let the APK build.

How it works: the phone registers its Firebase token under its user id, signed with its identity key. When you send a message or start a call, your phone asks the function to wake the other members. If the app is already running with its background service the push is ignored (the app raises the rich notification itself). If it was closed, tapping the generic notification opens the app, which then loads and decrypts the message. Messages are still delivered through the relay mailbox, so nothing is lost.

## Real message text + Reply when the app is closed
A push (Firebase) only says "new message" because everything is end-to-end encrypted and the server cannot read it. When a push arrives and the app is not running, Sotto now starts the app **without a screen** for about 30 seconds (`SottoHeadless`): it connects to the relays, collects the waiting message from your mailbox, decrypts it on the phone and replaces the generic alert with the real sender and text, with the **Reply** and **Mark as read** buttons. A reply typed in the notification is sent by the same hidden run, so you never have to open the app. Opening the app stops the hidden run.

## Stickers and GIFs
The sticker button next to the message box opens one panel with two tabs. Stickers are built in and are sent as encrypted pictures. **GIF search works for everyone with no key on their phone**: the app asks your own small relay (the `gifs` Supabase function), which holds the GIPHY key. The GIF you pick is downloaded and sent as an encrypted attachment, so the other person never connects to GIPHY.

One-time setup (free, same Supabase project as push):
1. Create a free API key at developers.giphy.com (Create an App > API).
2. `supabase secrets set GIPHY_API_KEY=<your key>`
3. `supabase functions deploy gifs --no-verify-jwt`
4. In `www/index.html`, `GIF_ENDPOINT` already points at `https://<project>.supabase.co/functions/v1/gifs`; change it only if your project URL differs.

If the relay is not deployed (or is down), the GIFs tab falls back to asking for a personal GIPHY key. A key pasted on a phone always takes priority. Note: GIPHY's free beta key has a request limit; apply for a production key on developers.giphy.com when many people use it.

## Shared chat theme

Changing the theme, bubble colour or wallpaper in a chat (chat info > Appearance) changes it for everyone in that chat. It is sent as a small encrypted message ("changed the chat theme"), so it also reaches people who are offline.

## Voice notes

While recording, the stop button lets you listen back with the waveform before sending (or delete it). Voice messages show their real waveform, and tapping it jumps to that point.

## Share to Sotto from other apps

Sotto appears in the Android share sheet (Facebook, Instagram, the gallery, the browser...). Your most recent chats are also listed there as direct targets, so you can tap a person and the text, link, photo or video is sent to that chat straight away (encrypted like any attachment). If you pick Sotto itself, you choose the chat in a "Send to…" list. Files shared from other apps are supported up to 200 MB (pick the file inside Sotto for up to 2 GB).

## "Not delivered"

A message is only marked "Not delivered" when the other person is online right now and still got nothing after 20 seconds. If they are offline it stays "Sent" and arrives when they are back online. Very large attachments are not kept on the relay, so they are sent again automatically as soon as the other person comes online.

## Sending when the app is closed

If a message cannot be sent (no internet, relay down), it waits in the outbox and the app tells Android how many are waiting. Android then runs a small background job as soon as the phone has internet, even if Sotto is swiped away; the job starts the app without a screen for a short time, connects, sends the waiting messages and checks again until the outbox is empty. It does not run when "Force stop" was used in Android settings (Android blocks all apps from running after that until you open them again).

## Update prompt
When you open Sotto (and again when you come back to it, at most every 20 minutes) the Android app checks the latest GitHub release. If a newer build exists, an "Update available" box appears with **Update now** (downloads inside the app, then Android asks to confirm the install; messages and keys stay) or **Later** (asked again next time you open the app). Settings > Updates still has the manual check.

## Stickers
The sticker panel has four tabs: **Emoji**, **Stickers** (GIPHY transparent stickers), **GIFs** and **★ Mine**. *My stickers* are saved on the phone: add from your photos with **+**, press and hold any GIPHY sticker/GIF to save it, or open the menu of a sticker/GIF in a chat and tap **Add to my stickers**. Press and hold one in *Mine* to remove it. GIPHY stickers need the updated `gifs` function: `supabase functions deploy gifs --no-verify-jwt` (same key, no new secret).

## Message order

Messages are always shown in the order they were sent, even when they arrive late or in a different order (relay mailbox, history sync, reconnects). A message with a time far in the future (a phone with a wrong clock) is placed at the time it arrived instead of sticking at the bottom.

## Built-in call relay (TURN)

Calls use a relay automatically, so they connect across mobile data and strict networks with nothing to set up. The app fetches relay credentials from a Supabase function (`supabase/functions/turn`) that holds your Metered account details.

1. Create a free account at metered.ca. Note your app name (the part before `.metered.live`) and your API key (dashboard > TURN Server).
2. Deploy: `supabase functions deploy turn --no-verify-jwt`, then `supabase secrets set METERED_APP=<name> METERED_API_KEY=<key>` (or, if Metered gave you only a username and password: `METERED_USERNAME` and `METERED_PASSWORD`). (Or paste `index.ts` into Edge Functions in the dashboard, turn Verify JWT off, and add the two secrets there.)

A relay typed in Settings > Privacy still takes priority. Calls remain end-to-end encrypted; the relay only forwards encrypted packets.

## Group members
Tap the group name > **Members** to see everyone in the group. The person who created the group is the **admin**: they can **Remove** people (the group key changes, so the removed person cannot read anything sent afterwards, their old invite code stops working, and their phone drops the group). Anyone can **Add** people they have already added as contacts, and **Leave group**. If the admin leaves, the group passes to the next member.

## Web version, iPhone and desktop apps

**Web / iPhone (PWA).** `www/` is a complete installable web app (manifest, icons, service worker). Host it on Cloudflare Pages (free, no card): Cloudflare dashboard > Workers & Pages > Create > Pages > *Connect to Git* > pick this repo > framework *None*, build command empty, **output directory `www`** > Save. Every push to `main` then redeploys. (`www/_headers` sets the security and cache headers.) Calls, camera and the microphone need HTTPS, which Cloudflare gives you. On an iPhone open the site in **Safari > Share > Add to Home Screen**; it then opens full screen like an app. iPhones only deliver background notifications to installed web apps on iOS 16.4 or newer and only through web push, which Sotto does not use yet, so on iPhone you see messages while the app is open.

**Windows, Linux, Mac.** The `Build desktop apps` workflow builds them from `desktop/` (Electron) and attaches them to the release **desktop-latest**: Windows `.exe` installer and portable `.exe`, Linux `.AppImage` and `.deb`, Mac `.dmg` and `.zip` (Apple Silicon `arm64` and Intel `x64`). They are not code-signed (that costs money), so the first time: Windows shows "Windows protected your PC" > *More info* > *Run anyway*; on Mac right-click the app > *Open*, or run `xattr -cr /Applications/Sotto.app`; on Linux `chmod +x Sotto-*.AppImage` and run it. Each app keeps its own account: to use the same account, link it from your phone (Settings > Link a new device).

**One version number.** The Android APK and the Windows, Mac and Linux apps all use `4.0.N`, where N is the number of commits on `main` plus 20 (so it only goes up). The same commit gives the same number everywhere; the desktop release title and notes show it, and the APK's version is in Settings > App update. The web version is always the newest `main`.

**Desktop updates.** When a newer desktop build exists, the app shows **Update available** a few seconds after it starts (and every 6 hours; Windows/Linux also have *Sotto > Check for updates* in the menu bar, press Alt). On **Windows (installer)** and **Linux (AppImage)** *Update now* downloads and installs it, then asks to restart. On **Mac**, the Windows *portable* exe and the Linux *.deb* it opens the download page instead (they cannot replace themselves without paid code signing). The first desktop build that has this prompt must be installed by hand; later ones are offered automatically.

**"What's new" in update prompts.** Each release lists what changed (taken from the commit titles on `main`, newest first, only the changes the person does not have yet). It shows in the Android update box and in the desktop update box. Write commit titles as short plain sentences a user can read. Start a title with `Internal:` to keep it out of the list, `Desktop:` for desktop-only and `Android:` for APK-only changes. The list is built by `scripts/make-changes.py`.

### First message to someone who is offline
When you start a new chat, the chat itself (with its encryption key for the other person) is now also kept on the relay in their mailbox, next to your message. Before, only the message was kept, so a phone that was off when you first wrote could not open it until both of you were online at the same time. Now they get the chat and your first message the next time they connect, even if you are offline by then.

## Updates when the repo is private

The in-app update (Android) and the update prompt (desktop) read the newest build from GitHub Releases. Anonymous downloads do not work on a private repo, so each build from `main` is also published to a small **public** repo, `Abid109/Sotto-releases`, which holds only the finished APK and desktop installers, never the source code. The apps check that repo first and fall back to this one while it is public.

One-time setup:
1. Create a **public** repo named `Sotto-releases` (tick "Add a README" so it has a first commit).
2. Create a fine-grained personal access token (GitHub > Settings > Developer settings): repository access **only** `Sotto-releases`, permission **Contents: Read and write**.
3. In this repo: Settings > Secrets and variables > Actions > New secret `RELEASES_TOKEN` = that token.
4. Merge, wait for the next build from `main` (check that `Sotto-releases` now has the releases `latest` and `desktop-latest`), and let your phones and computers update once. Only after that make this repo private. Apps older than this change only know this repo, so they stop updating once it is private and need one manual download from `Sotto-releases`.
5. Test builds (`test-<branch>`) stay in this repo; open them while signed in to GitHub.

## Calls: chat line, answering from the notification, "recording audio"

- **A line in the chat after every call.** The person who made the call leaves one line: "Voice call · 2:31" (or Video), "Missed voice call" for the other person and "No answer" for the caller, or "Declined". It is an ordinary encrypted message, so someone who was offline sees the missed call as soon as they connect. Answered calls do not raise a notification.
- **Answer from the notification works when the app was closed.** While a call rings, the call is also kept on the relay. If you tap Answer and the app has to start first, it finds the call there and joins as soon as it is connected (before, the tap found nothing to answer).
- **"Recording audio".** While someone records a voice message, the other side sees "recording audio" where "typing" appears (it follows the same "Share typing status" setting).
