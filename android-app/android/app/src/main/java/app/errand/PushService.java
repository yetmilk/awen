package app.errand;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.CapConfig;
import java.util.Random;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONObject;

/**
 * 常驻前台服务：和 relay 保持一条 WebSocket（{server}/push-ws），收到 {t:"push"} 就弹通知并回 ack。
 * 协议见 android-app/README.md「推送」一节。
 */
public class PushService extends Service {

    private static final String TAG = "ErrandPush";

    /** 常驻通知的渠道：最低级别、静默、锁屏不显示。渠道建好后级别改不了，所以换了新 id（旧的 errand_service 删掉） */
    static final String CHANNEL_SERVICE = "errand_service_min";
    static final String OLD_CHANNEL_SERVICE = "errand_service";
    /** 旧的唯一消息渠道（高重要性）：分成两档后删掉 */
    static final String OLD_CHANNEL_MESSAGES = "errand_messages";
    /** 等你处理：响铃、振动、横幅、锁屏显示内容 */
    static final String CHANNEL_ASK = "errand_ask";
    /** Awen 消息（做完了、进展）：不响，只进通知栏 */
    static final String CHANNEL_INFO = "errand_info";
    static final String ACTION_OPEN = "app.errand.OPEN_URL";
    static final String EXTRA_URL = "url";

    private static final int ONGOING_ID = 1;
    private static final long MIN_BACKOFF_MS = 1_000;
    private static final long MAX_BACKOFF_MS = 5 * 60_000;
    /** 这么久一个帧都没收到（服务端约 25 秒发一次 ping），就当连接已经断了 */
    private static final long SILENCE_LIMIT_MS = 75_000;
    /** 服务端用这些关闭码表示令牌无效：不再重连，等网页重新 setPushToken */
    private static final int CLOSE_AUTH_FAILED = 4401;
    private static final int CLOSE_FORBIDDEN = 4403;

    static volatile boolean running = false;
    /** 正在跑的服务（设置页“发一条测试通知”用） */
    private static volatile PushService instance;
    static volatile boolean connected = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Random random = new Random();
    private PushStore store;
    private OkHttpClient client;
    private WebSocket socket;
    /** 当前这条连接用的令牌：网页换了新令牌（重新开启推送）就要拿新的重连 */
    private String socketToken;
    private int generation = 0; // 每次重连 +1，旧连接的回调直接忽略
    private long backoffMs = MIN_BACKOFF_MS;
    private long lastFrameAt = 0;
    private boolean stopping = false;
    private ConnectivityManager.NetworkCallback networkCallback;
    private Network lastNetwork;

    // ---------- 供其他地方调用 ----------

    static void start(Context context) {
        try {
            ContextCompat.startForegroundService(context, new Intent(context, PushService.class));
        } catch (Exception e) {
            // Android 12+ 不允许在后台随意启动前台服务；下次打开 App 时会再启动
            Log.w(TAG, "暂时无法启动推送服务", e);
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, PushService.class));
    }

    static void ensureChannels(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel service = new NotificationChannel(CHANNEL_SERVICE, "后台连接", NotificationManager.IMPORTANCE_MIN);
        service.setDescription("保持和 Awen 服务器的连接时显示的常驻通知（静默、锁屏不显示），可以在这里关掉它");
        service.setShowBadge(false);
        service.setSound(null, null);
        service.enableVibration(false);
        service.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        nm.deleteNotificationChannel(OLD_CHANNEL_SERVICE);
        nm.deleteNotificationChannel(OLD_CHANNEL_MESSAGES);
        NotificationChannel ask = new NotificationChannel(CHANNEL_ASK, "等你处理", NotificationManager.IMPORTANCE_HIGH);
        ask.setDescription("要你拍板、回答或动手的事：响铃、弹横幅、锁屏上显示内容");
        ask.enableVibration(true);
        ask.setShowBadge(true);
        ask.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        NotificationChannel info = new NotificationChannel(CHANNEL_INFO, "Awen 消息", NotificationManager.IMPORTANCE_LOW);
        info.setDescription("做完了、进展这类不急的消息：合成一条未读汇总，不响铃");
        info.setShowBadge(true);
        info.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        nm.createNotificationChannel(service);
        nm.createNotificationChannel(ask);
        nm.createNotificationChannel(info);
    }

    // ---------- 生命周期 ----------

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        store = new PushStore(this);
        ensureChannels(this);
        client = new OkHttpClient.Builder()
            .pingInterval(30, TimeUnit.SECONDS) // 协议层 ping，对方 30 秒内不回 pong 就判定断线
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .connectTimeout(20, TimeUnit.SECONDS)
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // 不管接下来是否真要连，都必须先 startForeground，否则系统会让 App 崩溃
        if (Build.VERSION.SDK_INT >= 34) {
            ServiceCompat.startForeground(this, ONGOING_ID, ongoing("正在连接…"), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(ONGOING_ID, ongoing("正在连接…"));
        }
        if (store.token() == null || store.authFailed()) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }
        running = true;
        stopping = false;
        registerNetworkCallback();
        // 网页刚换了新令牌（重新开启推送）：旧连接马上会被服务器用 4403 踢掉，直接拿新令牌重连
        if (socket == null || !store.token().equals(socketToken)) {
            connectNow();
        }
        main.removeCallbacks(watchdog);
        main.postDelayed(watchdog, SILENCE_LIMIT_MS);
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        // 有的系统在划掉 App 时会连服务一起停掉；能排就排一个闹钟稍后拉起（系统不允许时会被忽略）
        if (store.token() == null) {
            return;
        }
        try {
            PendingIntent pi = PendingIntent.getForegroundService(
                this,
                1,
                new Intent(this, PushService.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );
            AlarmManager am = getSystemService(AlarmManager.class);
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 3_000, pi);
        } catch (Exception e) {
            Log.w(TAG, "无法安排重启", e);
        }
    }

    @Override
    public void onDestroy() {
        if (instance == this) {
            instance = null;
        }
        stopping = true;
        running = false;
        connected = false;
        main.removeCallbacksAndMessages(null);
        unregisterNetworkCallback();
        closeSocket(1000, "service stopped");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ---------- 连接 ----------

    private void connectNow() {
        main.removeCallbacks(reconnect);
        closeSocket(1000, "reconnect");
        String token = store.token();
        String server = CapConfig.loadDefault(this).getServerUrl();
        if (token == null || server == null) {
            stopSelfCleanly();
            return;
        }
        Uri base = Uri.parse(server);
        String wsScheme = "https".equals(base.getScheme()) ? "wss" : "ws";
        String url = base
            .buildUpon()
            .scheme(wsScheme)
            .path("/push-ws")
            .clearQuery() // 令牌只放在 Authorization 头里，不进查询参数（免得出现在代理的访问日志里）
            .fragment(null)
            .build()
            .toString();
        Request req = new Request.Builder()
            .url(url)
            .header("Authorization", "Bearer " + token)
            .header("User-Agent", "ErrandAndroid/" + BuildConfig.VERSION_NAME)
            .build();
        final int gen = ++generation;
        updateOngoing("正在连接…");
        lastFrameAt = SystemClock.elapsedRealtime();
        socketToken = token;
        socket = client.newWebSocket(req, new Listener(gen, token));
    }

    private void scheduleReconnect() {
        if (stopping) {
            return;
        }
        connected = false;
        long delay = backoffMs + (long) (random.nextDouble() * backoffMs * 0.3);
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
        updateOngoing("连接断开，" + Math.max(1, delay / 1000) + " 秒后重连");
        main.removeCallbacks(reconnect);
        main.postDelayed(reconnect, delay);
    }

    private final Runnable reconnect = this::connectNow;

    private final Runnable watchdog = new Runnable() {
        @Override
        public void run() {
            if (stopping) {
                return;
            }
            if (socket != null && SystemClock.elapsedRealtime() - lastFrameAt > SILENCE_LIMIT_MS) {
                Log.i(TAG, "太久没有收到数据，重连");
                closeSocket(4000, "silence");
                scheduleReconnect();
            }
            main.postDelayed(this, SILENCE_LIMIT_MS / 3);
        }
    };

    private void closeSocket(int code, String reason) {
        generation++;
        if (socket != null) {
            try {
                socket.close(code, reason);
            } catch (Exception ignored) {
                socket.cancel();
            }
            socket = null;
        }
        connected = false;
    }

    private void stopSelfCleanly() {
        stopping = true;
        running = false;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private class Listener extends WebSocketListener {

        private final int gen;
        /** 这条连接用的令牌：被拒时拿它和现在存的比，旧令牌被拒不算新令牌失效 */
        private final String token;

        Listener(int gen, String token) {
            this.gen = gen;
            this.token = token;
        }

        @Override
        public void onOpen(WebSocket ws, Response response) {
            main.post(() -> {
                if (gen != generation) {
                    return;
                }
                connected = true;
                backoffMs = MIN_BACKOFF_MS;
                lastFrameAt = SystemClock.elapsedRealtime();
                updateOngoing("已连接");
                try {
                    JSONObject hello = new JSONObject();
                    hello.put("t", "hello");
                    hello.put("deviceId", store.deviceId());
                    hello.put("platform", "android");
                    hello.put("appVersion", BuildConfig.VERSION_NAME);
                    // clear：服务器可以按 tag 清掉通知栏里已经处理过的推送
                    // level：能按“等你处理 / Awen 消息”分两档显示；test：能发测试通知
                    hello.put("features", new org.json.JSONArray().put("clear").put("level").put("test"));
                    ws.send(hello.toString());
                } catch (Exception ignored) {
                    // hello 只是附带信息
                }
            });
        }

        @Override
        public void onMessage(WebSocket ws, String text) {
            main.post(() -> {
                if (gen != generation) {
                    return;
                }
                lastFrameAt = SystemClock.elapsedRealtime();
                handleFrame(ws, text);
            });
        }

        @Override
        public void onClosing(WebSocket ws, int code, String reason) {
            ws.close(1000, null);
        }

        @Override
        public void onClosed(WebSocket ws, int code, String reason) {
            main.post(() -> onDisconnected(gen, code, token));
        }

        @Override
        public void onFailure(WebSocket ws, Throwable t, Response response) {
            int code = response != null ? response.code() : 0;
            Log.w(TAG, "WebSocket 失败 http=" + code, t);
            // 握手阶段服务端直接回 401/403 也当作令牌无效
            main.post(() -> onDisconnected(gen, code == 401 ? CLOSE_AUTH_FAILED : code == 403 ? CLOSE_FORBIDDEN : 0, token));
        }
    }

    private void onDisconnected(int gen, int code, String usedToken) {
        if (gen != generation) {
            return;
        }
        socket = null;
        connected = false;
        if (code == CLOSE_AUTH_FAILED || code == CLOSE_FORBIDDEN) {
            String now = store.token();
            if (now != null && !now.equals(usedToken)) {
                // 被拒的是旧令牌（网页刚重新开启推送、服务器踢旧连接）：新令牌还好好的，拿它重连
                Log.i(TAG, "旧令牌被拒，换新令牌重连");
                backoffMs = MIN_BACKOFF_MS;
                connectNow();
                return;
            }
            Log.w(TAG, "推送令牌被服务器拒绝，停止推送服务");
            store.setAuthFailed(true);
            notifyPushLost();
            stopSelfCleanly();
            return;
        }
        scheduleReconnect();
    }

    /** 推送断了别悄悄停：弹一条通知，点开 App 网页会自动重新登记（native.js 的 healAppPush） */
    private void notifyPushLost() {
        showMessage(
            this,
            new Msg(
                "push-lost-" + System.currentTimeMillis(),
                "Awen 推送断开了",
                "点这里打开 Awen，会自动恢复推送；要是没恢复，去设置 → App 推送点“重新开启”。",
                "",
                "push-lost",
                "ask",
                null,
                0
            )
        );
    }

    private void handleFrame(WebSocket ws, String text) {
        try {
            JSONObject msg = new JSONObject(text);
            String t = msg.optString("t");
            if ("ping".equals(t)) {
                JSONObject pong = new JSONObject();
                pong.put("t", "pong");
                if (msg.has("ts")) {
                    pong.put("ts", msg.get("ts"));
                }
                ws.send(pong.toString());
            } else if ("clear".equals(t)) {
                // 这件事你已经处理过了（回答 / 确认 / 事项关闭）：清掉通知栏里它的推送
                String tag = msg.optString("tag", "");
                if (!tag.isEmpty()) {
                    NotificationManagerCompat.from(this).cancel(tag, 0);
                    store.unsnooze(tag); // 处理完了：“稍后提醒”也不用再提醒
                }
                String id = msg.optString("id", "");
                if (!id.isEmpty()) {
                    JSONObject ack = new JSONObject();
                    ack.put("t", "ack");
                    ack.put("id", id);
                    ws.send(ack.toString());
                }
            } else if ("push".equals(t)) {
                String id = msg.optString("id", "");
                if (!id.isEmpty() && store.markSeen(id)) {
                    store.setLastPushAt(System.currentTimeMillis());
                    java.util.List<String> lines = new java.util.ArrayList<>();
                    org.json.JSONArray arr = msg.optJSONArray("lines");
                    if (arr != null) {
                        for (int i = 0; i < arr.length() && i < 5; i++) {
                            lines.add(arr.optString(i, ""));
                        }
                    }
                    String tag = msg.optString("tag", "");
                    if (!tag.isEmpty()) {
                        store.unsnooze(tag); // 同一件事有了新推送：以新的为准
                    }
                    showMessage(
                        this,
                        new Msg(id, msg.optString("title", "Awen"), msg.optString("body", ""), msg.optString("url", ""), tag, msg.optString("level", ""), lines, msg.optInt("count", 0))
                    );
                }
                if (!id.isEmpty()) {
                    JSONObject ack = new JSONObject();
                    ack.put("t", "ack");
                    ack.put("id", id);
                    ws.send(ack.toString());
                }
            }
            // 其他类型（比如服务端的 hello / ready）忽略，方便以后扩展
        } catch (Exception e) {
            Log.w(TAG, "看不懂的推送帧: " + text, e);
        }
    }

    // ---------- 通知 ----------

    /** 一条推送消息（“稍后提醒”到点后也用它重新显示） */
    static final class Msg {
        final String id;
        final String title;
        final String body;
        final String url;
        final String tag;
        final String level;
        final java.util.List<String> lines;
        final int count;

        Msg(String id, String title, String body, String url, String tag, String level, java.util.List<String> lines, int count) {
            this.id = id;
            this.title = title;
            this.body = body;
            this.url = url;
            this.tag = tag == null ? "" : tag;
            this.level = level == null ? "" : level;
            this.lines = lines == null ? new java.util.ArrayList<>() : lines;
            this.count = count;
        }

        /** 通知栏里的 key：同一件事（同一个 tag）的新推送替换旧的；没有 tag 的一条一条显示 */
        String key() {
            return tag.isEmpty() ? id : tag;
        }

        /** 普通消息（做完了、进展）走“Awen 消息”；等你处理的、以及老服务器不分档的，都走“等你处理” */
        boolean quiet() {
            return "info".equals(level);
        }
    }

    static PendingIntent openIntent(Context c, Msg m) {
        Intent open = new Intent(c, MainActivity.class).setAction(ACTION_OPEN).putExtra(EXTRA_URL, m.url);
        open.setData(Uri.parse("errand-push://" + Uri.encode(m.id))); // 让每条通知的 PendingIntent 互不覆盖
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, m.id.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static void showMessage(Context c, Msg m) {
        PendingIntent pi = openIntent(c, m);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, m.quiet() ? CHANNEL_INFO : CHANNEL_ASK)
            .setSmallIcon(R.drawable.ic_stat_errand)
            .setColor(ContextCompat.getColor(c, R.color.errand_accent))
            .setContentTitle(m.title)
            .setContentText(m.body)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(pi);
        if (m.quiet()) {
            b.setPriority(NotificationCompat.PRIORITY_LOW).setOnlyAlertOnce(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE);
            if (m.lines.size() > 1) {
                NotificationCompat.InboxStyle inbox = new NotificationCompat.InboxStyle().setBigContentTitle(m.title);
                for (String line : m.lines) {
                    inbox.addLine(line);
                }
                b.setStyle(inbox);
            } else {
                b.setStyle(new NotificationCompat.BigTextStyle().bigText(m.body));
            }
            if (m.count > 0) {
                b.setNumber(m.count); // 桌面角标（支持的桌面按这个数显示）
            }
        } else {
            b.setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(m.body))
                .addAction(0, "打开", pi)
                .addAction(0, "稍后提醒", SnoozeReceiver.snoozeIntent(c, m));
        }
        try {
            NotificationManagerCompat.from(c).notify(m.key(), 0, b.build());
        } catch (SecurityException e) {
            Log.w(TAG, "没有通知权限，消息 " + m.id + " 没能显示");
        }
    }

    /** 设置页“发一条测试通知”：请服务器发一条（只发给这台），没连上返回 false */
    static boolean requestTest() {
        PushService s = instance;
        if (s == null) {
            return false;
        }
        WebSocket ws = s.socket;
        if (ws == null || !connected) {
            return false;
        }
        try {
            JSONObject m = new JSONObject();
            m.put("t", "test");
            return ws.send(m.toString());
        } catch (Exception e) {
            return false;
        }
    }

    private Notification ongoing(String state) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_stat_errand)
            .setContentTitle("Awen 正在保持连接")
            .setContentText(state)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED)
            .setContentIntent(pi)
            .build();
    }

    private void updateOngoing(String state) {
        try {
            NotificationManagerCompat.from(this).notify(ONGOING_ID, ongoing(state));
        } catch (SecurityException ignored) {
            // 没有通知权限时常驻通知本来就不显示
        }
    }

    // ---------- 网络变化 ----------

    private void registerNetworkCallback() {
        if (networkCallback != null) {
            return;
        }
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                // 换了网络（Wi-Fi ⇄ 流量）或网络恢复：旧连接多半已经失效，立刻重连并清掉退避
                main.post(() -> {
                    // 注册时系统会立刻回调一次当前网络；同一个网络且已有连接就不用重连
                    if (stopping || (socket != null && (lastNetwork == null || network.equals(lastNetwork)))) {
                        lastNetwork = network;
                        return;
                    }
                    lastNetwork = network;
                    backoffMs = MIN_BACKOFF_MS;
                    connectNow();
                });
            }

            @Override
            public void onLost(Network network) {
                main.post(() -> updateOngoing("等待网络…"));
            }
        };
        try {
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception e) {
            Log.w(TAG, "无法监听网络变化", e);
            networkCallback = null;
        }
    }

    private void unregisterNetworkCallback() {
        if (networkCallback == null) {
            return;
        }
        try {
            getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback);
        } catch (Exception ignored) {
            // 已经注销
        }
        networkCallback = null;
    }
}
