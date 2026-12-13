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
    static final String CHANNEL_MESSAGES = "errand_messages";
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
    static volatile boolean connected = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Random random = new Random();
    private PushStore store;
    private OkHttpClient client;
    private WebSocket socket;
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
        service.setDescription("保持和阿稳服务器的连接时显示的常驻通知（静默、锁屏不显示），可以在这里关掉它");
        service.setShowBadge(false);
        service.setSound(null, null);
        service.enableVibration(false);
        service.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        nm.deleteNotificationChannel(OLD_CHANNEL_SERVICE);
        NotificationChannel messages = new NotificationChannel(CHANNEL_MESSAGES, "阿稳消息", NotificationManager.IMPORTANCE_HIGH);
        messages.setDescription("任务完成、需要确认等消息");
        nm.createNotificationChannel(service);
        nm.createNotificationChannel(messages);
    }

    // ---------- 生命周期 ----------

    @Override
    public void onCreate() {
        super.onCreate();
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
        if (socket == null) {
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
        socket = client.newWebSocket(req, new Listener(gen));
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

        Listener(int gen) {
            this.gen = gen;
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
                    hello.put("features", new org.json.JSONArray().put("clear"));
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
            main.post(() -> onDisconnected(gen, code));
        }

        @Override
        public void onFailure(WebSocket ws, Throwable t, Response response) {
            int code = response != null ? response.code() : 0;
            Log.w(TAG, "WebSocket 失败 http=" + code, t);
            // 握手阶段服务端直接回 401/403 也当作令牌无效
            main.post(() -> onDisconnected(gen, code == 401 ? CLOSE_AUTH_FAILED : code == 403 ? CLOSE_FORBIDDEN : 0));
        }
    }

    private void onDisconnected(int gen, int code) {
        if (gen != generation) {
            return;
        }
        socket = null;
        connected = false;
        if (code == CLOSE_AUTH_FAILED || code == CLOSE_FORBIDDEN) {
            Log.w(TAG, "推送令牌被服务器拒绝，停止推送服务");
            store.setAuthFailed(true);
            stopSelfCleanly();
            return;
        }
        scheduleReconnect();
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
                    showMessage(id, msg.optString("title", "阿稳"), msg.optString("body", ""), msg.optString("url", ""), msg.optString("tag", ""));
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

    /** tag：同一件事（同一个事项 / 工人）的推送用同一个 tag，新的替换通知栏里旧的那条，不堆叠；没有 tag 的一条一条显示 */
    private void showMessage(String id, String title, String body, String url, String tag) {
        String key = (tag == null || tag.isEmpty()) ? id : tag;
        Intent open = new Intent(this, MainActivity.class).setAction(ACTION_OPEN).putExtra(EXTRA_URL, url);
        open.setData(Uri.parse("errand-push://" + Uri.encode(id))); // 让每条通知的 PendingIntent 互不覆盖
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, id.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_errand)
            .setColor(ContextCompat.getColor(this, R.color.errand_accent))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build();
        try {
            NotificationManagerCompat.from(this).notify(key, 0, n);
        } catch (SecurityException e) {
            Log.w(TAG, "没有通知权限，消息 " + id + " 没能显示");
        }
    }

    private Notification ongoing(String state) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_stat_errand)
            .setContentTitle("阿稳正在保持连接")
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
