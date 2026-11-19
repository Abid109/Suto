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
// New builds are published to a public releases repo first (it keeps working when the source repo is private) and to the
// source repo as a fallback. The first one that answers is used for the check, the notes, the download page and the update.
const REPOS = ['Abid109/Sotto-releases', 'Abid109/Suto'];
const sourceFor = (repo) => ({
  feed: process.env.SOTTO_UPDATE_URL || `https://github.com/${repo}/releases/download/desktop-latest`,
  api: process.env.SOTTO_RELEASE_API || `https://api.github.com/repos/${repo}/releases/tags/desktop-latest`,
  page: `https://github.com/${repo}/releases/tag/desktop-latest`,
});
let src = sourceFor(REPOS[REPOS.length - 1]);
const canSelfUpdate = app.isPackaged && (process.platform === 'win32' ? !process.env.PORTABLE_EXECUTABLE_DIR : (process.platform === 'linux' && Boolean(process.env.APPIMAGE)));
let updating = false, promptedFor = '';
const feedFile = () => process.platform === 'win32' ? 'latest.yml' : process.platform === 'darwin' ? 'latest-mac.yml' : 'latest-linux.yml';
const vnum = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

async function latestVersion() {
  let lastErr = null;
  for (const repo of (process.env.SOTTO_UPDATE_URL ? [REPOS[0]] : REPOS)) {
    try {
      const cand = sourceFor(repo);
      const r = await net.fetch(`${cand.feed}/${feedFile()}`, { headers: { 'cache-control': 'no-cache' } });
      if (!r.ok) throw new Error('feed ' + r.status);
      const m = (await r.text()).match(/^version:\s*['"]?([0-9][0-9.]*)['"]?\s*$/m);
      if (!m) throw new Error('feed has no version');
      src = cand;
      return m[1];
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('no update feed');
}

// "What's new": the release body carries a JSON list of changes with the build each one arrived in.
async function whatsNew() {
  try {
    const r = await net.fetch(src.api, { headers: { accept: 'application/vnd.github+json', 'cache-control': 'no-cache' } });
    if (!r.ok) return '';
    const body = (await r.json()).body || '';
    const m = body.match(/<!--SOTTO_CHANGES:([\s\S]*?)-->/);
    if (!m) return '';
    const mine = vnum(app.getVersion())[2] || 0;
    const rows = JSON.parse(m[1]).filter((x) => x && x.t && Number(x.b) > mine).slice(0, 8);
    return rows.length ? '\n\nWhat\'s new:\n' + rows.map((x) => '• ' + x.t).join('\n') : '';
  } catch { return ''; }
}

async function checkForUpdate(manual) {
  if (updating) return;
  try {
    const latest = await latestVersion();
    if (!latest || !newer(latest, app.getVersion())) { if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Sotto is up to date', detail: `You have version ${app.getVersion()}.` }); return; }
    if (!manual && promptedFor === latest) return;
    promptedFor = latest;
    const news = await whatsNew();
    if (canSelfUpdate) {
      const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Update now', 'Later'], defaultId: 0, cancelId: 1, message: 'Update available', detail: `Sotto ${latest} is ready (you have ${app.getVersion()}). Your messages and keys stay on this computer during the update.${news}` });
      if (response !== 0) return;
      const { autoUpdater } = require('electron-updater');
      updating = true;
      autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.on('download-progress', (p) => { try { win && win.setProgressBar(p.percent / 100); } catch {} });
      autoUpdater.on('error', (e) => { updating = false; try { win && win.setProgressBar(-1); } catch {} dialog.showMessageBox(win, { type: 'error', message: 'The update could not be installed', detail: String(e && e.message || e).slice(0, 300) + '\n\nYou can download it from the releases page instead.' }).then(() => shell.openExternal(src.page)); });
      autoUpdater.on('update-downloaded', async () => {
        try { win && win.setProgressBar(-1); } catch {}
        const r2 = await dialog.showMessageBox(win, { type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1, message: 'Update ready', detail: 'Restart Sotto to finish updating.' });
        if (r2.response === 0) { saveBounds(); autoUpdater.quitAndInstall(); } else { updating = false; }
      });
      autoUpdater.setFeedURL({ provider: 'generic', url: src.feed });
      await autoUpdater.checkForUpdates();
      autoUpdater.downloadUpdate().catch(() => {});
    } else {
      const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Open download page', 'Later'], defaultId: 0, cancelId: 1, message: 'Update available', detail: `Sotto ${latest} is available (you have ${app.getVersion()}).${news}` });
      if (response === 0) shell.openExternal(src.page);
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
