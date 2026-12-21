package app.errand;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 给网页用的 window.ErrandAndroid（推送注册、状态、引导页）。
 *
 * 实现：WebViewCompat.addWebMessageListener 只向 server.url 这个源（且只在主框架）注入 ErrandAndroidNative，
 * 再在文档开始时注入一小段脚本，把它包成 Promise 风格的 window.ErrandAndroid。别的网站、iframe 拿不到。
 */
final class ErrandBridge implements WebViewCompat.WebMessageListener {

    private static final String TAG = "ErrandBridge";
    private static final String NATIVE_NAME = "ErrandAndroidNative";

    private final AppCompatActivity activity;
    private final PushStore store;
    private final ActivityResultLauncher<String> notificationPermission;
    private final List<Runnable> afterPermission = new ArrayList<>();
    private final String shim;
    private boolean nativeInjected = false;
    private boolean reloadedForBridge = false;
    /** server.url 的源（scheme://host:port），App 内更新只从这里下载 */
    private String origin = null;
    final AppUpdater updater;
    /** 保存图片 / 文件（长按图片、下载、网页的 saveFile） */
    final MediaSaver saver;

    ErrandBridge(AppCompatActivity activity) {
        this.activity = activity;
        this.store = new PushStore(activity);
        this.notificationPermission = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            List<Runnable> todo = new ArrayList<>(afterPermission);
            afterPermission.clear();
            for (Runnable r : todo) {
                r.run();
            }
        });
        this.updater = new AppUpdater(activity);
        this.saver = new MediaSaver(activity);
        this.shim = buildShim(BuildConfig.VERSION_NAME, AppUpdater.currentVersionCode(activity));
    }

    /** 在 WebView 加载页面之前（或尽量早）调用 */
    void attach(WebView webView, String serverUrl) {
        if (serverUrl == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Log.w(TAG, "WebView 太旧，不支持 WebMessageListener，window.ErrandAndroid 不可用");
            return;
        }
        Uri u = Uri.parse(serverUrl);
        origin = u.getScheme() + "://" + u.getEncodedAuthority();
        Set<String> rules = Collections.singleton(origin);
        WebViewCompat.addWebMessageListener(webView, NATIVE_NAME, rules, this);
        nativeInjected = true;
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(webView, shim, rules);
        }
    }

    /**
     * 页面加载完再补一次（脚本是幂等的）：老 WebView 不支持 DOCUMENT_START_SCRIPT 时靠这个；
     * 第一个页面若在注册监听之前就已经创建，拿不到 ErrandAndroidNative，就重新加载一次。
     */
    void onPageLoaded(WebView webView) {
        if (!nativeInjected) {
            return;
        }
        webView.evaluateJavascript(shim + ";!!window." + NATIVE_NAME, value -> {
            if ("false".equals(value) && !reloadedForBridge && isAppOrigin(webView.getUrl())) {
                reloadedForBridge = true;
                webView.reload();
            }
        });
    }

    private boolean isAppOrigin(String url) {
        return url != null && url.startsWith("http");
    }

    @Override
    public void onPostMessage(WebView view, WebMessageCompat message, Uri sourceOrigin, boolean isMainFrame, JavaScriptReplyProxy reply) {
        if (!isMainFrame || message.getData() == null) {
            return;
        }
        int id = 0;
        try {
            JSONObject req = new JSONObject(message.getData());
            id = req.optInt("id");
            String method = req.optString("method");
            final int callId = id;
            switch (method) {
                case "registerPush":
                    registerPush(r -> ok(reply, callId, r));
                    break;
                case "setPushToken": {
                    String token = req.optString("arg", "");
                    if (token.isEmpty() || token.length() > 4096 || "null".equals(token)) {
                        fail(reply, id, "invalid token");
                        return;
                    }
                    store.setToken(token);
                    PushService.start(activity);
                    ok(reply, id, null);
                    break;
                }
                case "clearPushToken":
                    store.clearToken();
                    PushService.stop(activity);
                    ok(reply, id, null);
                    break;
                case "getPushStatus":
                    ok(reply, id, status());
                    break;
                case "installUpdate": {
                    // arg：{url, sha256, size, versionCode}；url 可以是相对地址，必须和 server.url 同源
                    JSONObject o = req.optJSONObject("arg");
                    String url = o == null ? null : resolveOwnUrl(o.optString("url", ""));
                    if (o == null || url == null) {
                        fail(reply, id, "下载地址不对");
                        return;
                    }
                    updater.start(url, o.optString("sha256", ""), o.optLong("size", 0), o.optLong("versionCode", 0), (r, err) -> {
                        if (err != null) fail(reply, callId, err);
                        else ok(reply, callId, r);
                    });
                    break;
                }
                case "getUpdateStatus":
                    ok(reply, id, updater.status());
                    break;
                case "openPushGuide":
                    PushGuideActivity.open(activity);
                    ok(reply, id, null);
                    break;
                case "getNotificationTags": {
                    // 通知栏里 Errand 消息推送的 tag（t:事项 / s:工人 / sup-confirm:…）；网页据此清掉已处理 / 正在看的
                    JSONArray tags = new JSONArray();
                    for (StatusBarNotification sbn : activity.getSystemService(NotificationManager.class).getActiveNotifications()) {
                        if (sbn.getTag() != null && (PushService.CHANNEL_ASK.equals(sbn.getNotification().getChannelId()) || PushService.CHANNEL_INFO.equals(sbn.getNotification().getChannelId()))) {
                            tags.put(sbn.getTag());
                        }
                    }
                    JSONObject r = new JSONObject();
                    r.put("tags", tags);
                    ok(reply, id, r);
                    break;
                }
                case "cancelNotifications": {
                    // arg：tag 数组。只清消息推送（id 0），不碰常驻通知
                    JSONArray tags = req.optJSONArray("arg");
                    NotificationManagerCompat nm = NotificationManagerCompat.from(activity);
                    for (int i = 0; tags != null && i < Math.min(tags.length(), 200); i++) {
                        String tag = tags.optString(i, "");
                        if (!tag.isEmpty()) nm.cancel(tag, 0);
                    }
                    ok(reply, id, null);
                    break;
                }
                case "saveFile": {
                    // arg：{url, name} 或 {data: data: URL, name}；url 只收 http(s)（Errand 的图片地址自带 token / 签名）
                    JSONObject o = req.optJSONObject("arg");
                    if (o == null) {
                        fail(reply, id, "参数不对");
                        return;
                    }
                    String name = o.isNull("name") ? null : o.optString("name", null);
                    String data = o.isNull("data") ? null : o.optString("data", null);
                    String url = o.isNull("url") ? null : o.optString("url", null);
                    saver.save(url, data, name, (r, err) -> {
                        if (err != null) fail(reply, callId, err);
                        else ok(reply, callId, r);
                    });
                    break;
                }
                case "share": {
                    // arg：{url?, name?, text?, title?}；url 给了就带文件分享（下载到缓存再分享），否则只分享文字
                    JSONObject o = req.optJSONObject("arg");
                    if (o == null) {
                        fail(reply, id, "参数不对");
                        return;
                    }
                    String url = o.isNull("url") ? null : o.optString("url", null);
                    String name = o.isNull("name") ? null : o.optString("name", null);
                    String text = o.isNull("text") ? "" : o.optString("text", "");
                    String title = o.isNull("title") ? null : o.optString("title", null);
                    saver.share(url, name, text, title, (r, err) -> {
                        if (err != null) fail(reply, callId, err);
                        else ok(reply, callId, r);
                    });
                    break;
                }
                default:
                    fail(reply, id, "unknown method " + method);
            }
        } catch (Exception e) {
            Log.w(TAG, "处理网页调用失败", e);
            fail(reply, id, String.valueOf(e.getMessage()));
        }
    }

    private interface Done {
        void accept(JSONObject result);
    }

    private void registerPush(Done done) {
        Runnable finish = () -> {
            try {
                JSONObject info = new JSONObject();
                info.put("deviceId", store.deviceId());
                info.put("platform", "android");
                info.put("manufacturer", Build.MANUFACTURER);
                info.put("brand", Build.BRAND);
                info.put("model", Build.MODEL);
                info.put("sdkInt", Build.VERSION.SDK_INT);
                info.put("osVersion", Build.VERSION.RELEASE);
                info.put("appVersion", BuildConfig.VERSION_NAME);
                info.put("notificationsAllowed", PushGuideActivity.notificationsAllowed(activity));
                done.accept(info);
                if (!store.guideShown()) {
                    store.setGuideShown();
                    PushGuideActivity.open(activity);
                }
            } catch (Exception e) {
                Log.w(TAG, "registerPush 失败", e);
            }
        };
        if (
            Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            afterPermission.add(finish);
            if (afterPermission.size() == 1) {
                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
            }
        } else {
            finish.run();
        }
    }

    JSONObject status() throws Exception {
        JSONObject s = new JSONObject();
        s.put("notificationsAllowed", PushGuideActivity.notificationsAllowed(activity));
        s.put("batteryUnrestricted", PushGuideActivity.batteryUnrestricted(activity));
        s.put("askAlert", PushGuideActivity.askCanAlert(activity));
        s.put("serviceRunning", PushService.running);
        s.put("connected", PushService.connected);
        s.put("hasToken", store.token() != null);
        s.put("authFailed", store.authFailed());
        return s;
    }

    /** 已开启推送但服务没在跑（比如被系统杀了）时，App 回到前台顺手拉起来 */
    void ensureServiceRunning() {
        if (!PushService.running && store.token() != null && !store.authFailed()) {
            PushService.start(activity);
        }
    }

    /** 相对地址补成 server.url 同源的绝对地址；别的源返回 null */
    private String resolveOwnUrl(String url) {
        if (origin == null || url == null || url.isEmpty()) return null;
        if (url.startsWith("/") && !url.startsWith("//")) return origin + url;
        return url.startsWith(origin + "/") ? url : null;
    }

    private static void ok(JavaScriptReplyProxy reply, int id, JSONObject result) {
        try {
            JSONObject m = new JSONObject();
            m.put("id", id);
            m.put("ok", true);
            m.put("result", result == null ? JSONObject.NULL : result);
            reply.postMessage(m.toString());
        } catch (Exception e) {
            Log.w(TAG, "回复网页失败", e);
        }
    }

    private static void fail(JavaScriptReplyProxy reply, int id, String error) {
        try {
            JSONObject m = new JSONObject();
            m.put("id", id);
            m.put("ok", false);
            m.put("error", error);
            reply.postMessage(m.toString());
        } catch (Exception e) {
            Log.w(TAG, "回复网页失败", e);
        }
    }

    /** features：网页按它判断这个版本的 App 有哪些原生能力（旧版 App 没有这个字段） */
    private static String buildShim(String version, long versionCode) {
        return (
            "(function(){" +
            "if(window.ErrandAndroid)return;" +
            "var n=window." + NATIVE_NAME + ";if(!n)return;" +
            "var seq=0,pending={};" +
            "n.addEventListener('message',function(e){var m;try{m=JSON.parse(e.data)}catch(_){return}" +
            "var p=pending[m.id];if(!p)return;delete pending[m.id];" +
            "if(m.ok)p[0](m.result);else p[1](new Error(m.error||'failed'));});" +
            "function call(method,arg){return new Promise(function(res,rej){var id=++seq;pending[id]=[res,rej];" +
            "n.postMessage(JSON.stringify({id:id,method:method,arg:arg===undefined?null:arg}));});}" +
            "window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:" + JSONObject.quote(version) + "," +
            "versionCode:" + versionCode + ",features:Object.freeze(['update','notifications','saveFile','appState','share','mic'])," +
            "getNotificationTags:function(){return call('getNotificationTags')}," +
            "cancelNotifications:function(t){return call('cancelNotifications',t)}," +
            "installUpdate:function(o){return call('installUpdate',o)}," +
            "getUpdateStatus:function(){return call('getUpdateStatus')}," +
            "registerPush:function(){return call('registerPush')}," +
            "setPushToken:function(t){return call('setPushToken',String(t))}," +
            "clearPushToken:function(){return call('clearPushToken')}," +
            "getPushStatus:function(){return call('getPushStatus')}," +
            "openPushGuide:function(){return call('openPushGuide')}," +
            "saveFile:function(o){return call('saveFile',o)}," +
            "share:function(o){return call('share',o)}});" +
            "try{window.dispatchEvent(new Event('errand-android-ready'))}catch(_){}" +
            "})()"
        );
    }
}
