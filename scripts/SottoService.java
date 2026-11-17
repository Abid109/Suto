package app.sotto.messenger;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Foreground service. Its only job is to keep the app process (and so the web app's relay connection)
 * alive while the app is in the background, so messages and calls can raise notifications.
 */
public class SottoService extends Service {
  static volatile boolean running = false;

  static void start(Context c) {
    try {
      Intent i = new Intent(c, SottoService.class);
      if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    } catch (Exception ignored) { }
  }

  static void stop(Context c) {
    try { c.stopService(new Intent(c, SottoService.class)); } catch (Exception ignored) { }
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(SottoNotifier.SERVICE_ID, SottoNotifier.serviceNotification(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
      } else {
        startForeground(SottoNotifier.SERVICE_ID, SottoNotifier.serviceNotification(this));
      }
    } catch (Exception e) {
      stopSelf();
      return START_NOT_STICKY;
    }
    running = true;
    return START_STICKY;
  }

  @Override
  public void onDestroy() {
    running = false;
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent intent) { return null; }
}
