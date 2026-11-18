package app.sotto.messenger;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

/**
 * Sends waiting messages even when the app is closed, like other messengers do.
 * The web app tells us how many messages are waiting in its outbox. While that number is above zero a job is
 * scheduled that Android runs as soon as the phone has internet, even if Sotto was swiped away. The job runs the
 * web app without a screen (SottoHeadless) for a short while so it can connect and send, then checks again.
 */
public class SottoOutboxJob extends JobService {
  static final int JOB_ID = 4242;
  private static final String KEY = "outbox_n";
  private static final long RETRY_MS = 60_000;

  /** Called by the web app whenever the number of waiting messages changes. */
  static void update(Context c, int n) {
    SharedPreferences sp = c.getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE);
    sp.edit().putInt(KEY, n).apply();
    if (n <= 0) {
      cancel(c);
    } else {
      try {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js != null && js.getPendingJob(JOB_ID) == null) schedule(c, 0);
      } catch (Exception ignored) { }
    }
  }

  static int waiting(Context c) {
    return c.getSharedPreferences(SottoNotifier.PREFS, Context.MODE_PRIVATE).getInt(KEY, 0);
  }

  static void schedule(Context c, long delayMs) {
    try {
      JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
      if (js == null) return;
      JobInfo.Builder b = new JobInfo.Builder(JOB_ID, new ComponentName(c, SottoOutboxJob.class))
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
      if (delayMs > 0) b.setMinimumLatency(delayMs);
      js.schedule(b.build());
    } catch (Exception ignored) { }
  }

  static void cancel(Context c) {
    try {
      JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
      if (js != null) js.cancel(JOB_ID);
    } catch (Exception ignored) { }
  }

  @Override
  public boolean onStartJob(JobParameters params) {
    try {
      if (waiting(this) <= 0) return false;
      if (!SottoHeadless.run(this)) {
        // The app is open (or at least alive): ask it to push the queue out now.
        MainActivity.evalLive("window.sottoOutboxFlush&&window.sottoOutboxFlush()");
      }
      schedule(this, RETRY_MS);   // check again; it cancels itself as soon as the queue is empty
    } catch (Exception ignored) { }
    return false;
  }

  @Override
  public boolean onStopJob(JobParameters params) {
    return false;
  }
}
