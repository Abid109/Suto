package app.sotto.messenger;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.Signature;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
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
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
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
  private static final String UPDATE_URL_PREFIX = "https://github.com/Abid109/Suto/releases/download/";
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

    @JavascriptInterface
    public void download(final String url) {
      if (url == null || !url.startsWith(UPDATE_URL_PREFIX)) { emitUpdate("error", "Unexpected update address", 0); return; }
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
