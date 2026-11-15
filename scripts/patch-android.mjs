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
];
for (const p of permissions) {
  if (!xml.includes(`android:name="${p}"`)) xml = xml.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
}
for (const f of ['android.hardware.camera', 'android.hardware.microphone', 'android.hardware.camera.autofocus']) {
  if (!xml.includes(`android:name="${f}"`)) xml = xml.replace('</manifest>', `    <uses-feature android:name="${f}" android:required="false" />\n</manifest>`);
}
if (!xml.includes('windowSoftInputMode')) xml = xml.replace('<activity', '<activity android:windowSoftInputMode="adjustResize"');
fs.writeFileSync(manifestPath, xml);

const javaDir = path.join('android', 'app', 'src', 'main', 'java', 'app', 'sotto', 'messenger');
fs.mkdirSync(javaDir, { recursive: true });
fs.copyFileSync(path.join('scripts', 'MainActivity.java'), path.join(javaDir, 'MainActivity.java'));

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
console.log('Android project patched.');
