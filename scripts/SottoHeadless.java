package app.sotto.messenger;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Runs the web app without any screen, for a short time, when the app is not open.
 * Started by a push wake-up (to collect and decrypt waiting messages/media and show real text with a Reply box,
 * or to silently serve requested big-file chunks) and by a Reply / Mark as read tap (to actually send it).
 * It loads the very same app files on the same https://localhost origin, so it sees the same keys and chats;
 * everything stays end-to-end encrypted on the phone.
 */
final class SottoHeadless {
  private static final long KEEP_MS = 28000;
  private static final long MAX_SESSION_MS = 90000;
  private static final Handler H = new Handler(Looper.getMainLooper());
  private static WebView wv;
  private static PowerManager.WakeLock lock;
  private static Runnable stopper;
  private static long sessionStartMs = 0;

  private SottoHeadless() { }

  /** Returns true if a background run is (now) active. Safe to call from any thread. */
  static boolean run(Context ctx) {
    final Context app = ctx.getApplicationContext();
    if (MainActivity.webAppAlive()) return false;
    H.post(() -> start(app));
    return true;
  }

  /** Extends the current headless wake window (up to MAX_SESSION_MS) while media/file transfers are active. */
  static void extend(long extraMs) {
    H.post(() -> {
      if (wv == null) return;
      long elapsed = System.currentTimeMillis() - sessionStartMs;
      long remainingCap = MAX_SESSION_MS - elapsed;
      if (remainingCap <= 2000) return;
      long delay = Math.min(Math.max(5000, extraMs), remainingCap);
      try { if (lock != null) lock.acquire(delay + 6000); } catch (Exception ignored) { }
      if (stopper != null) H.removeCallbacks(stopper);
      stopper = SottoHeadless::stopNow;
      H.postDelayed(stopper, delay);
    });
  }

  private static void start(Context app) {
    try {
      if (MainActivity.webAppAlive()) return;
      PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
      if (pm != null) {
        if (lock == null) lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sotto:headless");
        try { lock.acquire(KEEP_MS + 6000); } catch (Exception ignored) { }
      }
      sessionStartMs = System.currentTimeMillis();   // each new wake-up gets the full window again
      if (wv == null) {
        final WebView w = new WebView(app);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        w.addJavascriptInterface(new Bridge(app), "SottoNotify");
        w.setWebViewClient(new WebViewClient() {
          @Override
          public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            return serve(app, r);
          }
        });
        w.onResume();
        wv = w;
        w.loadUrl("https://localhost/");
      } else {
        try { wv.evaluateJavascript("window.sottoNotifDrain&&window.sottoNotifDrain()", null); } catch (Exception ignored) { }
      }
      if (stopper != null) H.removeCallbacks(stopper);
      stopper = SottoHeadless::stopNow;
      H.postDelayed(stopper, KEEP_MS);
    } catch (Throwable t) { stopNow(); }
  }

  /** Saves the app's data and tears the hidden page down (also called when the real app opens). */
  static void stopNow() {
    H.post(() -> {
      if (stopper != null) { H.removeCallbacks(stopper); stopper = null; }
      final WebView w = wv;
      wv = null;
      if (w != null) {
        try { w.evaluateJavascript("try{window.flushLocalStore&&flushLocalStore()}catch(e){}", null); } catch (Exception ignored) { }
        H.postDelayed(() -> { try { w.loadUrl("about:blank"); w.onPause(); w.destroy(); } catch (Exception ignored) { } }, 700);
      }
      try { if (lock != null && lock.isHeld()) lock.release(); } catch (Exception ignored) { }
    });
  }

  private static WebResourceResponse serve(Context app, WebResourceRequest r) {
    try {
      android.net.Uri u = r.getUrl();
      if (!"localhost".equals(u.getHost())) return null;
      String path = u.getPath();
      if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
      if (path.contains("..")) return null;
      InputStream in = app.getAssets().open("public" + path);
      String ext = MimeTypeMap.getFileExtensionFromUrl(path);
      String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
      if (mime == null) mime = path.endsWith(".js") || path.endsWith(".mjs") ? "application/javascript" : path.endsWith(".html") ? "text/html" : "application/octet-stream";
      Map<String, String> h = new HashMap<>();
      h.put("Cache-Control", "no-cache");
      return new WebResourceResponse(mime, "UTF-8", 200, "OK", h, in);
    } catch (Exception e) {
      return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new HashMap<>(), new java.io.ByteArrayInputStream(new byte[0]));
    }
  }

  /** The slice of window.SottoNotify the web app needs while it runs without a screen. */
  private static final class Bridge {
    private final Context c;
    Bridge(Context c) { this.c = c; }

    @JavascriptInterface public void showMessage(String json) {
      try { SottoNotifier.clearPush(c); SottoNotifier.showMessage(c, new JSONObject(json)); } catch (Exception ignored) { }
    }
    @JavascriptInterface public void showCall(String json) {
      try { SottoNotifier.showCall(c, new JSONObject(json)); } catch (Exception ignored) { }
    }
    @JavascriptInterface public void cancelCall(String room) { SottoNotifier.cancelCall(c, room); }
    @JavascriptInterface public void clearRoom(String room) { SottoNotifier.clearRoom(c, room); }
    @JavascriptInterface public boolean isForeground() { return false; }
    @JavascriptInterface public String fcmToken() { return SottoFcmService.token(c); }
    @JavascriptInterface public String drain() {
      synchronized (MainActivity.QUEUE_LOCK) {
        android.content.SharedPreferences sp = c.getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE);
        String q = sp.getString("queue", "[]");
        sp.edit().putString("queue", "[]").apply();
        return q;
      }
    }
    @JavascriptInterface public String status() { return "{}"; }
    @JavascriptInterface public void start() { }
    @JavascriptInterface public void requestAll() { }
    @JavascriptInterface public void requestNotifications() { }
    @JavascriptInterface public void requestBattery() { }
    @JavascriptInterface public void setBackground(String on) { }
    @JavascriptInterface public void setOutbox(String n) { try { SottoOutboxJob.update(c, Integer.parseInt(n.trim())); } catch (Exception ignored) { } }
    @JavascriptInterface public void keepAlive(String ms) { try { SottoHeadless.extend(Long.parseLong(ms.trim())); } catch (Exception ignored) { } }
    @JavascriptInterface public void openAppSettings() { }
    @JavascriptInterface public void openBatterySettings() { }
    @JavascriptInterface public void test() { }
  }
}
