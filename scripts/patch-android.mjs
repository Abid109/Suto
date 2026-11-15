// Patches the generated Android project: permissions needed for voice notes
// and calls, cleartext traffic (for http dev servers), and version numbers.
import fs from 'node:fs';
import path from 'node:path';

const manifest = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (!fs.existsSync(manifest)) {
  console.error('android/ not found. Run "npx cap add android" first.');
  process.exit(1);
}

let xml = fs.readFileSync(manifest, 'utf8');
const perms = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.RECORD_AUDIO',
  'android.permission.CAMERA',
  'android.permission.MODIFY_AUDIO_SETTINGS',
];
for (const p of perms) {
  if (!xml.includes(`android:name="${p}"`)) {
    xml = xml.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
  }
}
for (const f of ['android.hardware.camera', 'android.hardware.microphone']) {
  if (!xml.includes(`android:name="${f}"`)) {
    xml = xml.replace('</manifest>', `    <uses-feature android:name="${f}" android:required="false" />\n</manifest>`);
  }
}
if (!xml.includes('usesCleartextTraffic')) {
  xml = xml.replace('<application', '<application android:usesCleartextTraffic="true"');
}
fs.writeFileSync(manifest, xml);

const code = process.env.VERSION_CODE;
const name = process.env.VERSION_NAME;
const gradle = path.join('android', 'app', 'build.gradle');
if ((code || name) && fs.existsSync(gradle)) {
  let g = fs.readFileSync(gradle, 'utf8');
  if (code) g = g.replace(/versionCode\s+\d+/, `versionCode ${code}`);
  if (name) g = g.replace(/versionName\s+"[^"]*"/, `versionName "${name}"`);
  fs.writeFileSync(gradle, g);
}
console.log('Android project patched.');
