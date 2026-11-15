package app.sotto.messenger;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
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

    webView.addJavascriptInterface(new DownloadBridge(), "SottoAndroid");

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
}
