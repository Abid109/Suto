package app.sotto.messenger;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import androidx.core.app.RemoteInput;
import org.json.JSONObject;

/** Handles Reply, Mark as read and Decline taps from the notification shade without opening the app. */
public class SottoActionReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    String act = intent.getAction();
    String room = intent.getStringExtra(SottoNotifier.X_ROOM);
    if (act == null || room == null) return;
    try {
      JSONObject o = new JSONObject();
      o.put("roomId", room);
      if (SottoNotifier.ACT_REPLY.equals(act)) {
        Bundle in = RemoteInput.getResultsFromIntent(intent);
        CharSequence t = in == null ? null : in.getCharSequence(SottoNotifier.KEY_REPLY);
        if (t == null || t.toString().trim().isEmpty()) return;
        String text = t.toString().trim();
        o.put("action", "reply");
        o.put("text", text);
        boolean delivered = MainActivity.enqueueAndDispatch(context, o) || SottoHeadless.run(context);
        SottoNotifier.showReplied(context, room, text, delivered);
      } else if (SottoNotifier.ACT_READ.equals(act)) {
        o.put("action", "read");
        if (!MainActivity.enqueueAndDispatch(context, o)) SottoHeadless.run(context);
        SottoNotifier.clearRoom(context, room);
      } else if (SottoNotifier.ACT_DECLINE.equals(act)) {
        o.put("action", "call-decline");
        if (!MainActivity.enqueueAndDispatch(context, o)) SottoHeadless.run(context);
        SottoNotifier.cancelCall(context, room);
      }
    } catch (Exception ignored) { }
  }
}
