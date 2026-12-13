package app.errand;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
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
 * “让 Errand 在后台收消息”的设置引导：通知权限、自启动、省电策略、锁定后台。
 * 每一步一个按钮直接跳到对应的系统设置页（小米 / HyperOS 优先用它自己的页面，其他手机走通用设置）。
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
        NotificationChannel ch = c.getSystemService(NotificationManager.class).getNotificationChannel(PushService.CHANNEL_MESSAGES);
        return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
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

    private ActivityResultLauncher<String> permissionLauncher;
    private TextView notifState;
    private TextView batteryState;
    private TextView serviceState;
    private int textColor;
    private int mutedColor;
    private int accent;
    private int good;
    private int bad;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        PushService.ensureChannels(this);
        permissionLauncher = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> refresh());

        boolean night =
            (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES;
        textColor = night ? 0xFFEEF0E7 : 0xFF1C2722;
        mutedColor = night ? 0xFF96A39A : 0xFF6E7972;
        accent = night ? 0xFF2F6B57 : 0xFF2F5D4D;
        good = night ? 0xFF82C6A8 : 0xFF2F6B57;
        bad = night ? 0xFFF08A78 : 0xFFB3412E;

        LinearLayout list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        list.setPadding(pad, pad, pad, pad);

        TextView title = text("让阿稳在后台收消息", 22, textColor);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        list.addView(title);
        TextView intro = text(
            "阿稳靠一条常驻连接收消息。" +
            (isXiaomi() ? "小米 / HyperOS 默认会在后台断开它，" : "很多手机默认会在后台断开它，") +
            "按下面几步设置一次即可。设置完回到这里会自动刷新状态。",
            15,
            mutedColor
        );
        list.addView(intro, margins(0, dp(8), 0, dp(8)));
        serviceState = text("", 14, mutedColor);
        list.addView(serviceState, margins(0, 0, 0, dp(8)));

        // 1. 通知
        notifState = text("", 14, mutedColor);
        list.addView(card("1. 允许通知", "不允许的话，消息来了也不会弹出。", notifState, button("去开启通知", v -> openNotifications())));

        // 2. 自启动
        list.addView(
            card(
                "2. 允许自启动",
                isXiaomi()
                    ? "在“自启动管理”里找到阿稳，打开开关。手机重启后才能自动恢复连接。"
                    : "部分手机（华为、OPPO、vivo 等）有“自启动 / 后台启动”开关，找到阿稳打开。没有这个设置的手机可以跳过。",
                null,
                button("打开自启动设置", v -> openAutoStart())
            )
        );

        // 3. 省电
        batteryState = text("", 14, mutedColor);
        LinearLayout batteryButtons = new LinearLayout(this);
        batteryButtons.setOrientation(LinearLayout.VERTICAL);
        batteryButtons.addView(button("设为不限制省电", v -> openBatteryOptimization()));
        if (isXiaomi()) {
            batteryButtons.addView(button("打开小米省电策略", v -> openXiaomiPowerKeeper()), margins(0, dp(8), 0, 0));
        }
        list.addView(
            card(
                "3. 省电策略：无限制",
                isXiaomi()
                    ? "先点上面的按钮允许“不限制”；再在“省电策略”里选“无限制”。"
                    : "在弹出的对话框里选“允许”，或在电池设置里把阿稳设为“不限制 / 不优化”。",
                batteryState,
                batteryButtons
            )
        );

        // 4. 锁定后台
        list.addView(
            card(
                "4. 在多任务里锁定阿稳",
                isXiaomi()
                    ? "打开最近任务（多任务）界面，长按阿稳的卡片（或下拉），点小锁图标。这样一键清理时不会把它关掉。"
                    : "打开最近任务界面，长按阿稳的卡片，选“锁定”（不同手机叫法不同，部分手机没有）。",
                null,
                null
            )
        );

        Button done = button("完成", v -> finish());
        list.addView(done, margins(0, dp(16), 0, 0));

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

    private void refresh() {
        boolean n = notificationsAllowed(this);
        notifState.setText(n ? "✓ 已允许" : "✗ 还没允许");
        notifState.setTextColor(n ? good : bad);
        boolean b = batteryUnrestricted(this);
        batteryState.setText(b ? "✓ 已不受省电限制" : "✗ 仍受省电限制");
        batteryState.setTextColor(b ? good : bad);
        PushStore store = new PushStore(this);
        if (store.token() == null) {
            serviceState.setText("推送还没在阿稳网页里开启。");
        } else if (store.authFailed()) {
            serviceState.setText("推送登录已失效，请在阿稳网页里重新开启推送。");
        } else {
            serviceState.setText(PushService.connected ? "连接状态：已连接" : PushService.running ? "连接状态：连接中…" : "连接状态：未运行");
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
                .putExtra("package_label", "阿稳"),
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
            .putExtra("package_label", "阿稳");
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

    private View card(String title, String body, TextView state, View action) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        int p = dp(16);
        c.setPadding(p, p, p, p);
        GradientDrawable bg = new GradientDrawable();
        boolean night =
            (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES;
        bg.setColor(night ? 0xFF16201C : 0xFFFFFDF8);
        bg.setCornerRadius(dp(14));
        c.setBackground(bg);
        TextView t = text(title, 17, textColor);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        c.addView(t);
        c.addView(text(body, 14, mutedColor), margins(0, dp(6), 0, 0));
        if (state != null) {
            c.addView(state, margins(0, dp(6), 0, 0));
        }
        if (action != null) {
            c.addView(action, margins(0, dp(12), 0, 0));
        }
        LinearLayout.LayoutParams lp = margins(0, dp(12), 0, 0);
        c.setLayoutParams(lp);
        c.setGravity(Gravity.START);
        return c;
    }
}
