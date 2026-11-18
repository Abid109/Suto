package app.sotto.messenger;

import android.content.Context;
import android.content.SharedPreferences;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import org.json.JSONObject;

import java.util.Map;

/**
 * Firebase Cloud Messaging entry point. A push carries no message text (everything is end-to-end encrypted),
 * only a kind ("message" or "call") and the chat id. It wakes the app process when it was not running,
 * shows a quick generic alert, and runs the web app without a screen (SottoHeadless) which fetches the message from
 * the relay mailbox, decrypts it and replaces the alert with the real text and a Reply box.
 * If the app is already connected (open, or kept alive by the background service) the web app raises the
 * rich notification itself, so the push is ignored to avoid a double alert.
 */
public class SottoFcmService extends FirebaseMessagingService {
  static final String KEY_TOKEN = "fcm_token";

  static void saveToken(Context c, String token) {
    if (token == null || token.isEmpty()) return;
    c.getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE).edit().putString(KEY_TOKEN, token).apply();
  }

  static String token(Context c) {
    SharedPreferences sp = c.getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE);
    return sp.getString(KEY_TOKEN, "");
  }

  @Override
  public void onNewToken(String token) {
    saveToken(this, token);
  }

  @Override
  public void onMessageReceived(RemoteMessage msg) {
    try {
      if (MainActivity.foreground) return;
      if (SottoService.running && MainActivity.webAppAlive()) return;
      Map<String, String> d = msg.getData();
      String kind = d.get("kind");
      String room = d.get("room");
      if (room == null) room = "";
      if ("call".equals(kind)) {
        JSONObject o = new JSONObject();
        o.put("roomId", room.isEmpty() ? "incoming" : room);
        o.put("caller", "Sotto");
        o.put("mode", "video".equals(d.get("mode")) ? "video" : "audio");
        SottoNotifier.showCall(this, o);
      } else {
        SottoNotifier.showPush(this, room);
        SottoHeadless.run(this); // collect + decrypt the waiting message in the background and show its real text
      }
    } catch (Exception ignored) { }
  }
}
