import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.sotto.messenger',
  appName: 'Sotto',
  // The whole app is the single file www/index.html. It is copied into the APK unchanged.
  webDir: 'www',
  backgroundColor: '#09090b',
  // https scheme => secure context, so Web Crypto, WebRTC and getUserMedia work in the WebView.
  server: { androidScheme: 'https' },
  // Android 15 draws apps edge-to-edge; this keeps the app's header and composer clear of the system bars.
  android: { adjustMarginsForEdgeToEdge: 'auto' },
};

export default config;
