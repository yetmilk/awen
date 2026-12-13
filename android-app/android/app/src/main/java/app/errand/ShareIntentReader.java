package app.errand;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.MimeTypeMap;
import androidx.core.content.IntentCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 把系统分享（ACTION_SEND / ACTION_SEND_MULTIPLE）里的文字和文件整理成交给网页的数据。
 *
 * 文件先拷进 App 缓存目录（分享方给的读取授权不一定一直有效），
 * 再给出同源地址 {server}/_capacitor_file_{绝对路径}：Capacitor 在 App 内直接拿本地文件应答这个地址，
 * 不会发到服务器，网页 fetch(url) 就能拿到 Blob。
 */
final class ShareIntentReader {

    private static final String TAG = "ErrandShare";
    private static final String SHARE_DIR = "errand-share";
    private static final String FILE_PROXY = "/_capacitor_file_";

    private ShareIntentReader() {}

    static boolean isShare(Intent intent) {
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    static JSONObject read(Context context, Intent intent, String localUrl) throws JSONException {
        JSONObject payload = new JSONObject();
        payload.put("id", String.valueOf(System.currentTimeMillis()));
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        payload.put("text", text != null ? text.toString() : "");
        payload.put("subject", subject != null ? subject : "");

        File root = new File(context.getCacheDir(), SHARE_DIR);
        deleteRecursively(root); // 只保留最近一次分享
        File dir = new File(root, payload.getString("id"));

        JSONArray files = new JSONArray();
        ContentResolver resolver = context.getContentResolver();
        int index = 0;
        for (Uri uri : collectUris(intent)) {
            if (!allowed(context, uri)) {
                Log.w(TAG, "拒绝分享来源 " + uri);
                continue;
            }
            try {
                String name = displayName(resolver, uri);
                String mime = resolver.getType(uri);
                if (mime == null || mime.isEmpty() || mime.endsWith("/*")) {
                    mime = guessMime(name, intent.getType());
                }
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new IOException("无法创建目录 " + dir);
                }
                File out = new File(dir, index + extensionFor(name, mime));
                long size = copy(resolver, uri, out);
                if (name == null || name.isEmpty()) {
                    name = out.getName();
                }
                JSONObject f = new JSONObject();
                f.put("name", name);
                f.put("mime", mime);
                f.put("size", size);
                f.put("url", localUrl + FILE_PROXY + out.getAbsolutePath());
                files.put(f);
                index++;
            } catch (Exception e) {
                Log.w(TAG, "跳过无法读取的分享文件 " + uri, e);
            }
        }
        payload.put("files", files);
        return payload;
    }

    private static List<Uri> collectUris(Intent intent) {
        Set<Uri> uris = new LinkedHashSet<>();
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            Uri one = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (one != null) {
                uris.add(one);
            }
        } else {
            ArrayList<Uri> many = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (many != null) {
                for (Uri u : many) {
                    if (u != null) {
                        uris.add(u);
                    }
                }
            }
        }
        // 有的应用只把文件放在 ClipData 里
        if (uris.isEmpty() && intent.getClipData() != null) {
            ClipData clip = intent.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) {
                    uris.add(u);
                }
            }
        }
        return new ArrayList<>(uris);
    }

    /**
     * 只接受别的应用的 content:// 地址。file:// 和指向本 App 自己的 ContentProvider（如 FileProvider）的地址一律拒绝：
     * 否则恶意应用可以把本 App 的私有文件（偏好设置、WebView 存储里的登录令牌）当成“图片”分享进来，交给网页上传。
     */
    static boolean allowed(Context context, Uri uri) {
        if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            return false;
        }
        String authority = uri.getAuthority();
        if (authority == null || authority.isEmpty()) {
            return false;
        }
        for (String a : authority.split(";")) {
            if (a.startsWith(context.getPackageName())) {
                return false;
            }
            // 自己的 provider 一定查得到；别的应用的可能因为“软件包可见性”查不到（返回 null），那种照常接受
            ProviderInfo info = context.getPackageManager().resolveContentProvider(a, 0);
            if (info != null && context.getPackageName().equals(info.packageName)) {
                return false;
            }
        }
        return true;
    }

    private static String displayName(ContentResolver resolver, Uri uri) {
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) {
                return c.getString(0);
            }
        } catch (Exception ignored) {
            // 有的提供方不支持查询，退回到路径最后一段
        }
        return uri.getLastPathSegment();
    }

    private static String guessMime(String name, String intentType) {
        String ext = name != null && name.lastIndexOf('.') >= 0 ? name.substring(name.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT) : "";
        String byExt = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        if (byExt != null) {
            return byExt;
        }
        if (intentType != null && !intentType.contains("*")) {
            return intentType;
        }
        return "application/octet-stream";
    }

    /** 磁盘上的文件名只用序号 + 扩展名，避免中文、空格等出现在地址里；原名放在 JSON 的 name 里 */
    private static String extensionFor(String name, String mime) {
        if (name != null) {
            int dot = name.lastIndexOf('.');
            if (dot >= 0 && dot < name.length() - 1) {
                String ext = name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
                if (ext.matches("[a-z0-9]{1,8}")) {
                    return "." + ext;
                }
            }
        }
        String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        return ext != null ? "." + ext : "";
    }

    private static long copy(ContentResolver resolver, Uri uri, File out) throws IOException {
        long total = 0;
        try (InputStream in = resolver.openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
            if (in == null) {
                throw new IOException("打不开 " + uri);
            }
            byte[] buf = new byte[256 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                os.write(buf, 0, n);
                total += n;
            }
        }
        return total;
    }

    private static void deleteRecursively(File f) {
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) {
                deleteRecursively(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
