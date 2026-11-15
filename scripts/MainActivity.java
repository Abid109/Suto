package app.sotto.messenger;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.ArrayList;
import java.util.List;

/**
 * Grants getUserMedia() (microphone for voice notes, camera + mic for calls) inside the
 * WebView. Without this handler the request is dropped silently. We first make sure the
 * Android runtime permissions are held, then grant the web permission.
 */
public class MainActivity extends BridgeActivity {
  private static final int REQ_MEDIA = 7001;
  private PermissionRequest pending;

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);

    WebSettings settings = getBridge().getWebView().getSettings();
    settings.setMediaPlaybackRequiresUserGesture(false); // let remote call audio autoplay

    getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
      @Override
      public void onPermissionRequest(final PermissionRequest request) {
        runOnUiThread(() -> handleWebPermission(request));
      }
    });
  }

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
}
