package app.sotto.messenger;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * "Share to Sotto": other apps (Facebook, Instagram, gallery...) list Sotto in their share sheet, and recent chats
 * appear there as direct targets. Shared text goes to the page as-is; shared files are copied into the app's cache
 * and handed over in chunks (see readChunk), then the web app sends them encrypted like any attachment.
 */
final class SottoShare {
  static final String CATEGORY = "app.sotto.messenger.directshare";
  static final String ROOM_PREFIX = "room_";
  private static final long MAX_FILE = 200L * 1024 * 1024;
  private static String pending = null;

  private SottoShare() { }

  static synchronized void setPending(String json) { pending = json; }

  static synchronized String takePending() {
    String p = pending;
    pending = null;
    return p == null ? "" : p;
  }

  private static File shareDir(Context c) {
    File d = new File(c.getCacheDir(), "share");
    if (!d.exists()) d.mkdirs();
    return d;
  }

  /** Reads a chunk of a copied shared file as base64. Only files inside the share cache folder can be read. */
  static String readChunk(Context c, String path, long offset, int len) {
    try {
      File f = new File(path).getCanonicalFile();
      if (!f.getPath().startsWith(shareDir(c).getCanonicalPath() + File.separator)) return "";
      if (len <= 0 || len > 2 * 1024 * 1024) return "";
      try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
        raf.seek(offset);
        byte[] buf = new byte[len];
        int n = raf.read(buf);
        if (n <= 0) return "";
        return Base64.encodeToString(buf, 0, n, Base64.NO_WRAP);
      }
    } catch (Exception e) {
      return "";
    }
  }

  /** Returns true when the intent was a share (or a chat shortcut) and is being handled. */
  @SuppressWarnings("deprecation")
  static boolean handle(final MainActivity act, final Intent in) {
    if (in == null) return false;
    if ((in.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
    if (in.getBooleanExtra("sotto_share_done", false)) return false;
    final String action = in.getAction();
    String room = "";
    String sid = in.getStringExtra(Intent.EXTRA_SHORTCUT_ID);
    if (sid != null && sid.startsWith(ROOM_PREFIX)) room = sid.substring(ROOM_PREFIX.length());
    String viaShortcut = in.getStringExtra("sotto_room");
    if (viaShortcut != null && !viaShortcut.isEmpty()) room = viaShortcut;
    final String roomId = room;
    final boolean isSend = Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    if (!isSend && roomId.isEmpty()) return false;
    in.putExtra("sotto_share_done", true);

    final String text = in.getStringExtra(Intent.EXTRA_TEXT) == null ? "" : in.getStringExtra(Intent.EXTRA_TEXT);
    final String subject = in.getStringExtra(Intent.EXTRA_SUBJECT) == null ? "" : in.getStringExtra(Intent.EXTRA_SUBJECT);
    final List<Uri> uris = new ArrayList<>();
    try {
      if (Intent.ACTION_SEND.equals(action)) {
        Uri u = in.getParcelableExtra(Intent.EXTRA_STREAM);
        if (u != null) uris.add(u);
      } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
        ArrayList<Uri> l = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
        if (l != null) uris.addAll(l);
      }
      if (uris.isEmpty() && in.getClipData() != null) {
        for (int i = 0; i < in.getClipData().getItemCount(); i++) {
          Uri u = in.getClipData().getItemAt(i).getUri();
          if (u != null) uris.add(u);
        }
      }
    } catch (Exception ignored) { }
    final String mainType = in.getType() == null ? "" : in.getType();

    new Thread(() -> {
      try {
        JSONObject out = new JSONObject();
        out.put("room", roomId);
        out.put("text", text);
        out.put("subject", subject);
        JSONArray files = new JSONArray();
        File dir = shareDir(act);
        long now = System.currentTimeMillis();
        File[] old = dir.listFiles();
        if (old != null) for (File o : old) if (now - o.lastModified() > 24L * 3600 * 1000) o.delete();
        ContentResolver cr = act.getContentResolver();
        int i = 0;
        for (Uri u : uris) {
          if (i >= 10) break;
          String name = "shared";
          try (Cursor cur = cr.query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cur != null && cur.moveToFirst() && cur.getString(0) != null) name = cur.getString(0);
          } catch (Exception ignored) { }
          String mime = cr.getType(u);
          if (mime == null || mime.isEmpty()) mime = mainType.isEmpty() || mainType.endsWith("/*") ? "application/octet-stream" : mainType;
          String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
          File dst = new File(dir, now + "_" + i + "_" + safe);
          long total = 0;
          try (InputStream is = cr.openInputStream(u); FileOutputStream os = new FileOutputStream(dst)) {
            if (is == null) continue;
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) {
              total += n;
              if (total > MAX_FILE) break;
              os.write(buf, 0, n);
            }
          } catch (Exception e) {
            dst.delete();
            continue;
          }
          if (total > MAX_FILE) { dst.delete(); continue; }
          JSONObject f = new JSONObject();
          f.put("path", dst.getAbsolutePath());
          f.put("name", name);
          f.put("mime", mime);
          f.put("size", total);
          files.put(f);
          i++;
        }
        out.put("files", files);
        setPending(out.toString());
        act.runOnUiThread(() -> {
          try { act.getBridge().getWebView().evaluateJavascript("window.sottoShareCheck&&window.sottoShareCheck()", null); } catch (Exception ignored) { }
        });
      } catch (Exception ignored) { }
    }, "sotto-share").start();
    return true;
  }

  /** Publishes recent chats as sharing shortcuts so they show up as direct targets in other apps' share sheets. */
  static void publishTargets(Context c, String json) {
    try {
      JSONArray arr = new JSONArray(json);
      int max = Math.min(Math.min(arr.length(), 6), ShortcutManagerCompat.getMaxShortcutCountPerActivity(c));
      List<ShortcutInfoCompat> list = new ArrayList<>();
      Set<String> cats = new HashSet<>();
      cats.add(CATEGORY);
      for (int i = 0; i < max; i++) {
        JSONObject o = arr.getJSONObject(i);
        String id = o.getString("id");
        String title = o.optString("title", "Chat");
        if (title.length() > 40) title = title.substring(0, 40);
        Intent it = new Intent(c, MainActivity.class);
        it.setAction(Intent.ACTION_VIEW);
        it.putExtra("sotto_room", id);
        list.add(new ShortcutInfoCompat.Builder(c, ROOM_PREFIX + id)
            .setShortLabel(title)
            .setLongLabel(title)
            .setIntent(it)
            .setCategories(cats)
            .setLongLived(true)
            .setIcon(IconCompat.createWithBitmap(SottoNotifier.largeIcon(c)))
            .build());
      }
      ShortcutManagerCompat.setDynamicShortcuts(c, list);
    } catch (Exception ignored) { }
  }
}
