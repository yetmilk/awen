package app.errand;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONObject;

/**
 * App 内更新：网页给出下载地址（和 server.url 同源、带一次性下载凭证）和 SHA-256 →
 * 下载到缓存目录 → 核对 SHA-256、包名、版本号比现在新、签名和现在装的一样 → 调起系统安装框。
 * Android 8+ 要用户允许“安装未知应用”：没允许时先打开那个设置页，用户允许后回到 App 自动继续（onResume）。
 * 系统不允许静默安装，最后一步总要用户在安装框里点“更新”。
 */
final class AppUpdater {

    private static final String TAG = "ErrandUpdate";
    private static final long MAX_BYTES = 300L * 1024 * 1024;

    interface Done {
        void accept(JSONObject result, String error);
    }

    private final Activity activity;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build();

    /** idle / downloading / need-permission / installing / error（只在主线程改） */
    private String state = "idle";
    private volatile long received = 0;
    private volatile long total = 0;
    private String error = null;
    /** 已下载并核对过的安装包（同一个 sha256 再点更新时不重新下载） */
    private File verified = null;
    private String verifiedSha = null;
    private long targetVersion = 0;

    AppUpdater(Activity activity) {
        this.activity = activity;
    }

    JSONObject status() {
        JSONObject s = new JSONObject();
        try {
            s.put("state", state);
            s.put("received", received);
            s.put("total", total);
            s.put("versionCode", targetVersion);
            s.put("installAllowed", installAllowed());
            if (error != null) s.put("error", error);
        } catch (Exception ignored) {}
        return s;
    }

    /** 当前 App 的 versionCode */
    static long currentVersionCode(Activity a) {
        try {
            return PackageInfoCompat.getLongVersionCode(a.getPackageManager().getPackageInfo(a.getPackageName(), 0));
        } catch (Exception e) {
            return BuildConfig.VERSION_CODE;
        }
    }

    boolean installAllowed() {
        return Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls();
    }

    /**
     * 开始更新。url 已由调用方检查过是 server.url 同源的绝对地址。
     * done 在主线程回调：{state:"installing"}（已调起安装框）/ {state:"need-permission"}（已打开“安装未知应用”设置）/ {state:"downloading"}（已经在下载）
     */
    void start(String url, String sha256, long size, long versionCode, Done done) {
        if ("downloading".equals(state)) {
            done.accept(status(), null);
            return;
        }
        String want = sha256 == null ? "" : sha256.toLowerCase(Locale.ROOT);
        if (!want.matches("[0-9a-f]{64}")) {
            done.accept(null, "缺少安装包校验值");
            return;
        }
        if (versionCode <= currentVersionCode(activity)) {
            done.accept(null, "已经是最新版本");
            return;
        }
        targetVersion = versionCode;
        error = null;
        if (verified != null && want.equals(verifiedSha) && verified.exists()) {
            proceed(done);
            return;
        }
        state = "downloading";
        verified = null; // 下载会覆盖同一个文件：之前核对过的那个不再可信
        verifiedSha = null;
        received = 0;
        total = size > 0 ? size : 0;
        io.execute(() -> {
            String err = null;
            File out = null;
            try {
                out = download(url, want, size);
                verify(out, versionCode);
            } catch (Exception e) {
                Log.w(TAG, "更新失败", e);
                err = e.getMessage() == null ? e.toString() : e.getMessage();
                if (out != null) out.delete();
                out = null;
            }
            final String fErr = err;
            final File fOut = out;
            main.post(() -> {
                if (fErr != null) {
                    state = "error";
                    error = fErr;
                    done.accept(null, fErr);
                    return;
                }
                verified = fOut;
                verifiedSha = want;
                proceed(done);
            });
        });
    }

    /** 下载好了：有安装权限就调起安装框，没有就去设置页，回来后 onResume 再继续 */
    private void proceed(Done done) {
        if (!installAllowed()) {
            state = "need-permission";
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(i);
            } catch (Exception e) {
                Log.w(TAG, "打不开“安装未知应用”设置", e);
            }
            done.accept(status(), null);
            return;
        }
        String err = launchInstaller();
        if (err != null) {
            state = "error";
            error = err;
            done.accept(null, err);
            return;
        }
        done.accept(status(), null);
    }

    /** App 回到前台：刚从“安装未知应用”设置回来并且允许了，就接着调起安装框 */
    void onResume() {
        if ("need-permission".equals(state) && verified != null && installAllowed()) {
            String err = launchInstaller();
            if (err != null) {
                state = "error";
                error = err;
            }
        }
    }

    private String launchInstaller() {
        try {
            Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", verified);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(i);
            state = "installing";
            return null;
        } catch (Exception e) {
            Log.w(TAG, "调起安装失败", e);
            return "调起系统安装失败：" + e.getMessage();
        }
    }

    private File download(String url, String wantSha, long size) throws Exception {
        File dir = new File(activity.getCacheDir(), "update");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("建不了缓存目录");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete(); // 只留这一个
        File out = new File(dir, "errand-update.apk");
        Request req = new Request.Builder().url(url).header("User-Agent", "ErrandAndroid/" + BuildConfig.VERSION_NAME).build();
        try (Response res = http.newCall(req).execute()) {
            if (res.code() != 200) throw new Exception(res.code() == 404 ? "下载链接已过期，请重试" : "下载失败（HTTP " + res.code() + "）");
            ResponseBody body = res.body();
            if (body == null) throw new Exception("下载失败（没有内容）");
            long len = body.contentLength();
            if (len > 0) total = len;
            if (len > MAX_BYTES) throw new Exception("安装包太大");
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = body.byteStream(); OutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[64 * 1024];
                long n = 0;
                int r;
                while ((r = in.read(buf)) != -1) {
                    n += r;
                    if (n > MAX_BYTES) throw new Exception("安装包太大");
                    md.update(buf, 0, r);
                    os.write(buf, 0, r);
                    received = n;
                }
            }
            String got = hex(md.digest());
            if (!got.equals(wantSha)) throw new Exception("安装包校验不对（下载不完整或被改过），请重试");
            if (size > 0 && out.length() != size) throw new Exception("安装包大小不对，请重试");
        }
        return out;
    }

    /** 包名一样、版本更新、签名和现在装的一样（不一样的话系统也会拒绝，但提前说清楚） */
    private void verify(File apk, long versionCode) throws Exception {
        PackageManager pm = activity.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo got = pm.getPackageArchiveInfo(apk.getPath(), flags);
        if (got == null) throw new Exception("下载的不是有效的安装包");
        if (!activity.getPackageName().equals(got.packageName)) throw new Exception("安装包不是 Awen");
        long v = PackageInfoCompat.getLongVersionCode(got);
        if (v != versionCode) throw new Exception("安装包版本和说明不一致");
        if (v <= currentVersionCode(activity)) throw new Exception("已经是最新版本");
        PackageInfo mine = pm.getPackageInfo(activity.getPackageName(), flags);
        if (!signers(got).equals(signers(mine)) || signers(got).isEmpty()) {
            throw new Exception("安装包签名和现在的 App 不一样，不能覆盖安装");
        }
    }

    @SuppressWarnings("deprecation")
    private static Set<String> signers(PackageInfo p) throws Exception {
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= 28) {
            sigs = p.signingInfo == null ? null : p.signingInfo.getApkContentsSigners();
        } else {
            sigs = p.signatures;
        }
        Set<String> out = new HashSet<>();
        if (sigs == null) return out;
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        for (Signature s : sigs) out.add(hex(md.digest(s.toByteArray())));
        return out;
    }

    static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(String.format(Locale.ROOT, "%02x", x));
        return sb.toString();
    }
}
