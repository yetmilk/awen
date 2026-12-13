package app.errand;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Log;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * 网页里点 <input type=file accept="image/*,video/*"> 时，弹出系统选择器：
 * 相册 / 文件，外加“拍照”“录像”两个入口（网页没写 capture 属性时，WebView 默认不给相机入口）。
 * 不需要 CAMERA 权限：拍照和录像交给系统相机应用完成。
 */
class ErrandWebChromeClient extends BridgeWebChromeClient {

    private static final String TAG = "ErrandFileChooser";

    private final Bridge bridge;
    private final ActivityResultLauncher<Intent> launcher;
    private ValueCallback<Uri[]> pendingCallback;
    private Uri pendingPhotoUri;
    private File pendingPhotoFile;

    ErrandWebChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        this.launcher = bridge.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            Uri[] uris = null;
            if (result.getResultCode() == Activity.RESULT_OK) {
                uris = parseResult(result.getData());
            }
            finish(uris);
        });
    }

    @Override
    public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams params) {
        if (pendingCallback != null) {
            pendingCallback.onReceiveValue(null); // 上一次没收尾的先结束掉，否则 WebView 不会再弹选择器
        }
        pendingCallback = filePathCallback;
        pendingPhotoUri = null;
        pendingPhotoFile = null;

        List<String> types = new ArrayList<>();
        for (String t : params.getAcceptTypes()) {
            if (t != null && t.trim().contains("/")) {
                types.add(t.trim());
            }
        }
        boolean anyType = types.isEmpty();
        boolean wantsImage = anyType || startsWithAny(types, "image/");
        boolean wantsVideo = anyType || startsWithAny(types, "video/");

        Intent content = new Intent(Intent.ACTION_GET_CONTENT);
        content.addCategory(Intent.CATEGORY_OPENABLE);
        if (types.size() == 1) {
            content.setType(types.get(0));
        } else {
            content.setType("*/*");
            if (types.size() > 1) {
                content.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            }
        }
        if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
            content.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }

        List<Intent> extra = new ArrayList<>();
        Activity activity = bridge.getActivity();
        if (wantsImage) {
            try {
                File dir = new File(activity.getCacheDir(), "camera");
                if (dir.exists() || dir.mkdirs()) {
                    pendingPhotoFile = new File(dir, "IMG_" + System.currentTimeMillis() + ".jpg");
                    pendingPhotoUri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", pendingPhotoFile);
                    Intent photo = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    photo.putExtra(MediaStore.EXTRA_OUTPUT, pendingPhotoUri);
                    photo.setClipData(ClipData.newRawUri("", pendingPhotoUri));
                    photo.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    if (photo.resolveActivity(activity.getPackageManager()) != null) {
                        extra.add(photo);
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "无法准备拍照", e);
                pendingPhotoUri = null;
                pendingPhotoFile = null;
            }
        }
        if (wantsVideo) {
            Intent video = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
            if (video.resolveActivity(activity.getPackageManager()) != null) {
                extra.add(video);
            }
        }

        Intent chooser = Intent.createChooser(content, null);
        if (!extra.isEmpty()) {
            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, extra.toArray(new Intent[0]));
        }
        try {
            launcher.launch(chooser);
        } catch (Exception e) {
            Log.e(TAG, "无法打开文件选择器", e);
            finish(null);
        }
        return true;
    }

    private Uri[] parseResult(Intent data) {
        if (data != null && data.getClipData() != null && data.getClipData().getItemCount() > 0) {
            ClipData clip = data.getClipData();
            List<Uri> uris = new ArrayList<>();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                // 拍照时 ClipData 里是我们自己给的输出地址，下面单独判断
                if (u != null && !u.equals(pendingPhotoUri)) {
                    uris.add(u);
                }
            }
            if (!uris.isEmpty()) {
                return uris.toArray(new Uri[0]);
            }
        }
        if (data != null && data.getData() != null && !data.getData().equals(pendingPhotoUri)) {
            return new Uri[] { data.getData() };
        }
        // 拍照：相机把照片写进了我们给的文件
        if (pendingPhotoFile != null && pendingPhotoFile.length() > 0) {
            return new Uri[] { pendingPhotoUri };
        }
        return null;
    }

    private void finish(Uri[] uris) {
        if (pendingCallback != null) {
            pendingCallback.onReceiveValue(uris);
            pendingCallback = null;
        }
    }

    private static boolean startsWithAny(List<String> types, String prefix) {
        for (String t : types) {
            if (t.startsWith(prefix) || t.equals("*/*")) {
                return true;
            }
        }
        return false;
    }
}
