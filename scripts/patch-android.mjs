// Patches the generated android/ project after `cap add android` / `cap sync`:
//  - manifest permissions + optional hardware features
//  - soft-input resize so the chat composer stays above the keyboard
//  - MainActivity: camera/microphone permission handler + download shim (blob: key backups, files)
//  - versionCode / versionName from CI
import fs from 'node:fs';
import path from 'node:path';

const manifestPath = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (!fs.existsSync(manifestPath)) {
  console.error('android/ not found. Run "npx cap add android" first.');
  process.exit(1);
}

let xml = fs.readFileSync(manifestPath, 'utf8');
const permissions = [
  'android.permission.INTERNET',
  'android.permission.RECORD_AUDIO',
  'android.permission.CAMERA',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.WAKE_LOCK',
  'android.permission.REQUEST_INSTALL_PACKAGES', // in-app updates
  'android.permission.POST_NOTIFICATIONS',                 // Android 13+: show notifications
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', // ask to be exempt from battery optimisation
  'android.permission.FOREGROUND_SERVICE',                  // keep the connection alive in the background
  'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
  'android.permission.USE_FULL_SCREEN_INTENT',              // incoming-call screen over the lock screen
  'android.permission.VIBRATE',
];
for (const p of permissions) {
  if (!xml.includes(`android:name="${p}"`)) xml = xml.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
}
for (const f of ['android.hardware.camera', 'android.hardware.microphone', 'android.hardware.camera.autofocus']) {
  if (!xml.includes(`android:name="${f}"`)) xml = xml.replace('</manifest>', `    <uses-feature android:name="${f}" android:required="false" />\n</manifest>`);
}
if (!xml.includes('.SottoFcmService')) {
  xml = xml.replace('</application>', `        <service android:name=".SottoFcmService" android:exported="false">
            <intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT" /></intent-filter>
        </service>
    </application>`);
}
if (!xml.includes('.SottoOutboxJob')) {
  xml = xml.replace('</application>', `        <service android:name=".SottoOutboxJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />
    </application>`);
}
if (!xml.includes('.SottoService')) {
  xml = xml.replace('</application>', `        <service android:name=".SottoService" android:exported="false" android:foregroundServiceType="specialUse" android:stopWithTask="false">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Keeps the end-to-end encrypted messenger connected so incoming messages and calls can notify the user" />
        </service>
        <receiver android:name=".SottoActionReceiver" android:exported="false" />
    </application>`);
}

// Keyboard stickers (Gboard Emoji Kitchen, GIFs): let the WebView's text input accept images from the
// keyboard (InputConnection.commitContent) and hand the bytes to MainActivity.
{
  const wv = path.join('node_modules', '@capacitor', 'android', 'capacitor', 'src', 'main', 'java', 'com', 'getcapacitor', 'CapacitorWebView.java');
  if (fs.existsSync(wv)) {
    let j = fs.readFileSync(wv, 'utf8');
    if (!j.includes('SottoKeyboardImages')) {
      j = j.replace('    private BaseInputConnection capInputConnection;', `    /** SottoKeyboardImages: receives images committed by the keyboard. */
    public interface ImageHandler { void onImage(String mime, byte[] bytes); }
    public static volatile ImageHandler imageHandler;

    private BaseInputConnection capInputConnection;`);
      j = j.replace('        return super.onCreateInputConnection(outAttrs);\n    }', `        InputConnection ic = super.onCreateInputConnection(outAttrs);
        if (ic == null) return null;
        try {
            androidx.core.view.inputmethod.EditorInfoCompat.setContentMimeTypes(outAttrs, new String[] { "image/png", "image/gif", "image/webp", "image/jpeg" });
            final Context ctx = getContext();
            return androidx.core.view.inputmethod.InputConnectionCompat.createWrapper(ic, outAttrs, (info, flags, opts) -> {
                try {
                    if (Build.VERSION.SDK_INT >= 25 && (flags & androidx.core.view.inputmethod.InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0) {
                        info.requestPermission();
                    }
                    final android.net.Uri uri = info.getContentUri();
                    final String mime = info.getDescription().getMimeType(0);
                    new Thread(() -> {
                        try (java.io.InputStream in = ctx.getContentResolver().openInputStream(uri);
                             java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                            ImageHandler h = imageHandler;
                            if (h != null) h.onImage(mime, out.toByteArray());
                        } catch (Exception ignored) { }
                    }).start();
                    return true;
                } catch (Exception e) {
                    return false;
                }
            });
        } catch (Throwable t) {
            return ic;
        }
    }`);
      if (!j.includes('InputConnectionCompat.createWrapper')) { console.error('CapacitorWebView patch did not apply'); process.exit(1); }
      fs.writeFileSync(wv, j);
    }
  }
}
// "Share to Sotto": appear in other apps' share sheet, with recent chats as direct targets.
if (!xml.includes('android.intent.action.SEND"')) {
  xml = xml.replace('</activity>', `            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
            <meta-data android:name="android.app.shortcuts" android:resource="@xml/sotto_shortcuts" />
        </activity>`);
}
const xmlDir = path.join('android', 'app', 'src', 'main', 'res', 'xml');
fs.mkdirSync(xmlDir, { recursive: true });
fs.writeFileSync(path.join(xmlDir, 'sotto_shortcuts.xml'), `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
    <share-target android:targetClass="app.sotto.messenger.MainActivity">
        <data android:mimeType="*/*" />
        <category android:name="app.sotto.messenger.directshare" />
    </share-target>
</shortcuts>
`);
if (!xml.includes('windowSoftInputMode')) xml = xml.replace('<activity', '<activity android:windowSoftInputMode="adjustResize"');
fs.writeFileSync(manifestPath, xml);

const javaDir = path.join('android', 'app', 'src', 'main', 'java', 'app', 'sotto', 'messenger');
fs.mkdirSync(javaDir, { recursive: true });
for (const f of fs.readdirSync('scripts').filter((n) => n.endsWith('.java'))) {
  fs.copyFileSync(path.join('scripts', f), path.join(javaDir, f));
}

// Status-bar icon for notifications: the app logo as a silhouette (Android only uses its alpha).
// Falls back to the launcher icon if the image library is not available.
try {
  const sharp = (await import('sharp')).default;
  const src = path.join('assets', 'icon-foreground.png');
  const sizes = { mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 };
  for (const [density, px] of Object.entries(sizes)) {
    const dir = path.join('android', 'app', 'src', 'main', 'res', `drawable-${density}`);
    fs.mkdirSync(dir, { recursive: true });
    const inner = Math.round(px * 0.9);
    const logo = await sharp(src).trim().resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    await sharp({ create: { width: px, height: px, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: logo, gravity: 'centre' }]).png().toFile(path.join(dir, 'ic_stat_sotto.png'));
  }
  console.log('Notification icon generated.');
} catch (e) {
  console.warn('Notification icon not generated, using the launcher icon:', e.message);
}

const gradlePath = path.join('android', 'app', 'build.gradle');
const { VERSION_CODE: code, VERSION_NAME: name } = process.env;
if ((code || name) && fs.existsSync(gradlePath)) {
  let g = fs.readFileSync(gradlePath, 'utf8');
  if (code) g = g.replace(/versionCode\s+\d+/, `versionCode ${code}`);
  if (name) g = g.replace(/versionName\s+"[^"]*"/, `versionName "${name}"`);
  fs.writeFileSync(gradlePath, g);
}

// Stable release signing so in-app updates install over the old app and keep its data.
// Enabled only when CI provides the keystore (never committed to the repo).
const { KEYSTORE_PATH: ks, KEYSTORE_PASSWORD: ksPass } = process.env;
if (ks && ksPass && fs.existsSync(gradlePath)) {
  let g = fs.readFileSync(gradlePath, 'utf8');
  if (!g.includes('signingConfigs.release')) {
    const cfg = `    signingConfigs {
        release {
            storeFile file(System.getenv('KEYSTORE_PATH'))
            storePassword System.getenv('KEYSTORE_PASSWORD')
            keyAlias 'sotto'
            keyPassword System.getenv('KEYSTORE_PASSWORD')
        }
    }
`;
    g = g.replace(/android\s*\{\n/, (m) => m + cfg);
    g = g.replace(/(buildTypes\s*\{[\s\S]*?release\s*\{\n)/, (m) => m + '            signingConfig signingConfigs.release\n');
    if (!g.includes('signingConfig signingConfigs.release')) { console.error('Could not inject signing config'); process.exit(1); }
    fs.writeFileSync(gradlePath, g);
  }
  console.log('Release signing configured.');
}
// Release lint can abort the build over advisory findings; the APK is built and tested separately.
if (fs.existsSync(gradlePath)) {
  let g = fs.readFileSync(gradlePath, 'utf8');
  if (!g.includes('checkReleaseBuilds')) {
    g = g.replace(/android\s*\{\n/, (m) => m + '    lint {\n        checkReleaseBuilds false\n        abortOnError false\n    }\n');
    fs.writeFileSync(gradlePath, g);
  }
}
// Firebase Cloud Messaging. The google-services plugin that Capacitor's template already wires up
// only activates when android/app/google-services.json exists (CI writes it from a secret).
if (fs.existsSync(gradlePath)) {
  let g = fs.readFileSync(gradlePath, 'utf8');
  if (!g.includes('firebase-messaging')) {
    g = g.replace(/^dependencies \{\n/m, (m) => m + "    implementation platform('com.google.firebase:firebase-bom:33.5.1')\n    implementation 'com.google.firebase:firebase-messaging'\n");
    fs.writeFileSync(gradlePath, g);
  }
  console.log(fs.existsSync(path.join('android', 'app', 'google-services.json')) ? 'Firebase push configured.' : 'No google-services.json: push stays off in this build.');
}
// Google's document scanner for the "Scan to PDF" option (edge detection, crop, filters, PDF).
if (fs.existsSync(gradlePath)) {
  let g = fs.readFileSync(gradlePath, 'utf8');
  if (!g.includes('mlkit-document-scanner')) {
    g = g.replace(/^dependencies \{\n/m, (m) => m + "    implementation 'com.google.android.gms:play-services-mlkit-document-scanner:16.0.0-beta1'\n");
    fs.writeFileSync(gradlePath, g);
  }
}
console.log('Android project patched.');
