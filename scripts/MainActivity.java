package app.sotto.messenger;

import android.Manifest;
import android.app.KeyguardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.Signature;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanner;
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult;
import java.io.File;
import java.lang.ref.WeakReference;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

/**
 * Native glue for the unmodified web app in www/index.html:
 *  1. getUserMedia(): microphone (voice notes, calls) and camera (video calls, QR scan).
 *     Without a WebChromeClient permission handler the request is dropped silently.
 *  2. Downloads: the app saves key backups, photos, files and QR codes with
 *     <a download href="blob:..."> links. Android WebView ignores those, so a small script
 *     is injected after each page load that hands the bytes to Java, which writes the file
 *     to the Downloads folder.
 */
public class MainActivity extends BridgeActivity {
  private static final int REQ_MEDIA = 7001;
  private static final int REQ_NOTIF = 7002;
  // True only while the app screen is in front. The WebView's document.hidden is unreliable on Android.
  static volatile boolean foreground = false;
  static final Object QUEUE_LOCK = new Object();
  private static WeakReference<MainActivity> live = new WeakReference<>(null);
  static boolean webAppAlive() { return live.get() != null; }
  static void evalLive(final String js) {
    final MainActivity a = live.get();
    if (a == null) return;
    a.runOnUiThread(() -> { try { a.getBridge().getWebView().evaluateJavascript(js, null); } catch (Exception ignored) { } });
  }
  private PermissionRequest pending;
  private boolean bridgeChecked = false;
  private int lastKb = -1;

  // Chunked transfer state (one download at a time).
  private File tmpFile;
  private OutputStream tmpOut;

  private static final String DOWNLOAD_SHIM_JS =
      "(function(){"
    + "if(window.__sottoDownloadShim)return;window.__sottoDownloadShim=true;"
    + "var nativeClick=HTMLAnchorElement.prototype.click;"
    // SottoAndroid is looked up at click time, not install time, so a late bridge still works.
    + "function wants(a){return a&&a.hasAttribute&&a.hasAttribute('download')&&window.SottoAndroid&&/^(blob:|data:)/.test(a.href);}"
    + "function toB64(u8){var s='';for(var i=0;i<u8.length;i+=0x8000){s+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));}return btoa(s);}"
    + "function save(a){"
    +   "var name=a.getAttribute('download')||'download';"
    +   "var p=fetch(a.href);"                                   // start now: the app may revoke the URL right after click()
    +   "p.then(function(r){return r.blob();}).then(function(blob){return blob.arrayBuffer().then(function(buf){"
    +     "var u8=new Uint8Array(buf);var CH=393216;"
    +     "SottoAndroid.begin();"
    +     "for(var o=0;o<u8.length;o+=CH){SottoAndroid.chunk(toB64(u8.subarray(o,o+CH)));}"
    +     "SottoAndroid.end(name,blob.type||'application/octet-stream');"
    +   "});}).catch(function(e){try{SottoAndroid.fail(String(e));}catch(_){}});"
    + "}"
    + "HTMLAnchorElement.prototype.click=function(){if(wants(this)){save(this);return;}return nativeClick.call(this);};"
    + "document.addEventListener('click',function(e){var a=e.target&&e.target.closest?e.target.closest('a[download]'):null;if(wants(a)){e.preventDefault();save(a);}},true);"
    + "})();";

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);

    WebView webView = getBridge().getWebView();
    WebSettings settings = webView.getSettings();
    settings.setMediaPlaybackRequiresUserGesture(false); // let remote call audio autoplay

    // The app is an app, not a web page: no pinch zoom.
    settings.setSupportZoom(false);
    settings.setBuiltInZoomControls(false);
    settings.setDisplayZoomControls(false);

    webView.addJavascriptInterface(new DownloadBridge(), "SottoAndroid");
    webView.addJavascriptInterface(new UpdateBridge(), "SottoUpdate");
    webView.addJavascriptInterface(new NotifyBridge(), "SottoNotify");
    webView.addJavascriptInterface(new LinkBridge(), "SottoLink");
    webView.addJavascriptInterface(new AuthBridge(), "SottoAuth");
    webView.addJavascriptInterface(new ScanBridge(), "SottoScan");
    live = new WeakReference<>(this);
    com.getcapacitor.CapacitorWebView.imageHandler = (mime, bytes) -> {
      if (bytes == null || bytes.length == 0 || bytes.length > 12 * 1024 * 1024) return;
      final String b64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
      final String m = mime == null ? "image/png" : mime.replaceAll("[^a-z0-9/+.-]", "");
      evalLive("window.__sottoKbImage&&window.__sottoKbImage('" + m + "','" + b64 + "')");
    };
    try {
      com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t -> {
        if (t.isSuccessful()) SottoFcmService.saveToken(getApplicationContext(), t.getResult());
      });
    } catch (Throwable ignored) { } // Firebase not configured in this build: push stays off
    SottoNotifier.ensureChannels(this);
    SottoHeadless.stopNow();
    handleNotificationIntent(getIntent());
    SottoShare.handle(this, getIntent());

    // Some phones let the keyboard cover the WebView instead of resizing it, which hides the message
    // box. Tell the page how tall the keyboard is so it can shrink its own layout.
    final View decor = getWindow().getDecorView();
    decor.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
      WindowInsetsCompat in = ViewCompat.getRootWindowInsets(decor);
      if (in == null) return;
      int ime = in.getInsets(WindowInsetsCompat.Type.ime()).bottom;
      int nav = in.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom;
      int kb = Math.max(0, ime - nav);
      if (kb == lastKb) return;
      lastKb = kb;
      float d = getResources().getDisplayMetrics().density;
      getBridge().getWebView().evaluateJavascript("window.__sottoKb&&window.__sottoKb(" + Math.round(kb / d) + ")", null);
    });

    // Back button / gesture: let the web app step back (close sheet, leave chat, ...) first.
    // Only when it has nothing to close do we send the app to the background.
    getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
      @Override
      public void handleOnBackPressed() {
        getBridge().getWebView().evaluateJavascript(
            "(function(){try{return !!(window.sottoHandleBack&&window.sottoHandleBack());}catch(e){return false;}})()",
            value -> { if (!"true".equals(value)) moveTaskToBack(true); });
      }
    });

    webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
      @Override
      public void onPermissionRequest(final PermissionRequest request) {
        runOnUiThread(() -> handleWebPermission(request));
      }
    });

    getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
      @Override
      public void onPageFinished(WebView view, String url) {
        super.onPageFinished(view, url);
        view.evaluateJavascript(DOWNLOAD_SHIM_JS, null);
        // A JavaScript interface is only visible to pages loaded after it was registered. If the
        // very first page load beat it, reload once so downloads (photos, files, key backup) work.
        if (!bridgeChecked) {
          bridgeChecked = true;
          view.evaluateJavascript("typeof window.SottoAndroid", value -> {
            if (value != null && value.contains("undefined")) view.reload();
          });
        }
      }
    });
  }

  // ───────────────────────── camera / microphone ─────────────────────────
  private void handleWebPermission(PermissionRequest request) {
    List<String> needed = new ArrayList<>();
    for (String res : request.getResources()) {
      if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) needed.add(Manifest.permission.RECORD_AUDIO);
      if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) needed.add(Manifest.permission.CAMERA);
    }
    List<String> missing = new ArrayList<>();
    for (String p : needed) {
      if (ContextCompat.checkSelfPermission(this, p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
    }
    if (missing.isEmpty()) {
      request.grant(request.getResources());
      return;
    }
    if (pending != null) pending.deny();
    pending = request;
    ActivityCompat.requestPermissions(this, missing.toArray(new String[0]), REQ_MEDIA);
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    if (requestCode == REQ_NOTIF) { requestBatteryExemption(); return; }
    if (requestCode != REQ_MEDIA || pending == null) return;
    PermissionRequest request = pending;
    pending = null;

    List<String> allowed = new ArrayList<>();
    for (String res : request.getResources()) {
      String perm = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res) ? Manifest.permission.RECORD_AUDIO
          : PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res) ? Manifest.permission.CAMERA : null;
      if (perm == null || ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED) allowed.add(res);
    }
    if (allowed.isEmpty()) request.deny();
    else request.grant(allowed.toArray(new String[0]));
  }

  // ───────────────────────── notifications ─────────────────────────
  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    handleNotificationIntent(intent);
    SottoShare.handle(this, intent);
  }

  @Override
  public void onResume() {
    super.onResume();
    foreground = true;
    SottoHeadless.stopNow();
    SottoNotifier.clearPush(this);
  }

  @Override
  public void onPause() {
    foreground = false;
    super.onPause();
  }

  @Override
  public void onDestroy() {
    foreground = false;
    if (live.get() == this) live = new WeakReference<>(null);
    if (isFinishing()) SottoService.stop(this); // no web app left to keep alive
    super.onDestroy();
  }

  /** A tap on a notification (open chat, answer call) arrives as intent extras: queue it for the web app. */
  private void handleNotificationIntent(Intent intent) {
    if (intent == null) return;
    String action = intent.getStringExtra(SottoNotifier.X_ACTION);
    String room = intent.getStringExtra(SottoNotifier.X_ROOM);
    if (action == null) return;
    intent.removeExtra(SottoNotifier.X_ACTION);
    try {
      if (action.startsWith("call")) {
        // show over the lock screen and wake the display for an incoming call
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }
        if (room != null && !room.isEmpty()) SottoNotifier.cancelCall(this, room);
      }
      if ("call-open".equals(action)) return;
      JSONObject o = new JSONObject();
      o.put("action", action);
      o.put("roomId", room == null ? "" : room);
      enqueueAndDispatch(this, o);
    } catch (Exception ignored) { }
  }

  /** Stores an action for the web app and, if it is running, tells it to collect. True if the app is running. */
  static boolean enqueueAndDispatch(Context c, JSONObject action) {
    synchronized (QUEUE_LOCK) {
      android.content.SharedPreferences sp = c.getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE);
      JSONArray q;
      try { q = new JSONArray(sp.getString("queue", "[]")); } catch (Exception e) { q = new JSONArray(); }
      q.put(action);
      sp.edit().putString("queue", q.toString()).apply();
    }
    final MainActivity a = live.get();
    if (a == null) return false;
    a.runOnUiThread(() -> {
      try { a.getBridge().getWebView().evaluateJavascript("window.sottoNotifDrain&&window.sottoNotifDrain()", null); } catch (Exception ignored) { }
    });
    return true;
  }

  private void requestBatteryExemption() {
    runOnUiThread(() -> {
      try {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null && Build.VERSION.SDK_INT >= 23 && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
          Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()));
          startActivity(i);
        }
      } catch (Exception e) {
        try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) { }
      }
    });
  }

  private void requestNotificationPermission() {
    runOnUiThread(() -> {
      if (Build.VERSION.SDK_INT >= 33
          && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        ActivityCompat.requestPermissions(this, new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
      } else if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
        openAppNotificationSettings();
      }
    });
  }

  private void openAppNotificationSettings() {
    try {
      Intent i = Build.VERSION.SDK_INT >= 26
          ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
          : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
      startActivity(i);
    } catch (Exception ignored) { }
  }

  /** Exposed to the web app as window.SottoNotify. JavaScript calls arrive on a background thread. */
  // Phone lock gate: asks Android for the screen lock (PIN / pattern / password / fingerprint) before opening the profile.
  private static final int REQ_PHONE_LOCK = 7411;
  private static final int REQ_SCAN = 7412;
  private String pendingScanId = null;
  private String pendingAuthId = null;
  private class AuthBridge {
    @JavascriptInterface
    public boolean available() {
      try {
        KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isDeviceSecure();
      } catch (Exception e) { return false; }
    }
    @JavascriptInterface
    public void authenticate(final String id, final String title) {
      runOnUiThread(() -> {
        try {
          KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
          Intent i = km == null ? null : km.createConfirmDeviceCredentialIntent(title, "Use your phone lock to continue");
          if (i == null) { authDone(id, true); return; }
          pendingAuthId = id;
          startActivityForResult(i, REQ_PHONE_LOCK);
        } catch (Exception e) { authDone(id, true); }
      });
    }
  }

  // Google's document scanner (ML Kit): edge detection, crop, clean-up filters and PDF output. The web part falls back to the
  // built-in scanner when this is missing or fails (for example, a phone without Google Play services).
  private class ScanBridge {
    @JavascriptInterface
    public boolean available() { return true; }
    @JavascriptInterface
    public void start(final String id) {
      runOnUiThread(() -> {
        try {
          GmsDocumentScannerOptions options = new GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setPageLimit(20)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
            .build();
          GmsDocumentScanner scanner = GmsDocumentScanning.getClient(options);
          pendingScanId = id;
          scanner.getStartScanIntent(MainActivity.this)
            .addOnSuccessListener(sender -> {
              try { startIntentSenderForResult(sender, REQ_SCAN, null, 0, 0, 0); }
              catch (Exception e) { scanFail(id, "error"); }
            })
            .addOnFailureListener(e -> scanFail(id, "error"));
        } catch (Throwable t) { scanFail(id, "error"); }
      });
    }
  }
  private void scanFail(String id, String why) {
    pendingScanId = null;
    try { getBridge().getWebView().evaluateJavascript("window.__sottoScanErr&&window.__sottoScanErr(" + JSONObject.quote(id) + "," + JSONObject.quote(why) + ")", null); } catch (Exception ignored) { }
  }
  private void scanResult(final String id, final Intent data) {
    new Thread(() -> {
      try {
        GmsDocumentScanningResult res = GmsDocumentScanningResult.fromActivityResultIntent(data);
        if (res == null || res.getPdf() == null) { runOnUiThread(() -> scanFail(id, "error")); return; }
        InputStream in = getContentResolver().openInputStream(res.getPdf().getUri());
        if (in == null) { runOnUiThread(() -> scanFail(id, "error")); return; }
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) {
          bo.write(buf, 0, n);
          if (bo.size() > 40 * 1024 * 1024) { in.close(); runOnUiThread(() -> scanFail(id, "error")); return; }
        }
        in.close();
        final byte[] all = bo.toByteArray();
        final int SLICE = 384 * 1024;                     // a multiple of 3, so each slice is valid base64 on its own
        final int total = Math.max(1, (all.length + SLICE - 1) / SLICE);
        for (int i = 0; i < total; i++) {
          final int idx = i;
          final String b64 = Base64.encodeToString(all, i * SLICE, Math.min(SLICE, all.length - i * SLICE), Base64.NO_WRAP);
          runOnUiThread(() -> {
            try { getBridge().getWebView().evaluateJavascript("window.__sottoScanChunk&&window.__sottoScanChunk(" + JSONObject.quote(id) + "," + idx + "," + total + ",'" + b64 + "')", null); } catch (Exception ignored) { }
          });
        }
      } catch (Throwable t) { runOnUiThread(() -> scanFail(id, "error")); }
    }).start();
  }
  private void authDone(String id, boolean ok) {
    try { getBridge().getWebView().evaluateJavascript("window.__sottoAuthRes&&window.__sottoAuthRes(" + JSONObject.quote(id) + "," + ok + ")", null); } catch (Exception ignored) { }
  }
  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    super.onActivityResult(requestCode, resultCode, data);
    if (requestCode == REQ_SCAN && pendingScanId != null) {
      String sid = pendingScanId;
      pendingScanId = null;
      if (resultCode == RESULT_OK && data != null) scanResult(sid, data);
      else scanFail(sid, "cancel");
      return;
    }
    if (requestCode == REQ_PHONE_LOCK && pendingAuthId != null) {
      String id = pendingAuthId;
      pendingAuthId = null;
      authDone(id, resultCode == RESULT_OK);
    }
  }

  // Link previews: fetched natively (a WebView cannot read other sites because of CORS). Only the sender calls this,
  // so the people receiving a message never contact the linked site.
  private class LinkBridge {
    private String meta(String html, String key) {
      java.util.regex.Matcher m = java.util.regex.Pattern.compile(
        "<meta[^>]+(?:property|name)=[\"']" + key + "[\"'][^>]*content=[\"']([^\"']*)[\"']",
        java.util.regex.Pattern.CASE_INSENSITIVE).matcher(html);
      if (m.find()) return m.group(1);
      m = java.util.regex.Pattern.compile(
        "<meta[^>]+content=[\"']([^\"']*)[\"'][^>]*(?:property|name)=[\"']" + key + "[\"']",
        java.util.regex.Pattern.CASE_INSENSITIVE).matcher(html);
      return m.find() ? m.group(1) : "";
    }
    private String unescape(String s) {
      return s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&#x27;", "'").replace("&lt;", "<").replace("&gt;", ">").trim();
    }
    @JavascriptInterface
    public void preview(final String url, final String id) {
      new Thread(() -> {
        JSONObject out = new JSONObject();
        try {
          out.put("url", url);
          HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
          c.setConnectTimeout(4000);
          c.setReadTimeout(4000);
          c.setInstanceFollowRedirects(true);
          c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36");
          c.setRequestProperty("Accept", "text/html");
          String ct = c.getContentType();
          if (c.getResponseCode() < 400 && ct != null && ct.toLowerCase().contains("html")) {
            InputStream in = c.getInputStream();
            byte[] buf = new byte[65536];
            int n = 0, r;
            while (n < buf.length && (r = in.read(buf, n, buf.length - n)) > 0) n += r;
            in.close();
            String html = new String(buf, 0, n, "UTF-8");
            String title = meta(html, "og:title");
            if (title.isEmpty()) {
              java.util.regex.Matcher t = java.util.regex.Pattern.compile("<title[^>]*>([^<]*)</title>", java.util.regex.Pattern.CASE_INSENSITIVE).matcher(html);
              if (t.find()) title = t.group(1);
            }
            String desc = meta(html, "og:description");
            if (desc.isEmpty()) desc = meta(html, "description");
            String site = meta(html, "og:site_name");
            out.put("title", unescape(title));
            out.put("desc", unescape(desc));
            out.put("site", unescape(site));
          }
          c.disconnect();
        } catch (Exception ignored) { }
        final String js = "window.__sottoLinkRes&&window.__sottoLinkRes(" + JSONObject.quote(id) + "," + JSONObject.quote(out.toString()) + ")";
        runOnUiThread(() -> { try { getBridge().getWebView().evaluateJavascript(js, null); } catch (Exception ignored) { } });
      }).start();
    }
    @JavascriptInterface
    public void open(final String url) {
      runOnUiThread(() -> {
        try {
          Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
          i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
          startActivity(i);
        } catch (Exception ignored) { }
      });
    }
  }

  private class NotifyBridge {
    @JavascriptInterface
    public void showMessage(String json) {
      try { SottoNotifier.showMessage(MainActivity.this, new JSONObject(json)); } catch (Exception ignored) { }
    }

    @JavascriptInterface
    public void showCall(String json) {
      try { SottoNotifier.showCall(MainActivity.this, new JSONObject(json)); } catch (Exception ignored) { }
    }

    @JavascriptInterface
    public void cancelCall(String room) { SottoNotifier.cancelCall(MainActivity.this, room); }

    @JavascriptInterface
    public void clearRoom(String room) { SottoNotifier.clearRoom(MainActivity.this, room); }

    @JavascriptInterface
    public void wipeAll() { SottoNotifier.wipeAll(MainActivity.this); }

    @JavascriptInterface
    public boolean isForeground() { return foreground; }

    @JavascriptInterface
    public String takeShared() { return SottoShare.takePending(); }

    @JavascriptInterface
    public String readShared(String path, double offset, int len) { return SottoShare.readChunk(MainActivity.this, path, (long) offset, len); }

    @JavascriptInterface
    public void setShareTargets(String json) { SottoShare.publishTargets(MainActivity.this, json); }

    @JavascriptInterface
    public String fcmToken() { return SottoFcmService.token(MainActivity.this); }

    @JavascriptInterface
    public String drain() {
      synchronized (QUEUE_LOCK) {
        android.content.SharedPreferences sp = getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE);
        String q = sp.getString("queue", "[]");
        sp.edit().putString("queue", "[]").apply();
        return q;
      }
    }

    @JavascriptInterface
    public String status() {
      try {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        JSONObject o = new JSONObject();
        o.put("notif", NotificationManagerCompat.from(MainActivity.this).areNotificationsEnabled());
        o.put("battery", pm != null && Build.VERSION.SDK_INT >= 23 && pm.isIgnoringBatteryOptimizations(getPackageName()));
        o.put("background", SottoNotifier.backgroundEnabled(MainActivity.this));
        return o.toString();
      } catch (Exception e) { return "{}"; }
    }

    @JavascriptInterface
    public void start() { if (SottoNotifier.backgroundEnabled(MainActivity.this)) SottoService.start(MainActivity.this); }

    @JavascriptInterface
    public void setOutbox(String n) { try { SottoOutboxJob.update(MainActivity.this, Integer.parseInt(n.trim())); } catch (Exception ignored) { } }

    @JavascriptInterface
    public void setBackground(String on) {
      boolean enable = "1".equals(on);
      getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE).edit().putBoolean("bg", enable).apply();
      if (enable) SottoService.start(MainActivity.this); else SottoService.stop(MainActivity.this);
    }

    /** First run: ask for notifications, then (from the permission result) for the battery exemption. */
    @JavascriptInterface
    public void requestAll() {
      if (Build.VERSION.SDK_INT >= 33
          && ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        requestNotificationPermission();
      } else {
        requestBatteryExemption();
      }
    }

    @JavascriptInterface
    public void requestNotifications() { requestNotificationPermission(); }

    @JavascriptInterface
    public void requestBattery() { requestBatteryExemption(); }

    @JavascriptInterface
    public void openAppSettings() { runOnUiThread(() -> openAppNotificationSettings()); }

    @JavascriptInterface
    public void openBatterySettings() {
      runOnUiThread(() -> { try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) { } });
    }

    @JavascriptInterface
    public void test() {
      try {
        JSONObject o = new JSONObject();
        o.put("roomId", "__test__");
        o.put("sender", "Sotto");
        o.put("title", "Sotto");
        o.put("text", "Notifications are working. Try the Reply box.");
        o.put("ts", System.currentTimeMillis());
        SottoNotifier.showMessage(MainActivity.this, o);
      } catch (Exception ignored) { }
    }
  }

  // ───────────────────────── downloads ─────────────────────────
  private void toast(final String msg) {
    runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show());
  }

  private static String safeName(String name) {
    String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
    if (n.isEmpty() || n.equals(".") || n.equals("..")) n = "sotto-download";
    return n.length() > 120 ? n.substring(n.length() - 120) : n;
  }

  private void closeTmp() {
    try { if (tmpOut != null) tmpOut.close(); } catch (Exception ignored) { }
    tmpOut = null;
  }

  /** Called from JavaScript (a background thread), so no UI work here except toasts. */
  private class DownloadBridge {
    @JavascriptInterface
    public synchronized void begin() {
      try {
        closeTmp();
        tmpFile = File.createTempFile("sotto-dl", ".part", getCacheDir());
        tmpOut = new FileOutputStream(tmpFile);
      } catch (Exception e) {
        toast("Could not save file: " + e);
      }
    }

    @JavascriptInterface
    public synchronized void chunk(String base64) {
      try {
        if (tmpOut != null) tmpOut.write(Base64.decode(base64, Base64.DEFAULT));
      } catch (Exception e) {
        closeTmp();
        toast("Could not save file: " + e);
      }
    }

    @JavascriptInterface
    public synchronized void end(String filename, String mime) {
      String name = safeName(filename);
      try {
        if (tmpOut == null || tmpFile == null) throw new IllegalStateException("no data");
        tmpOut.flush();
        closeTmp();
        String where = copyToDownloads(tmpFile, name, mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
        toast("Saved to " + where + ": " + name);
      } catch (Exception e) {
        toast("Could not save " + name + ": " + e);
      } finally {
        if (tmpFile != null) tmpFile.delete();
        tmpFile = null;
      }
    }

    @JavascriptInterface
    public synchronized void fail(String reason) {
      closeTmp();
      if (tmpFile != null) tmpFile.delete();
      tmpFile = null;
      toast("Could not read file: " + reason);
    }
  }

  /** Android 10+: public Downloads folder through MediaStore. Older: the app's own Downloads folder. */
  private String copyToDownloads(File src, String name, String mime) throws Exception {
    OutputStream out;
    String where;
    Uri uri = null;
    ContentResolver resolver = getContentResolver();

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ContentValues values = new ContentValues();
      values.put(MediaStore.Downloads.DISPLAY_NAME, name);
      values.put(MediaStore.Downloads.MIME_TYPE, mime);
      values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
      values.put(MediaStore.Downloads.IS_PENDING, 1);
      uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
      if (uri == null) throw new IllegalStateException("insert failed");
      out = resolver.openOutputStream(uri);
      where = "Downloads";
    } else {
      File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
      if (dir == null) dir = getFilesDir();
      File dest = new File(dir, name);
      out = new FileOutputStream(dest);
      where = dest.getParent();
    }
    if (out == null) throw new IllegalStateException("no output stream");

    try (InputStream in = new FileInputStream(src); OutputStream o = out) {
      byte[] buf = new byte[64 * 1024];
      int n;
      while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
    }
    if (uri != null) {
      ContentValues done = new ContentValues();
      done.put(MediaStore.Downloads.IS_PENDING, 0);
      resolver.update(uri, done, null, null);
    }
    return where;
  }

  // ───────────────────────── in-app update ─────────────────────────
  // Where new builds are published, newest home first. The public releases repo keeps working when the source repo is
  // private; the source repo stays as a fallback for as long as it is public.
  private static final String[] UPDATE_REPOS = { "Abid109/Sotto-releases", "Abid109/Suto" };
  private static boolean isUpdateUrl(String url) {
    if (url == null) return false;
    for (String r : UPDATE_REPOS) if (url.startsWith("https://github.com/" + r + "/releases/download/")) return true;
    return false;
  }
  private volatile boolean updateBusy = false;

  private void emitUpdate(JSONObject o) {
    final String js = "window.__sottoUpd&&window.__sottoUpd(" + o.toString() + ")";
    runOnUiThread(() -> getBridge().getWebView().evaluateJavascript(js, null));
  }

  private void emitUpdate(String type, String msg, int pct) {
    try {
      JSONObject o = new JSONObject();
      o.put("type", type);
      if (msg != null) o.put("msg", msg);
      o.put("pct", pct);
      emitUpdate(o);
    } catch (Exception ignored) { }
  }

  private File updateFile() {
    File dir = new File(getCacheDir(), "updates");
    dir.mkdirs();
    return new File(dir, "sotto-update.apk");
  }

  private Set<String> signers(android.content.pm.SigningInfo si) {
    Set<String> out = new HashSet<>();
    if (si == null) return out;
    Signature[] arr = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
    if (arr != null) for (Signature sg : arr) out.add(sg.toCharsString());
    return out;
  }

  /** Called from JavaScript. Downloads happen on a worker thread; results arrive via window.__sottoUpd. */
  private class UpdateBridge {
    @JavascriptInterface
    public String info() {
      try {
        PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
        long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? pi.getLongVersionCode() : pi.versionCode;
        JSONObject o = new JSONObject();
        o.put("versionName", pi.versionName);
        o.put("versionCode", code);
        return o.toString();
      } catch (Exception e) {
        return "{}";
      }
    }

    /**
     * Looks up the newest build off the page's thread. GitHub's API refuses anonymous callers (HTTP 403)
     * once an IP address has used its small hourly allowance, which happens easily on mobile networks, so
     * when the API says no we read the public release page instead, which has no such limit.
     */
    @JavascriptInterface
    public void check() {
      new Thread(() -> {
        try {
          // Ask every repo and offer the newest build, so a mirror that stopped updating cannot hide a newer one.
          JSONObject best = null;
          for (String repo : UPDATE_REPOS) {
            int build = 0;
            String url = "https://github.com/" + repo + "/releases/download/latest/sotto-debug.apk";
            long size = 0;
            String changes = "";
            String body = fetchText("https://api.github.com/repos/" + repo + "/releases/tags/latest", "application/vnd.github+json");
            if (body != null) {
              JSONObject rel = new JSONObject(body);
              java.util.regex.Matcher m = java.util.regex.Pattern.compile("Build #(\\d+)").matcher(rel.optString("body"));
              if (m.find()) build = Integer.parseInt(m.group(1));
              java.util.regex.Matcher cm = java.util.regex.Pattern.compile("<!--SOTTO_CHANGES:(.*?)-->", java.util.regex.Pattern.DOTALL).matcher(rel.optString("body"));
              if (cm.find()) changes = cm.group(1);
              JSONArray assets = rel.optJSONArray("assets");
              for (int i = 0; assets != null && i < assets.length(); i++) {
                JSONObject as = assets.getJSONObject(i);
                if (as.optString("name").endsWith(".apk")) { url = as.optString("browser_download_url", url); size = as.optLong("size"); break; }
              }
            } else {
              String page = fetchText("https://github.com/" + repo + "/releases/tag/latest", "text/html");
              if (page != null) {
                java.util.regex.Matcher m = java.util.regex.Pattern.compile("Build #(\\d+)").matcher(page);
                if (m.find()) build = Integer.parseInt(m.group(1));
              }
            }
            if (build <= 0) continue;   // this repo has no readable release (private, missing or offline): try the next one
            if (best != null && build <= best.getInt("build")) continue;
            JSONObject o = new JSONObject();
            o.put("type", "latest");
            o.put("build", build);
            o.put("url", url);
            o.put("size", size);
            o.put("changes", changes);
            best = o;
          }
          if (best != null) { emitUpdate(best); return; }
          emitUpdate("checkerror", "Could not read the latest release from GitHub. Check your connection and try again.", 0);
        } catch (Exception e) {
          emitUpdate("checkerror", "Could not check for updates: " + e.getMessage(), 0);
        }
      }).start();
    }

    /** GET a URL as text, or null if the server did not answer 200. */
    private String fetchText(String address, String accept) {
      HttpURLConnection c = null;
      try {
        c = (HttpURLConnection) new URL(address).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("Accept", accept);
        c.setRequestProperty("User-Agent", "Sotto-Android-Updater");
        if (c.getResponseCode() != 200) return null;
        try (InputStream in = c.getInputStream()) {
          java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
          byte[] buf = new byte[16 * 1024];
          int n;
          while ((n = in.read(buf)) > 0 && bo.size() < 4 * 1024 * 1024) bo.write(buf, 0, n);
          return bo.toString("UTF-8");
        }
      } catch (Exception e) {
        return null;
      } finally {
        if (c != null) c.disconnect();
      }
    }

    @JavascriptInterface
    public void download(final String url) {
      if (!isUpdateUrl(url)) { emitUpdate("error", "Unexpected update address", 0); return; }
      if (updateBusy) return;
      updateBusy = true;
      new Thread(() -> {
        File out = updateFile();
        File part = new File(out.getParentFile(), "sotto-update.part");
        HttpURLConnection c = null;
        try {
          c = (HttpURLConnection) new URL(url).openConnection();
          c.setConnectTimeout(20000);
          c.setReadTimeout(30000);
          c.setInstanceFollowRedirects(true);
          if (c.getResponseCode() != 200) throw new IllegalStateException("Server answered " + c.getResponseCode());
          long total = c.getContentLengthLong();
          long done = 0;
          int last = -1;
          try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
              o.write(buf, 0, n);
              done += n;
              int pct = total > 0 ? (int) (done * 100 / total) : 0;
              if (pct != last) { last = pct; emitUpdate("progress", null, pct); }
            }
          }
          if (total > 0 && done != total) throw new IllegalStateException("Download was cut off");
          if (out.exists()) out.delete();
          if (!part.renameTo(out)) throw new IllegalStateException("Could not store the update");
          emitUpdate("ready", null, 100);
        } catch (Exception e) {
          part.delete();
          emitUpdate("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e), 0);
        } finally {
          if (c != null) c.disconnect();
          updateBusy = false;
        }
      }).start();
    }

    @JavascriptInterface
    public void install() {
      runOnUiThread(() -> {
        try {
          File apk = updateFile();
          if (!apk.exists()) { emitUpdate("error", "Update file is missing, download it again", 0); return; }
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            emitUpdate("needperm", "Allow Sotto to install updates, then tap Install again", 0);
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            return;
          }
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageInfo arch = getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
            PackageInfo cur = getPackageManager().getPackageInfo(getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
            if (arch == null || !getPackageName().equals(arch.packageName)) {
              apk.delete();
              emitUpdate("error", "The downloaded file is not a Sotto update", 0);
              return;
            }
            Set<String> a = signers(arch.signingInfo);
            Set<String> b = signers(cur.signingInfo);
            boolean same = false;
            for (String x : a) if (b.contains(x)) same = true;
            if (!same) {
              emitUpdate("sigmismatch", "This build is signed with a different key, so Android cannot update in place. Export your key backup, uninstall, install the new APK and import the backup.", 0);
              return;
            }
          }
          Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", apk);
          Intent i = new Intent(Intent.ACTION_VIEW);
          i.setDataAndType(uri, "application/vnd.android.package-archive");
          i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
          startActivity(i);
          emitUpdate("installing", null, 100);
        } catch (Exception e) {
          emitUpdate("error", String.valueOf(e), 0);
        }
      });
    }
  }
}
