package app.sotto.messenger;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.app.RemoteInput;
import org.json.JSONArray;
import org.json.JSONObject;

/** Builds every Sotto notification: message heads-ups (reply / mark as read), incoming calls, service. */
final class SottoNotifier {
  static final String CH_MSG = "sotto_messages_v1";
  static final String CH_CALL = "sotto_calls_v1";
  static final String CH_SVC = "sotto_service_v1";
  static final String PREFS = "sotto_notify";
  static final String ACT_REPLY = "app.sotto.messenger.REPLY";
  static final String ACT_READ = "app.sotto.messenger.READ";
  static final String ACT_DECLINE = "app.sotto.messenger.DECLINE";
  static final String KEY_REPLY = "sotto_reply_text";
  static final String X_ACTION = "sotto_action";
  static final String X_ROOM = "sotto_room";
  static final int SERVICE_ID = 4100;
  private static final int MAX_HISTORY = 8;
  private static Bitmap largeIcon;

  private SottoNotifier() { }

  static int idFor(String key) { return 5000 + (key.hashCode() & 0x3fff); }

  static void ensureChannels(Context c) {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm == null) return;

    NotificationChannel m = new NotificationChannel(CH_MSG, "Messages", NotificationManager.IMPORTANCE_HIGH);
    m.setDescription("New messages");
    m.enableVibration(true);
    m.enableLights(true);
    m.setShowBadge(true);
    m.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
    nm.createNotificationChannel(m);

    NotificationChannel call = new NotificationChannel(CH_CALL, "Calls", NotificationManager.IMPORTANCE_HIGH);
    call.setDescription("Incoming voice and video calls");
    AudioAttributes aa = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
    call.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), aa);
    call.enableVibration(true);
    call.setVibrationPattern(new long[] {0, 800, 600, 800, 600, 800});
    call.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
    nm.createNotificationChannel(call);

    NotificationChannel svc = new NotificationChannel(CH_SVC, "Background connection", NotificationManager.IMPORTANCE_LOW);
    svc.setDescription("Keeps Sotto connected so messages and calls arrive");
    svc.setShowBadge(false);
    nm.createNotificationChannel(svc);
  }

  // ───────── icons: the app's own logo ─────────
  static int smallIcon(Context c) {
    int id = c.getResources().getIdentifier("ic_stat_sotto", "drawable", c.getPackageName());
    if (id == 0) id = c.getApplicationInfo().icon;
    return id;
  }

  static synchronized Bitmap largeIcon(Context c) {
    if (largeIcon != null) return largeIcon;
    try {
      Drawable d = c.getPackageManager().getApplicationIcon(c.getPackageName());
      if (d instanceof BitmapDrawable && ((BitmapDrawable) d).getBitmap() != null) {
        largeIcon = ((BitmapDrawable) d).getBitmap();
      } else {
        int size = 192;
        Bitmap b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(b);
        d.setBounds(0, 0, size, size);
        d.draw(cv);
        largeIcon = b;
      }
    } catch (Throwable ignored) { }
    return largeIcon;
  }

  // ───────── intents ─────────
  private static PendingIntent openApp(Context c, String action, String room, int req) {
    Intent i = new Intent(c, MainActivity.class);
    i.setAction("app.sotto.messenger.OPEN." + action + "." + req);
    i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    i.putExtra(X_ACTION, action);
    i.putExtra(X_ROOM, room);
    return PendingIntent.getActivity(c, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
  }

  private static PendingIntent broadcast(Context c, String action, String room, int req, boolean mutable) {
    Intent i = new Intent(c, SottoActionReceiver.class);
    i.setAction(action);
    i.putExtra(X_ROOM, room);
    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (mutable) { if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE; }
    else flags |= PendingIntent.FLAG_IMMUTABLE;
    return PendingIntent.getBroadcast(c, req, i, flags);
  }

  // ───────── per-chat history, so the notification shows the conversation ─────────
  private static JSONArray loadHistory(Context c, String room) {
    try { return new JSONArray(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("h_" + room, "[]")); }
    catch (Exception e) { return new JSONArray(); }
  }

  private static void saveHistory(Context c, String room, JSONArray h) {
    JSONArray out = new JSONArray();
    for (int i = Math.max(0, h.length() - MAX_HISTORY); i < h.length(); i++) out.put(h.opt(i));
    c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("h_" + room, out.toString()).apply();
  }

  static void clearRoom(Context c, String room) {
    c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("h_" + room).apply();
    NotificationManagerCompat.from(c).cancel(idFor(room));
  }

  // ───────── message ─────────
  static void showMessage(Context c, JSONObject o) {
    try {
      String room = o.optString("roomId");
      if (room.isEmpty()) return;
      JSONArray h = loadHistory(c, room);
      JSONObject item = new JSONObject();
      item.put("who", o.optString("sender", "Participant"));
      item.put("text", o.optString("text", "New message"));
      item.put("ts", o.optLong("ts", System.currentTimeMillis()));
      h.put(item);
      saveHistory(c, room, h);
      post(c, room, o.optString("title", item.optString("who")), o.optBoolean("group", false), h, true);
    } catch (Exception ignored) { }
  }

  /** Called after a reply was sent: adds "You: ..." and re-posts quietly, which also ends the reply spinner. */
  static void showReplied(Context c, String room, String text, boolean sent) {
    try {
      JSONArray h = loadHistory(c, room);
      if (h.length() == 0) return;
      JSONObject item = new JSONObject();
      item.put("who", "");
      item.put("text", sent ? text : text + "  (will send when Sotto opens)");
      item.put("ts", System.currentTimeMillis());
      h.put(item);
      saveHistory(c, room, h);
      JSONObject first = h.optJSONObject(0);
      post(c, room, c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("t_" + room, "Sotto"),
          c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("g_" + room, false), h, false);
    } catch (Exception ignored) { }
  }

  private static void post(Context c, String room, String title, boolean group, JSONArray h, boolean alert) throws Exception {
    ensureChannels(c);
    SharedPreferences.Editor ed = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
    ed.putString("t_" + room, title).putBoolean("g_" + room, group).apply();

    Person me = new Person.Builder().setName("You").setKey("me").build();
    NotificationCompat.MessagingStyle style = new NotificationCompat.MessagingStyle(me);
    if (group) { style.setConversationTitle(title); style.setGroupConversation(true); }
    String last = "";
    for (int i = 0; i < h.length(); i++) {
      JSONObject it = h.getJSONObject(i);
      String who = it.optString("who", "");
      Person p = who.isEmpty() ? me : new Person.Builder().setName(who).setKey(who).build();
      style.addMessage(new NotificationCompat.MessagingStyle.Message(it.optString("text"), it.optLong("ts"), p));
      last = it.optString("text");
    }

    int id = idFor(room);
    RemoteInput ri = new RemoteInput.Builder(KEY_REPLY).setLabel("Reply").build();
    NotificationCompat.Action reply = new NotificationCompat.Action.Builder(smallIcon(c), "Reply", broadcast(c, ACT_REPLY, room, id + 1, true))
        .addRemoteInput(ri)
        .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
        .setShowsUserInterface(false)
        .setAllowGeneratedReplies(true)
        .build();
    NotificationCompat.Action read = new NotificationCompat.Action.Builder(smallIcon(c), "Mark as read", broadcast(c, ACT_READ, room, id + 2, false))
        .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
        .setShowsUserInterface(false)
        .build();

    Notification publicVersion = new NotificationCompat.Builder(c, CH_MSG)
        .setSmallIcon(smallIcon(c)).setLargeIcon(largeIcon(c)).setContentTitle("Sotto").setContentText("New message")
        .setColor(0xFF2B2B2B).build();

    NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_MSG)
        .setSmallIcon(smallIcon(c))
        .setLargeIcon(largeIcon(c))
        .setColor(0xFF2B2B2B)
        .setContentTitle(title)
        .setContentText(last)
        .setStyle(style)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(publicVersion)
        .setAutoCancel(true)
        .setOnlyAlertOnce(!alert)
        .setShowWhen(true)
        .setWhen(System.currentTimeMillis())
        .setContentIntent(openApp(c, "open", room, id))
        .addAction(reply)
        .addAction(read);
    try { NotificationManagerCompat.from(c).notify(id, b.build()); } catch (SecurityException ignored) { }
  }

  // ───────── incoming call ─────────
  static void showCall(Context c, JSONObject o) {
    try {
      ensureChannels(c);
      String room = o.optString("roomId");
      if (room.isEmpty()) return;
      String caller = o.optString("caller", "Someone");
      boolean video = "video".equals(o.optString("mode"));
      int id = idFor("call:" + room);
      PendingIntent accept = openApp(c, "call-accept", room, id + 1);
      PendingIntent full = openApp(c, "call-open", room, id + 2);
      NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_CALL)
          .setSmallIcon(smallIcon(c))
          .setLargeIcon(largeIcon(c))
          .setColor(0xFF2B2B2B)
          .setContentTitle(caller)
          .setContentText(video ? "Incoming video call" : "Incoming voice call")
          .setSubText(o.optString("room", ""))
          .setCategory(NotificationCompat.CATEGORY_CALL)
          .setPriority(NotificationCompat.PRIORITY_MAX)
          .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
          .setOngoing(true)
          .setAutoCancel(false)
          .setTimeoutAfter(45000)
          .setContentIntent(full)
          .setFullScreenIntent(full, true)
          .addAction(new NotificationCompat.Action.Builder(smallIcon(c), "Decline", broadcast(c, ACT_DECLINE, room, id + 3, false)).build())
          .addAction(new NotificationCompat.Action.Builder(smallIcon(c), "Answer", accept).build());
      if (Build.VERSION.SDK_INT < 26) {
        b.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), android.media.AudioManager.STREAM_RING);
        b.setVibrate(new long[] {0, 800, 600, 800, 600, 800});
      }
      Notification n = b.build();
      n.flags |= Notification.FLAG_INSISTENT; // keep ringing until answered, declined or timed out
      NotificationManagerCompat.from(c).notify(id, n);
    } catch (SecurityException ignored) { } catch (Exception ignored) { }
  }

  static final int PUSH_MSG_ID = 4200;

  /** Generic "new message" alert raised from a push when the web app is not running. */
  static void showPush(Context c, String room) {
    try {
      ensureChannels(c);
      NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_MSG)
          .setSmallIcon(smallIcon(c))
          .setLargeIcon(largeIcon(c))
          .setColor(0xFF2B2B2B)
          .setContentTitle("Sotto")
          .setContentText("New message")
          .setCategory(NotificationCompat.CATEGORY_MESSAGE)
          .setPriority(NotificationCompat.PRIORITY_HIGH)
          .setDefaults(NotificationCompat.DEFAULT_ALL)
          .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
          .setAutoCancel(true)
          .setContentIntent(openApp(c, "open", room == null ? "" : room, PUSH_MSG_ID + 1));
      NotificationManagerCompat.from(c).notify(PUSH_MSG_ID, b.build());
    } catch (SecurityException ignored) { } catch (Exception ignored) { }
  }

  static void clearPush(Context c) {
    try { NotificationManagerCompat.from(c).cancel(PUSH_MSG_ID); } catch (Exception ignored) { }
  }

  // "Delete account": forget notification history and queued sends, remove shown notifications, stop the background service.
  static void wipeAll(Context c) {
    try {
      SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
      SharedPreferences.Editor ed = sp.edit();
      for (String k : new java.util.ArrayList<String>(sp.getAll().keySet())) {
        if (k.startsWith("h_") || k.startsWith("t_") || k.startsWith("g_")) ed.remove(k);
      }
      ed.apply();
    } catch (Exception ignored) { }
    try { NotificationManagerCompat.from(c).cancelAll(); } catch (Exception ignored) { }
    try { SottoOutboxJob.update(c, 0); } catch (Exception ignored) { }
    try { SottoService.stop(c); } catch (Exception ignored) { }
  }

  static void cancelCall(Context c, String room) {
    NotificationManagerCompat.from(c).cancel(idFor("call:" + room));
  }

  // ───────── foreground service notification ─────────
  static Notification serviceNotification(Context c) {
    ensureChannels(c);
    return new NotificationCompat.Builder(c, CH_SVC)
        .setSmallIcon(smallIcon(c))
        .setColor(0xFF2B2B2B)
        .setContentTitle("Sotto is connected")
        .setContentText("Messages and calls can reach you")
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setOngoing(true)
        .setShowWhen(false)
        .setVisibility(NotificationCompat.VISIBILITY_SECRET)
        .setContentIntent(openApp(c, "open", "", 4101))
        .build();
  }

  static boolean backgroundEnabled(Context c) {
    return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("bg", true);
  }
}
