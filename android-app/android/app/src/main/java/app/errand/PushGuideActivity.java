package app.errand;

import android.Manifest;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.format.DateUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.Locale;

/**
 * “消息提醒设置”：一页体检清单。能查的直接显示红 / 绿，系统查不到的（小米悬浮开关、自启动、锁定后台）标黄“去看看”，
 * 每项按钮直接跳到对应的系统设置页（小米 / HyperOS 优先用它自己的页面，其他手机走通用设置）。底部能发一条测试通知。
 */
public class PushGuideActivity extends AppCompatActivity {

    static void open(Context context) {
        Intent i = new Intent(context, PushGuideActivity.class);
        if (!(context instanceof android.app.Activity)) {
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        context.startActivity(i);
    }

    // ---------- 状态检查（ErrandBridge.getPushStatus 也用） ----------

    static boolean notificationsAllowed(Context c) {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) {
            return false;
        }
        NotificationChannel ch = c.getSystemService(NotificationManager.class).getNotificationChannel(PushService.CHANNEL_ASK);
        return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    /** “等你处理”这一类能不能弹横幅、上锁屏（系统查得到的部分；小米的“悬浮通知”开关不一定反映在这里） */
    static boolean askCanAlert(Context c) {
        NotificationChannel ch = c.getSystemService(NotificationManager.class).getNotificationChannel(PushService.CHANNEL_ASK);
        if (ch == null) {
            return true;
        }
        return ch.getImportance() >= NotificationManager.IMPORTANCE_HIGH && ch.getLockscreenVisibility() != Notification.VISIBILITY_SECRET;
    }

    static boolean batteryUnrestricted(Context c) {
        PowerManager pm = c.getSystemService(PowerManager.class);
        return pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName());
    }

    static boolean isXiaomi() {
        String m = (Build.MANUFACTURER + " " + Build.BRAND).toLowerCase(Locale.ROOT);
        return m.contains("xiaomi") || m.contains("redmi") || m.contains("poco");
    }

    // ---------- 界面 ----------

    private static final int OK = 0;
    private static final int BAD = 1;
    private static final int UNKNOWN = 2;

    /** 查不到的项，点过“去看看”就记一下，显示“看过了” */
    private SharedPreferences seen;
    private ActivityResultLauncher<String> permissionLauncher;
    private LinearLayout list;
    private int textColor;
    private int mutedColor;
    private int accent;
    private int good;
    private int bad;
    private int warn;
    private int cardBg;
    private int chipBg;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        PushService.ensureChannels(this);
        seen = getSharedPreferences("errand_guide", MODE_PRIVATE);
        permissionLauncher = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> refresh());

        boolean night =
            (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES;
        textColor = night ? 0xFFEEF0E7 : 0xFF1C2722;
        mutedColor = night ? 0xFF96A39A : 0xFF6E7972;
        accent = night ? 0xFF2F6B57 : 0xFF2F5D4D;
        good = night ? 0xFF3F8A6C : 0xFF2F6B57;
        bad = night ? 0xFFC85A48 : 0xFFB3412E;
        warn = night ? 0xFFB08A2E : 0xFFC9A43A;
        cardBg = night ? 0xFF16201C : 0xFFFFFDF8;
        chipBg = night ? 0xFF24332D : 0xFFE7EFEA;

        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(16);
        list.setPadding(pad, pad, pad, pad);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(ContextCompat.getColor(this, R.color.errand_ground));
        scroll.addView(list);
        ViewCompat.setOnApplyWindowInsetsListener(scroll, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        setContentView(scroll);
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    /** 每次回到这页按最新状态重画 */
    private void refresh() {
        list.removeAllViews();
        boolean xiaomi = isXiaomi();

        TextView title = text("消息提醒设置", 22, textColor);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        list.addView(title);

        // 先算各项状态
        boolean notif = notificationsAllowed(this);
        boolean canAlert = askCanAlert(this);
        int alertState = !notif ? BAD : !canAlert ? BAD : xiaomi ? (seen("alert") ? OK : UNKNOWN) : OK;
        boolean battery = batteryUnrestricted(this);
        int batteryState = !battery ? BAD : xiaomi ? (seen("power") ? OK : UNKNOWN) : OK;
        int autoState = seen("auto") ? OK : UNKNOWN;
        int lockState = seen("lock") ? OK : UNKNOWN;

        int[] all = { notif ? OK : BAD, alertState, batteryState, autoState, lockState };
        int nBad = 0;
        int nUnknown = 0;
        for (int s : all) {
            if (s == BAD) {
                nBad++;
            } else if (s == UNKNOWN) {
                nUnknown++;
            }
        }
        list.addView(summary(nBad, nUnknown), margins(0, dp(12), 0, dp(4)));

        list.addView(group("能不能弹出来"));
        list.addView(row(notif ? OK : BAD, "允许通知", notif ? "已开启" : "关着，消息来了什么都不会出现", notif ? null : "去开启", v -> openNotifications()));
        String alertSub;
        if (!notif) {
            alertSub = "先把上面的通知打开";
        } else if (!canAlert) {
            alertSub = "横幅或锁屏被关了，要你处理的事只会悄悄进通知栏";
        } else if (alertState == UNKNOWN) {
            alertSub = "小米查不到这两个开关：进去把“悬浮通知”“锁屏通知”打开";
        } else {
            alertSub = xiaomi ? "看过了。要你拍板的事会响铃、弹横幅、上锁屏" : "已打开，要你拍板的事会响铃、弹横幅、上锁屏";
        }
        list.addView(
            row(alertState, "“等你处理”横幅 + 锁屏", alertSub, alertState == OK ? "再看看" : "去设置", v -> {
                markSeen("alert");
                openAskChannel();
            })
        );

        list.addView(group("后台会不会被断"));
        String batterySub = !battery
            ? "还受省电限制，锁屏一会儿连接就会被断"
            : batteryState == UNKNOWN ? "小米还有一层“省电策略”，进去选“无限制”" : "不受省电限制";
        list.addView(
            row(batteryState, "省电策略：无限制", batterySub, batteryState == OK ? "再看看" : "去设置", v -> {
                if (!battery) {
                    openBatteryOptimization();
                } else {
                    markSeen("power");
                    openXiaomiPowerKeeper();
                }
            })
        );
        list.addView(
            row(
                autoState,
                "自启动",
                autoState == OK ? "看过了" : "系统查不到，去看一眼：找到 Awen 打开开关（手机重启后能自己恢复连接）",
                autoState == OK ? "再看看" : "去看看",
                v -> {
                    markSeen("auto");
                    openAutoStart();
                }
            )
        );
        list.addView(
            row(lockState, "在最近任务里锁住 Awen", lockState == OK ? "看过了" : "一键清理时不会把它关掉", "怎么锁", v -> {
                markSeen("lock");
                new AlertDialog.Builder(this)
                    .setTitle("在最近任务里锁住 Awen")
                    .setMessage(
                        xiaomi
                            ? "打开最近任务（多任务）界面，长按 Awen 的卡片（或往下拉），点小锁图标。"
                            : "打开最近任务界面，长按 Awen 的卡片，选“锁定”（不同手机叫法不同，部分手机没有）。"
                    )
                    .setPositiveButton("知道了", (d, w) -> refresh())
                    .show();
            })
        );

        // 测试 + 连接状态
        Button test = button("发一条测试通知", v -> {
            if (PushService.requestTest()) {
                Toast.makeText(this, "已请服务器发一条，锁屏看看能不能看到", Toast.LENGTH_LONG).show();
            } else {
                Toast.makeText(this, "还没连上服务器，稍等一下再试", Toast.LENGTH_LONG).show();
            }
        });
        list.addView(test, margins(0, dp(18), 0, 0));
        list.addView(text(connectionText(), 13, mutedColor), margins(dp(2), dp(10), 0, 0));
        Button done = button("完成", v -> finish());
        GradientDrawable ghost = new GradientDrawable();
        ghost.setColor(chipBg);
        ghost.setCornerRadius(dp(10));
        done.setBackground(ghost);
        done.setTextColor(accent);
        list.addView(done, margins(0, dp(14), 0, 0));
    }

    private String connectionText() {
        PushStore store = new PushStore(this);
        String conn;
        if (store.token() == null) {
            conn = "推送还没开启：在 Awen 的“设置 → 通知”里打开 App 推送";
        } else if (store.authFailed()) {
            conn = "推送登录已失效：在 Awen 的“设置 → 通知”里重新开启";
        } else {
            conn = PushService.connected ? "连接：已连接" : PushService.running ? "连接：连接中…" : "连接：没在运行";
        }
        long at = store.lastPushAt();
        String last = at > 0
            ? "上次收到推送：" + DateUtils.formatDateTime(this, at, DateUtils.FORMAT_SHOW_TIME | DateUtils.FORMAT_SHOW_DATE | DateUtils.FORMAT_NO_YEAR) +
              "（" + DateUtils.getRelativeTimeSpanString(at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS) + "）"
            : "还没收到过推送";
        return last + " · " + conn;
    }

    private boolean seen(String k) {
        return seen.getBoolean("seen_" + k, false);
    }

    private void markSeen(String k) {
        seen.edit().putBoolean("seen_" + k, true).apply();
    }

    private void openAskChannel() {
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            openNotifications();
            return;
        }
        Intent i = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
            .putExtra(Settings.EXTRA_CHANNEL_ID, PushService.CHANNEL_ASK);
        if (!tryStart(i)) {
            openNotifications();
        }
    }

    // ---------- 跳转 ----------

    private void openNotifications() {
        if (
            Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !getSharedPreferences("errand_guide", MODE_PRIVATE).getBoolean("asked_notif", false)
        ) {
            // 系统权限框只能弹有限次，之后只能去设置页
            getSharedPreferences("errand_guide", MODE_PRIVATE).edit().putBoolean("asked_notif", true).apply();
            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
            return;
        }
        Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
        if (!tryStart(i)) {
            openAppDetails();
        }
    }

    private void openAutoStart() {
        Intent[] candidates = new Intent[] {
            // 小米 MIUI / HyperOS
            component("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            component("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartDetailManagementActivity")
                .putExtra("package_name", getPackageName())
                .putExtra("package_label", "Awen"),
            // 华为 / 荣耀
            component("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            component("com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            // OPPO / 一加 / realme
            component("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
            component("com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity"),
            // vivo / iQOO
            component("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
            component("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"),
        };
        for (Intent i : candidates) {
            if (tryStart(i)) {
                return;
            }
        }
        openAppDetails();
    }

    private void openBatteryOptimization() {
        if (!batteryUnrestricted(this)) {
            Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()));
            if (tryStart(ask)) {
                return;
            }
        }
        if (isXiaomi() && openXiaomiPowerKeeperQuietly()) {
            return;
        }
        if (tryStart(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))) {
            return;
        }
        openAppDetails();
    }

    private void openXiaomiPowerKeeper() {
        if (!openXiaomiPowerKeeperQuietly()) {
            openAppDetails();
        }
    }

    private boolean openXiaomiPowerKeeperQuietly() {
        Intent pk = component("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity")
            .putExtra("package_name", getPackageName())
            .putExtra("package_label", "Awen");
        return tryStart(pk);
    }

    private void openAppDetails() {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
        tryStart(i);
    }

    private static Intent component(String pkg, String cls) {
        return new Intent().setComponent(new ComponentName(pkg, cls));
    }

    private boolean tryStart(Intent i) {
        try {
            startActivity(i);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    // ---------- 小工具 ----------

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private LinearLayout.LayoutParams margins(int l, int t, int r, int b) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        lp.setMargins(l, t, r, b);
        return lp;
    }

    private TextView text(String s, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.2f);
        return t;
    }

    private Button button(String label, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(0xFFFFFFFF);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(accent);
        bg.setCornerRadius(dp(10));
        b.setBackground(bg);
        b.setOnClickListener(onClick);
        return b;
    }

    private View summary(int nBad, int nUnknown) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(14), dp(12), dp(14), dp(12));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(nBad > 0 ? bad : nUnknown > 0 ? warn : good);
        bg.setCornerRadius(dp(14));
        c.setBackground(bg);
        TextView big = text(
            nBad > 0 ? "还差 " + nBad + " 项，可能漏消息" : nUnknown > 0 ? "还有 " + nUnknown + " 项系统查不到，去看一眼" : "都设好了，不会漏消息",
            16,
            0xFFFFFFFF
        );
        big.setTypeface(Typeface.DEFAULT_BOLD);
        c.addView(big);
        c.addView(
            text(isXiaomi() ? "小米 / 红米默认会关掉横幅、锁屏，还会在后台断开连接" : "很多手机默认会在后台断开连接、关掉横幅", 12, 0xEEFFFFFF),
            margins(0, dp(2), 0, 0)
        );
        return c;
    }

    private TextView group(String s) {
        TextView t = text(s, 12, mutedColor);
        t.setPadding(dp(4), dp(14), 0, dp(2));
        return t;
    }

    private View row(int state, String title, String sub, String action, View.OnClickListener onClick) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(dp(12), dp(11), dp(12), dp(11));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(cardBg);
        bg.setCornerRadius(dp(12));
        r.setBackground(bg);

        TextView dot = text(state == OK ? "✓" : state == BAD ? "!" : "?", 13, 0xFFFFFFFF);
        dot.setGravity(Gravity.CENTER);
        dot.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable db = new GradientDrawable();
        db.setShape(GradientDrawable.OVAL);
        db.setColor(state == OK ? good : state == BAD ? bad : warn);
        dot.setBackground(db);
        r.addView(dot, new LinearLayout.LayoutParams(dp(22), dp(22)));

        LinearLayout tx = new LinearLayout(this);
        tx.setOrientation(LinearLayout.VERTICAL);
        TextView t = text(title, 15, textColor);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        tx.addView(t);
        tx.addView(text(sub, 12, mutedColor));
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        tlp.setMargins(dp(10), 0, dp(8), 0);
        r.addView(tx, tlp);

        if (action != null) {
            TextView b = text(action, 13, accent);
            b.setTypeface(Typeface.DEFAULT_BOLD);
            b.setPadding(dp(11), dp(6), dp(11), dp(6));
            GradientDrawable cb = new GradientDrawable();
            cb.setColor(chipBg);
            cb.setCornerRadius(dp(14));
            b.setBackground(cb);
            b.setOnClickListener(onClick);
            r.addView(b);
        }
        LinearLayout.LayoutParams lp = margins(0, dp(6), 0, 0);
        r.setLayoutParams(lp);
        return r;
    }
}
