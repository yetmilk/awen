package app.errand;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.PowerManager;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Errand 的外壳：WebView 加载远程网页（capacitor.config.json 里的 server.url），原生层只补这些：
 * - 返回键：网页能后退就后退，退到第一页再按就回到桌面；
 * - 选文件时多给“拍照 / 录像”入口（ErrandWebChromeClient）；
 * - 长按图片“保存图片”、网页里的下载，存进相册 / 下载目录（MediaSaver）；
 * - 系统分享（分享 → Errand）收到的文字和文件，通过 window 事件 errand-share 交给网页（见 README）；
 * - 切到后台 / 锁屏 / 回到前台，通过 window 事件 errand-app-state 告诉网页（relay/public/taskhere.js 报给 Awen）。
 */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "Errand";

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    /** 恢复的 Activity（进程被系统回收后重建）不要把当初的分享再处理一遍 */
    private boolean restoring = false;
    /** 网页当前是否已加载完、可以接收分享 */
    private boolean pageReady = false;
    /** 等网页加载好再交出去的分享（JSON） */
    private String pendingShare = null;
    /** window.ErrandAndroid（推送注册等） */
    private ErrandBridge errandBridge;
    /** 最近一次告诉网页的 App 状态：foreground / background / locked */
    private String appState = "foreground";
    private boolean resumed = false;
    /** 锁屏（屏幕关了）/ 解锁 */
    private final BroadcastReceiver screenReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String a = intent.getAction();
            if (Intent.ACTION_SCREEN_OFF.equals(a)) {
                sendAppState("locked");
            } else if (Intent.ACTION_USER_PRESENT.equals(a) && !resumed) {
                sendAppState("background"); // 解锁了但 App 不在前台
            }
        }
    };
    private boolean screenReceiverOn = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        restoring = savedInstanceState != null;
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        if (bridge == null) {
            return; // 设备上没有可用的 WebView，BridgeActivity 已显示提示页
        }

        WebView webView = bridge.getWebView();
        // 加载前先铺上页面底色，避免白屏一闪
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.errand_ground));
        // 通话、自动播报的声音不是点一下才出来的，WebView 默认会拦
        webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        webView.setWebChromeClient(new ErrandWebChromeClient(bridge));
        errandBridge = new ErrandBridge(this);
        errandBridge.attach(webView, bridge.getServerUrl());
        errandBridge.saver.attach(webView, bridge.getServerUrl()); // 长按图片“保存图片”、网页里的下载
        PushService.ensureChannels(this);
        PushStore pushStore = new PushStore(this);
        if (!restoring && pushStore.token() != null && !pushStore.authFailed() && !pushStore.checklistShown()) {
            // 升级到通知分两档的版本后打开一次“消息提醒设置”：新的“等你处理”类别在小米上要自己打开横幅和锁屏
            pushStore.setChecklistShown();
            webView.postDelayed(() -> PushGuideActivity.open(this), 1500);
        }
        try {
            IntentFilter f = new IntentFilter(Intent.ACTION_SCREEN_OFF);
            f.addAction(Intent.ACTION_USER_PRESENT);
            ContextCompat.registerReceiver(this, screenReceiver, f, ContextCompat.RECEIVER_NOT_EXPORTED);
            screenReceiverOn = true;
        } catch (Exception e) {
            Log.w(TAG, "注册锁屏广播失败", e);
        }

        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageStarted(WebView view) {
                    pageReady = false;
                }

                @Override
                public void onPageLoaded(WebView view) {
                    pageReady = !isErrorPage(view.getUrl());
                    errandBridge.onPageLoaded(view);
                    deliverPendingShare();
                    sendAppState(appState);
                }
            }
        );

        getOnBackPressedDispatcher()
            .addCallback(
                this,
                new OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        WebView wv = bridge.getWebView();
                        if (wv == null || !pageReady) {
                            nativeBack(wv);
                            return;
                        }
                        // 先问网页（relay/public/native.js 的 window.errandHandleBack）：比如从通知直接打开的会话页，
                        // 它在历史里是第一页，网页会回到首页而不是让 App 退到后台。返回 true 表示网页已处理。
                        // 网页说不用它处理（首页、登录页）：直接退到后台，不再 WebView 后退——
                        // 后退到的多半是刷新前的旧页面记录，会整页重新加载（等于又刷新一次，会话、滚动位置、没发的字都没了）。
                        wv.evaluateJavascript(
                            "(function(){try{if(!window.errandHandleBack)return 'none';return window.errandHandleBack()?'handled':'exit'}catch(e){return 'none'}})()",
                            result -> {
                                if ("\"handled\"".equals(result)) {
                                    return;
                                }
                                if ("\"exit\"".equals(result)) {
                                    moveTaskToBack(true);
                                } else {
                                    nativeBack(wv);
                                }
                            }
                        );
                    }
                }
            );
    }

    /** 网页没处理返回键：能后退就后退，否则和系统应用一样退到后台（不销毁，回来时页面状态还在） */
    private void nativeBack(WebView wv) {
        if (wv != null && wv.canGoBack()) {
            wv.goBack();
        } else {
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) {
            return;
        }
        boolean fromRecents = (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (PushService.ACTION_OPEN.equals(intent.getAction())) {
            if (!restoring && !fromRecents) {
                openPushUrl(intent.getStringExtra(PushService.EXTRA_URL));
            }
            restoring = false;
            setIntent(new Intent(Intent.ACTION_MAIN));
            return;
        }
        if (restoring || fromRecents || !ShareIntentReader.isShare(intent)) {
            restoring = false;
            return;
        }
        restoring = false;
        setIntent(new Intent(Intent.ACTION_MAIN)); // 同一个分享只处理一次
        String localUrl = bridge != null ? bridge.getLocalUrl() : null;
        if (localUrl == null) {
            return;
        }
        // 拷文件可能要一会儿（录屏视频几百 MB），放到后台线程
        io.execute(() -> {
            try {
                JSONObject payload = ShareIntentReader.read(getApplicationContext(), intent, localUrl);
                runOnUiThread(() -> {
                    pendingShare = payload.toString();
                    deliverPendingShare();
                });
            } catch (Exception e) {
                Log.e(TAG, "读取分享内容失败", e);
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        resumed = true;
        sendAppState("foreground");
        if (errandBridge != null) {
            errandBridge.ensureServiceRunning();
            errandBridge.updater.onResume(); // 从“安装未知应用”设置回来：允许了就接着安装
        }
    }

    /** 点通知打开对应页面；只接受和 server.url 同源的地址（也可以是 "/#/..." 这样的相对地址） */
    private void openPushUrl(String url) {
        if (bridge == null || url == null || url.isEmpty()) {
            return;
        }
        String server = bridge.getServerUrl();
        if (server == null) {
            return;
        }
        Uri base = Uri.parse(server);
        Uri target;
        try {
            target = Uri.parse(java.net.URI.create(server + "/").resolve(url).toString());
        } catch (Exception e) {
            Log.w(TAG, "推送里的地址不合法: " + url);
            return;
        }
        boolean sameOrigin =
            base.getScheme() != null &&
            base.getScheme().equalsIgnoreCase(target.getScheme()) &&
            base.getHost() != null &&
            base.getHost().equalsIgnoreCase(target.getHost()) &&
            base.getPort() == target.getPort();
        if (!sameOrigin) {
            Log.w(TAG, "忽略非本站地址: " + url);
            return;
        }
        // 页面已经开着：让网页自己在应用内跳过去（只换 #/… 页面，不整页加载，返回键能回到原来的页面）；网页处理不了才整页加载
        WebView wv = bridge.getWebView();
        String full = target.toString();
        if (!pageReady) {
            wv.loadUrl(full);
            return;
        }
        wv.evaluateJavascript(
            "(function(u){try{return !!(window.errandOpenUrl&&window.errandOpenUrl(u))}catch(e){return false}})(" + JSONObject.quote(full) + ")",
            handled -> {
                if (!"true".equals(handled)) {
                    wv.loadUrl(full);
                }
            }
        );
    }

    private void deliverPendingShare() {
        if (pendingShare == null || !pageReady || bridge == null) {
            return;
        }
        String js =
            "(function(d){window.__errandShare=d;" +
            "window.dispatchEvent(new CustomEvent('errand-share',{detail:d}));})(" +
            pendingShare +
            ");";
        pendingShare = null;
        bridge.getWebView().evaluateJavascript(js, null);
    }

    private boolean isErrorPage(String url) {
        if (url == null || bridge == null || bridge.getErrorUrl() == null) {
            return false;
        }
        return Uri.parse(url).getPath() != null && Uri.parse(url).getPath().equals(Uri.parse(bridge.getErrorUrl()).getPath());
    }

    @Override
    public void onPause() {
        resumed = false;
        sendAppState(screenLocked() ? "locked" : "background"); // 网页随后可能停跑：先告诉它
        super.onPause();
    }

    @Override
    public void onStop() {
        if (screenLocked()) {
            sendAppState("locked");
        }
        super.onStop();
    }

    /** 屏幕关了或者在锁屏界面 */
    private boolean screenLocked() {
        try {
            PowerManager pm = getSystemService(PowerManager.class);
            KeyguardManager km = getSystemService(KeyguardManager.class);
            return (pm != null && !pm.isInteractive()) || (km != null && km.isKeyguardLocked());
        } catch (Exception e) {
            return false;
        }
    }

    /** 告诉网页 App 现在的状态（window.__errandAppState + errand-app-state 事件）；只说状态，不带别的 */
    private void sendAppState(String state) {
        appState = state;
        if (bridge == null || bridge.getWebView() == null || !pageReady) {
            return;
        }
        String q = JSONObject.quote(state);
        bridge
            .getWebView()
            .evaluateJavascript(
                "(function(s){window.__errandAppState=s;try{window.dispatchEvent(new CustomEvent('errand-app-state',{detail:{state:s}}))}catch(e){}})(" + q + ")",
                null
            );
    }

    @Override
    public void onDestroy() {
        if (screenReceiverOn) {
            try {
                unregisterReceiver(screenReceiver);
            } catch (Exception ignored) {}
            screenReceiverOn = false;
        }
        io.shutdown();
        if (errandBridge != null) errandBridge.saver.shutdown();
        super.onDestroy();
    }
}
