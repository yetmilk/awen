package app.errand;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Log;
import androidx.core.app.NotificationManagerCompat;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * “等你处理”通知上的“稍后提醒”：先收起这条，约 30 分钟后再弹一次（不精确闹钟，省电模式下系统可能推迟一些）。
 * 这期间你在别处处理掉了（服务器发 clear）或同一件事来了新推送，就不再提醒。
 */
public class SnoozeReceiver extends BroadcastReceiver {

    private static final String TAG = "ErrandPush";
    static final String ACTION_SNOOZE = "app.errand.SNOOZE";
    static final String ACTION_REMIND = "app.errand.REMIND";
    private static final String EXTRA_KEY = "key";
    private static final String EXTRA_MSG = "msg";
    static final long SNOOZE_MS = 30 * 60_000L;

    static PendingIntent snoozeIntent(Context c, PushService.Msg m) {
        Intent i = new Intent(c, SnoozeReceiver.class).setAction(ACTION_SNOOZE).putExtra(EXTRA_KEY, m.key()).putExtra(EXTRA_MSG, toJson(m));
        i.setData(Uri.parse("errand-snooze://" + Uri.encode(m.key())));
        return PendingIntent.getBroadcast(c, m.key().hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String key = intent.getStringExtra(EXTRA_KEY);
        if (key == null || key.isEmpty()) {
            return;
        }
        PushStore store = new PushStore(context);
        if (ACTION_SNOOZE.equals(intent.getAction())) {
            String msg = intent.getStringExtra(EXTRA_MSG);
            if (msg == null) {
                return;
            }
            NotificationManagerCompat.from(context).cancel(key, 0);
            store.snooze(key, msg);
            Intent remind = new Intent(context, SnoozeReceiver.class).setAction(ACTION_REMIND).putExtra(EXTRA_KEY, key);
            remind.setData(Uri.parse("errand-remind://" + Uri.encode(key)));
            PendingIntent pi = PendingIntent.getBroadcast(context, key.hashCode(), remind, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            try {
                AlarmManager am = context.getSystemService(AlarmManager.class);
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + SNOOZE_MS, pi);
            } catch (Exception e) {
                Log.w(TAG, "无法安排稍后提醒", e);
            }
        } else if (ACTION_REMIND.equals(intent.getAction())) {
            String msg = store.takeSnoozed(key);
            if (msg == null) {
                return; // 已经处理过 / 有了新推送
            }
            PushService.Msg m = fromJson(msg);
            if (m != null) {
                PushService.showMessage(context, m);
            }
        }
    }

    private static String toJson(PushService.Msg m) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", m.id);
            o.put("title", m.title);
            o.put("body", m.body);
            o.put("url", m.url);
            o.put("tag", m.tag);
            o.put("level", m.level);
            return o.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private static PushService.Msg fromJson(String s) {
        try {
            JSONObject o = new JSONObject(s);
            String title = o.optString("title", "Awen");
            return new PushService.Msg(
                o.optString("id", "") + "-r",
                title.startsWith("提醒：") ? title : "提醒：" + title,
                o.optString("body", ""),
                o.optString("url", ""),
                o.optString("tag", ""),
                o.optString("level", ""),
                new ArrayList<>(),
                0
            );
        } catch (Exception e) {
            return null;
        }
    }
}
