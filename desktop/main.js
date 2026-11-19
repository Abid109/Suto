// Sotto desktop shell (Windows, macOS, Linux). Loads the same single-file web app from a private secure origin
// (sotto://app/) so crypto, camera, microphone and IndexedDB behave exactly as in the browser.
const { app, BrowserWindow, protocol, net, shell, session, Menu, nativeTheme, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

protocol.registerSchemesAsPrivileged([
  { scheme: 'sotto', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

const WWW = app.isPackaged ? path.join(process.resourcesPath, 'www') : path.join(__dirname, '..', 'www');
const ORIGIN = 'sotto://app';

if (!app.requestSingleInstanceLock()) { app.quit(); }
let win = null;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

function bounds() {
  try { return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'window.json'), 'utf8')); } catch { return {}; }
}
function saveBounds() {
  try { if (win && !win.isMinimized() && !win.isFullScreen()) fs.writeFileSync(path.join(app.getPath('userData'), 'window.json'), JSON.stringify({ ...win.getBounds(), max: win.isMaximized() })); } catch {}
}


// ───────── update prompt ─────────
// Windows (installed .exe) and Linux (AppImage) download and install the update themselves after the person agrees.
// Mac and the Linux .deb cannot replace themselves without paid code signing, so they are told and sent to the download page.
const FEED = process.env.SOTTO_UPDATE_URL || 'https://github.com/Abid109/Suto/releases/download/desktop-latest';
const PAGE = 'https://github.com/Abid109/Suto/releases/tag/desktop-latest';
const canSelfUpdate = app.isPackaged && (process.platform === 'win32' ? !process.env.PORTABLE_EXECUTABLE_DIR : (process.platform === 'linux' && Boolean(process.env.APPIMAGE)));
let updating = false, promptedFor = '';
const feedFile = () => process.platform === 'win32' ? 'latest.yml' : process.platform === 'darwin' ? 'latest-mac.yml' : 'latest-linux.yml';
const vnum = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

async function latestVersion() {
  const r = await net.fetch(`${FEED}/${feedFile()}`, { headers: { 'cache-control': 'no-cache' } });
  if (!r.ok) throw new Error('feed ' + r.status);
  const m = (await r.text()).match(/^version:\s*['"]?([0-9][0-9.]*)['"]?\s*$/m);
  return m ? m[1] : null;
}

async function checkForUpdate(manual) {
  if (updating) return;
  try {
    const latest = await latestVersion();
    if (!latest || !newer(latest, app.getVersion())) { if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Sotto is up to date', detail: `You have version ${app.getVersion()}.` }); return; }
    if (!manual && promptedFor === latest) return;
    promptedFor = latest;
    if (canSelfUpdate) {
      const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Update now', 'Later'], defaultId: 0, cancelId: 1, message: 'Update available', detail: `Sotto ${latest} is ready (you have ${app.getVersion()}). Your messages and keys stay on this computer during the update.` });
      if (response !== 0) return;
      const { autoUpdater } = require('electron-updater');
      updating = true;
      autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.on('download-progress', (p) => { try { win && win.setProgressBar(p.percent / 100); } catch {} });
      autoUpdater.on('error', (e) => { updating = false; try { win && win.setProgressBar(-1); } catch {} dialog.showMessageBox(win, { type: 'error', message: 'The update could not be installed', detail: String(e && e.message || e).slice(0, 300) + '\n\nYou can download it from the releases page instead.' }).then(() => shell.openExternal(PAGE)); });
      autoUpdater.on('update-downloaded', async () => {
        try { win && win.setProgressBar(-1); } catch {}
        const r2 = await dialog.showMessageBox(win, { type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1, message: 'Update ready', detail: 'Restart Sotto to finish updating.' });
        if (r2.response === 0) { saveBounds(); autoUpdater.quitAndInstall(); } else { updating = false; }
      });
      await autoUpdater.checkForUpdates();
      autoUpdater.downloadUpdate().catch(() => {});
    } else {
      const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Open download page', 'Later'], defaultId: 0, cancelId: 1, message: 'Update available', detail: `Sotto ${latest} is available (you have ${app.getVersion()}).` });
      if (response === 0) shell.openExternal(PAGE);
    }
  } catch (e) {
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'Could not check for updates', detail: String(e && e.message || e).slice(0, 200) });
  }
}
function startUpdateChecks() {
  const first = Number(process.env.SOTTO_UPDATE_DELAY) || 8000;
  setTimeout(() => checkForUpdate(false), first);
  setInterval(() => checkForUpdate(false), 6 * 3600 * 1000);
}

function createWindow() {
  const b = bounds();
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: b.width || 1100, height: b.height || 760, x: b.x, y: b.y, minWidth: 380, minHeight: 520,
    backgroundColor: '#09090b', title: 'Sotto', autoHideMenuBar: true, show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true }
  });
  if (b.max) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('close', saveBounds);
  win.loadURL(ORIGIN + '/index.html');

  // Links to other sites open in the normal browser, never inside the app window.
  const external = (url) => { if (/^https?:|^mailto:|^tel:/i.test(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { if (!url.startsWith(ORIGIN)) external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) { e.preventDefault(); external(url); } });
}

app.whenReady().then(() => {
  // sotto://app/<file> -> files in www/ (no path escapes)
  protocol.handle('sotto', (req) => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const full = path.normalize(path.join(WWW, rel));
    if (!full.startsWith(WWW)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(full).toString());
  });

  // Camera / microphone / notifications / clipboard / screen share for our own origin only.
  const allowed = new Set(['media', 'mediaKeySystem', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'display-capture', 'fullscreen', 'audioCapture', 'videoCapture']);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(allowed.has(perm) && String(details.requestingUrl || '').startsWith(ORIGIN)));
  ses.setPermissionCheckHandler((wc, perm, origin) => allowed.has(perm) && String(origin || '').startsWith(ORIGIN));
  ses.setDisplayMediaRequestHandler((req, cb) => {
    const { desktopCapturer } = require('electron');
    desktopCapturer.getSources({ types: ['screen', 'window'] }).then((s) => cb(s[0] ? { video: s[0] } : {})).catch(() => cb({}));
  });

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
    ]));
  } else {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Sotto', submenu: [{ label: 'Check for updates', click: () => checkForUpdate(true) }, { role: 'reload' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'quit' }] }, { role: 'editMenu' }]));
  }
  createWindow();
  startUpdateChecks();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
