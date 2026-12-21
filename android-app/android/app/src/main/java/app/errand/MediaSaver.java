package app.errand;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * 保存图片 / 文件到手机：
 * - 长按网页里的图片弹“保存图片”（HitTestResult IMAGE_TYPE / SRC_IMAGE_ANCHOR_TYPE；图片包在链接里时优先存链接指向的原图）；
 * - WebView 的下载（DownloadListener，比如 &lt;a download&gt;）；
 * - 网页调用 window.ErrandAndroid.saveFile({url | data, name})（图片查看器的“保存”按钮）。
 * http(s) 地址由原生下载（带上 WebView 的 cookie 和 UA；Errand 的图片地址本身带 token / 签名）；
 * data: 直接解码；blob: 原生拿不到，交给网页读成 data: 再调 saveFile。
 * 图片存到 Pictures/Errand，视频存到 Movies/Errand，其它存到 Download/Errand。Android 10+ 用 MediaStore，不要权限；
 * 9 及以下要 WRITE_EXTERNAL_STORAGE（Manifest 里 maxSdkVersion=28）。
 */
final class MediaSaver {

    private static final String TAG = "MediaSaver";
    private static final long MAX_BYTES = 500L * 1024 * 1024;
    /** data: 地址整个在内存里解码，限制小一点（base64 约 4/3 倍） */
    private static final int MAX_DATA_CHARS = 80 * 1024 * 1024;

    interface Callback {
        /** 成功时 error 为 null，result 是 {name, mime, folder} */
        void done(JSONObject result, String error);
    }

    private final AppCompatActivity activity;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ActivityResultLauncher<String> storagePermission;
    private final List<Runnable> afterPermission = new ArrayList<>();
    private final List<Runnable> permissionDenied = new ArrayList<>();
    private WebView webView;
    /** WebView 的 UA（只能在主线程读，attach 时存下来给后台下载用） */
    private String userAgent;
    /** server.url 的源：只有发往它的请求才带 WebView 的 cookie */
    private String origin;

    MediaSaver(AppCompatActivity activity) {
        this.activity = activity;
        // 必须在 Activity STARTED 之前注册（MainActivity.onCreate 里创建）
        this.storagePermission = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            List<Runnable> todo = new ArrayList<>(granted ? afterPermission : permissionDenied);
            afterPermission.clear();
            permissionDenied.clear();
            for (Runnable r : todo) r.run();
        });
    }

    /** 接上长按菜单和下载监听 */
    void attach(WebView wv, String serverUrl) {
        this.webView = wv;
        this.userAgent = wv.getSettings().getUserAgentString();
        if (serverUrl != null) {
            Uri u = Uri.parse(serverUrl);
            origin = u.getScheme() + "://" + u.getEncodedAuthority();
        }
        wv.setOnLongClickListener(v -> onLongPress(wv));
        wv.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null) return;
            if (url.startsWith("blob:")) {
                saveBlobViaPage(url, null);
                return;
            }
            // 页面里任何下载都会走到这里：先问一下再存，别让网页悄悄往手机里写文件
            String name = guessName(url, contentDisposition, mimetype);
            if (activity.isFinishing()) return;
            new AlertDialog.Builder(activity)
                .setMessage("保存文件“" + name + "”？")
                .setPositiveButton("保存", (d, w) -> save(url, null, name, null))
                .setNegativeButton("取消", null)
                .show();
        });
    }

    // ---------------- 长按图片 ----------------

    private boolean onLongPress(WebView wv) {
        WebView.HitTestResult hit = wv.getHitTestResult();
        int type = hit.getType();
        if (type != WebView.HitTestResult.IMAGE_TYPE && type != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE) {
            return false; // 别的交给 WebView / 网页（文字选择、网页自己的长按菜单）
        }
        String src = hit.getExtra();
        if (src == null || src.isEmpty()) return false;
        if (type == WebView.HitTestResult.IMAGE_TYPE) {
            showMenu(src);
            return true;
        }
        // 图片包在链接里：拿链接地址，是同一个资源的原图（只差查询参数，比如 &v=preview）就存原图
        Handler h = new Handler(Looper.getMainLooper(), msg -> {
            String href = msg.getData() != null ? msg.getData().getString("url") : null;
            showMenu(pickOriginal(src, href));
            return true;
        });
        Message msg = h.obtainMessage();
        wv.requestFocusNodeHref(msg);
        return true;
    }

    static String pickOriginal(String src, String href) {
        if (href == null || href.isEmpty() || href.equals(src)) return src;
        if (src.startsWith("blob:") || src.startsWith("data:")) return href.startsWith("blob:") || href.startsWith("data:") ? href : src;
        if (href.startsWith("blob:")) return href;
        try {
            Uri a = Uri.parse(src);
            Uri b = Uri.parse(href);
            boolean same =
                a.getScheme() != null &&
                a.getScheme().equalsIgnoreCase(b.getScheme()) &&
                a.getHost() != null &&
                a.getHost().equalsIgnoreCase(b.getHost()) &&
                a.getPort() == b.getPort() &&
                a.getPath() != null &&
                a.getPath().equals(b.getPath());
            return same ? href : src;
        } catch (Exception e) {
            return src;
        }
    }

    private void showMenu(String url) {
        if (activity.isFinishing()) return;
        new AlertDialog.Builder(activity)
            .setItems(new String[] { "保存图片" }, (d, which) -> {
                if (url.startsWith("blob:")) saveBlobViaPage(url, null);
                else save(url, null, null, null);
            })
            .show();
    }

    /** blob: 只有网页能读：让网页读成 data: 再调 ErrandAndroid.saveFile（那边会弹提示） */
    private void saveBlobViaPage(String blobUrl, String name) {
        if (webView == null) return;
        String js =
            "(function(u,n){fetch(u).then(function(r){return r.blob()}).then(function(b){return new Promise(function(res,rej){" +
            "var f=new FileReader();f.onload=function(){res(f.result)};f.onerror=rej;f.readAsDataURL(b)})})" +
            ".then(function(d){return window.ErrandAndroid.saveFile({data:d,name:n})}).catch(function(){})})(" +
            JSONObject.quote(blobUrl) +
            "," +
            (name == null ? "null" : JSONObject.quote(name)) +
            ")";
        webView.evaluateJavascript(js, null);
    }

    // ---------------- 保存 ----------------

    /**
     * url（http/https/data:）和 data（data: URL）二选一；name 可空。完成后在主线程回调，并弹 Toast 提示。
     */
    void save(String url, String data, String name, Callback cb) {
        String src = data != null && !data.isEmpty() ? data : url;
        if (src == null || src.isEmpty()) {
            finish(cb, null, "没有要保存的地址");
            return;
        }
        boolean isData = src.startsWith("data:");
        if (!isData && !src.startsWith("https://") && !src.startsWith("http://")) {
            finish(cb, null, "不支持的地址");
            return;
        }
        if (isData && src.length() > MAX_DATA_CHARS) {
            finish(cb, null, "文件太大");
            return;
        }
        Runnable job = () -> io.execute(() -> {
            try {
                JSONObject r = isData ? saveDataUrl(src, name) : download(src, name);
                finish(cb, r, null);
            } catch (Throwable e) { // 含 OutOfMemoryError，别让 App 崩掉
                Log.w(TAG, "保存失败", e);
                finish(cb, null, e.getMessage() != null ? e.getMessage() : e.toString());
            }
        });
        if (
            Build.VERSION.SDK_INT < 29 &&
            ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
        ) {
            afterPermission.add(job);
            permissionDenied.add(() -> finish(cb, null, "没有存储权限"));
            if (afterPermission.size() == 1) storagePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        } else {
            job.run();
        }
    }

    private void finish(Callback cb, JSONObject r, String err) {
        activity.runOnUiThread(() -> {
            if (err != null) {
                Toast.makeText(activity, "保存失败：" + err, Toast.LENGTH_LONG).show();
            } else {
                Toast.makeText(activity, "已保存到 " + r.optString("folder") + "/" + r.optString("name"), Toast.LENGTH_SHORT).show();
            }
            if (cb != null) cb.done(r, err);
        });
    }

    private JSONObject saveDataUrl(String dataUrl, String name) throws Exception {
        int comma = dataUrl.indexOf(',');
        if (comma < 0) throw new IOException("data: 地址不对");
        String meta = dataUrl.substring(5, comma); // image/png;base64
        String mime = meta.split(";")[0];
        if (mime.isEmpty()) mime = "application/octet-stream";
        byte[] bytes = meta.endsWith(";base64")
            ? Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT)
            : Uri.decode(dataUrl.substring(comma + 1)).getBytes("UTF-8");
        return write(new ByteArrayInputStream(bytes), fixName(name, mime), mime);
    }

    /** 打开连接；重定向自己跟（最多 5 次），cookie 只带给 server.url 这个源，不会跟着重定向发到别的站 */
    private HttpURLConnection open(String url) throws Exception {
        for (int hop = 0; ; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(20_000);
            c.setReadTimeout(60_000);
            c.setInstanceFollowRedirects(false);
            if (origin != null && url.startsWith(origin + "/")) {
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) c.setRequestProperty("Cookie", cookie);
            }
            if (userAgent != null) c.setRequestProperty("User-Agent", userAgent);
            int code = c.getResponseCode();
            String loc = c.getHeaderField("Location");
            if (code < 300 || code > 308 || code == 304 || loc == null) return c;
            c.disconnect();
            if (hop >= 5) throw new IOException("重定向次数太多");
            url = new URL(new URL(url), loc).toString();
            if (!url.startsWith("https://") && !url.startsWith("http://")) throw new IOException("不支持的地址");
        }
    }

    private JSONObject download(String url, String name) throws Exception {
        HttpURLConnection c = open(url);
        try {
            int code = c.getResponseCode();
            if (code != 200) throw new IOException(code == 403 ? "链接已过期，请刷新页面再试" : "下载失败（HTTP " + code + "）");
            if (c.getContentLengthLong() > MAX_BYTES) throw new IOException("文件太大");
            String mime = c.getContentType();
            mime = mime == null ? "" : mime.split(";")[0].trim().toLowerCase(Locale.ROOT);
            if (mime.isEmpty() || mime.equals("application/octet-stream")) {
                String ext = MimeTypeMap.getFileExtensionFromUrl(name != null ? name : url);
                String guess = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
                mime = guess != null ? guess : "application/octet-stream";
            }
            String n = name != null && !name.isEmpty() ? name : guessName(url, c.getHeaderField("Content-Disposition"), mime);
            try (InputStream in = c.getInputStream()) {
                return write(in, fixName(n, mime), mime);
            }
        } finally {
            c.disconnect();
        }
    }

    /** 文件名：Errand 的 /api/file 取 path 参数的最后一段，否则按系统规则猜 */
    static String guessName(String url, String contentDisposition, String mime) {
        try {
            String p = Uri.parse(url).getQueryParameter("path");
            if (p != null && !p.isEmpty()) {
                String n = p.substring(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
                if (!n.isEmpty()) return n;
            }
        } catch (Exception ignored) {}
        return URLUtil.guessFileName(url, contentDisposition, mime);
    }

    /** 去掉不能用的字符；没有扩展名或扩展名和类型对不上时按类型补上 */
    static String fixName(String name, String mime) {
        String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
        if (n.isEmpty() || n.equals(".") || n.equals("..")) n = "errand-" + System.currentTimeMillis();
        if (n.length() > 120) n = n.substring(n.length() - 120);
        String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        int dot = n.lastIndexOf('.');
        String cur = dot > 0 ? n.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        if (ext != null && !cur.equals(ext)) {
            String curMime = cur.isEmpty() ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(cur);
            if (curMime == null || !curMime.equals(mime)) n = (dot > 0 ? n.substring(0, dot) : n) + "." + ext;
        }
        return n;
    }

    private JSONObject write(InputStream in, String name, String mime) throws Exception {
        boolean image = mime.startsWith("image/");
        boolean video = mime.startsWith("video/");
        String top = image ? Environment.DIRECTORY_PICTURES : video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS;
        String folder = top + "/Errand";
        String savedName = name;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver cr = activity.getContentResolver();
            Uri coll = image
                ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : video
                    ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                    : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, folder);
            cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri item = cr.insert(coll, cv);
            if (item == null) throw new IOException("系统相册不可写");
            // 重名时系统会自动改名（比如 a (1).jpg），提示里用真实的名字
            try (android.database.Cursor q = cr.query(item, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
                if (q != null && q.moveToFirst() && q.getString(0) != null) savedName = q.getString(0);
            } catch (Exception ignored) {}
            try {
                try (OutputStream out = cr.openOutputStream(item)) {
                    if (out == null) throw new IOException("系统相册不可写");
                    copy(in, out);
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(item, done, null, null);
            } catch (Exception e) {
                cr.delete(item, null, null);
                throw e;
            }
        } else {
            @SuppressWarnings("deprecation")
            File dir = new File(Environment.getExternalStoragePublicDirectory(top), "Errand");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("建不了目录 " + folder);
            File f = uniqueFile(dir, name);
            savedName = f.getName();
            try (OutputStream out = new FileOutputStream(f)) {
                copy(in, out);
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                throw e;
            }
            MediaScannerConnection.scanFile(activity, new String[] { f.getAbsolutePath() }, new String[] { mime }, null);
        }
        JSONObject r = new JSONObject();
        r.put("name", savedName);
        r.put("mime", mime);
        r.put("folder", folder);
        return r;
    }

    private static File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; f.exists(); i++) f = new File(dir, base + " (" + i + ")" + ext);
        return f;
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long total = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > MAX_BYTES) throw new IOException("文件太大");
            out.write(buf, 0, n);
        }
    }

    // ---------------- 分享（网页调用 window.ErrandAndroid.share） ----------------

    /** 分享时带的文件上限：超了只分享文字（链接） */
    private static final long SHARE_MAX_BYTES = 200L * 1024 * 1024;

    /**
     * 调起系统分享面板。url（http/https）给了就先下载到缓存目录（cache/share-out，每次清掉上一次的），带文件分享，text 一起带上；
     * 没给 url 就只分享 text。完成（分享面板弹出）后在主线程回调 {mode: file|text}。
     */
    void share(String url, String name, String text, String title, Callback cb) {
        String t = text == null ? "" : text;
        if (url == null || url.isEmpty()) {
            activity.runOnUiThread(() -> cb.done(openShare(null, null, t, title, "text"), null));
            return;
        }
        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            activity.runOnUiThread(() -> cb.done(null, "不支持的地址"));
            return;
        }
        io.execute(() -> {
            try {
                File dir = new File(activity.getCacheDir(), "share-out");
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                    f.delete();
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("建不了缓存目录");
                HttpURLConnection c = open(url);
                File out;
                String mime;
                try {
                    int code = c.getResponseCode();
                    if (code != 200) throw new IOException(code == 403 ? "链接已过期，请刷新页面再试" : code == 202 ? "视频还在处理，稍后再试" : "下载失败（HTTP " + code + "）");
                    if (c.getContentLengthLong() > SHARE_MAX_BYTES) throw new IOException("文件太大");
                    mime = c.getContentType();
                    mime = mime == null ? "" : mime.split(";")[0].trim().toLowerCase(Locale.ROOT);
                    if (mime.isEmpty()) mime = "application/octet-stream";
                    out = new File(dir, fixName(name, mime));
                    try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(out)) {
                        byte[] buf = new byte[64 * 1024];
                        long total = 0;
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            total += n;
                            if (total > SHARE_MAX_BYTES) throw new IOException("文件太大");
                            o.write(buf, 0, n);
                        }
                    }
                } finally {
                    c.disconnect();
                }
                Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", out);
                String m = mime;
                activity.runOnUiThread(() -> cb.done(openShare(uri, m, t, title, "file"), null));
            } catch (Throwable e) {
                Log.w(TAG, "分享失败", e);
                String err = e.getMessage() != null ? e.getMessage() : e.toString();
                activity.runOnUiThread(() -> cb.done(null, err));
            }
        });
    }

    private JSONObject openShare(Uri file, String mime, String text, String title, String mode) {
        Intent send = new Intent(Intent.ACTION_SEND);
        if (file != null) {
            send.setType(mime);
            send.putExtra(Intent.EXTRA_STREAM, file);
            send.setClipData(ClipData.newRawUri("", file));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            send.setType("text/plain");
        }
        if (!text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
        if (title != null && !title.isEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, title);
        Intent chooser = Intent.createChooser(send, title == null || title.isEmpty() ? "分享" : title);
        if (file != null) chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(chooser);
        JSONObject r = new JSONObject();
        try {
            r.put("mode", mode);
        } catch (Exception ignored) {}
        return r;
    }

    void shutdown() {
        io.shutdown();
    }
}
