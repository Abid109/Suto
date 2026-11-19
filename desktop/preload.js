// Marks the page as the desktop app (the web app uses this to skip the service worker and the phone-only bits).
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('sottoDesktop', { platform: process.platform });
