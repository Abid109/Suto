import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.sotto.messenger',
  appName: 'Sotto',
  webDir: 'dist',
  backgroundColor: '#09090b',
  android: { allowMixedContent: false },
  // https scheme => secure context for Web Crypto, IndexedDB, WebRTC, getUserMedia.
  server: { androidScheme: 'https' },
};

export default config;
