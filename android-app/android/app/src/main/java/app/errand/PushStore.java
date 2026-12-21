package app.errand;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Deque;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 推送相关的本地状态。推送令牌用 Android Keystore 里的 AES 密钥加密后再存进 SharedPreferences
 * （密钥不出硬件/系统密钥库，备份或拷走 prefs 文件也解不开）。
 */
final class PushStore {

    private static final String TAG = "ErrandPush";
    private static final String PREFS = "errand_push";
    private static final String KEY_ALIAS = "errand_push_token_key";
    private static final String K_TOKEN = "token";
    private static final String K_DEVICE_ID = "device_id";
    private static final String K_GUIDE_SHOWN = "guide_shown";
    private static final String K_AUTH_FAILED = "auth_failed";
    private static final String K_SEEN = "seen_ids";
    private static final int SEEN_MAX = 200;
    private static final String K_LAST_PUSH = "last_push_at";
    private static final String K_CHECKLIST_SHOWN = "checklist_shown";
    /** “稍后提醒”中的推送：snooze:<key> → 推送内容（JSON） */
    private static final String K_SNOOZE = "snooze:";

    private final SharedPreferences prefs;

    PushStore(Context context) {
        prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 本机安装的固定标识：首次用到时随机生成；卸载或清除数据后会变 */
    synchronized String deviceId() {
        String id = prefs.getString(K_DEVICE_ID, null);
        if (id == null) {
            id = UUID.randomUUID().toString();
            prefs.edit().putString(K_DEVICE_ID, id).apply();
        }
        return id;
    }

    synchronized String token() {
        String stored = prefs.getString(K_TOKEN, null);
        if (stored == null) {
            return null;
        }
        try {
            byte[] all = Base64.decode(stored, Base64.NO_WRAP);
            byte[] iv = Arrays.copyOfRange(all, 0, 12);
            byte[] ct = Arrays.copyOfRange(all, 12, all.length);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            return new String(c.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.w(TAG, "推送令牌解不开，当作没有", e);
            return null;
        }
    }

    synchronized void setToken(String token) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(token.getBytes(StandardCharsets.UTF_8));
        byte[] all = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, all, 0, iv.length);
        System.arraycopy(ct, 0, all, iv.length, ct.length);
        prefs.edit().putString(K_TOKEN, Base64.encodeToString(all, Base64.NO_WRAP)).putBoolean(K_AUTH_FAILED, false).apply();
    }

    synchronized void clearToken() {
        prefs.edit().remove(K_TOKEN).remove(K_AUTH_FAILED).apply();
    }

    boolean hasToken() {
        return prefs.contains(K_TOKEN);
    }

    boolean authFailed() {
        return prefs.getBoolean(K_AUTH_FAILED, false);
    }

    void setAuthFailed(boolean v) {
        prefs.edit().putBoolean(K_AUTH_FAILED, v).apply();
    }

    boolean guideShown() {
        return prefs.getBoolean(K_GUIDE_SHOWN, false);
    }

    void setGuideShown() {
        prefs.edit().putBoolean(K_GUIDE_SHOWN, true).putBoolean(K_CHECKLIST_SHOWN, true).apply();
    }

    /** 通知分两档后的“消息提醒设置”清单：已经开着推送的老用户升级后自动打开一次 */
    boolean checklistShown() {
        return prefs.getBoolean(K_CHECKLIST_SHOWN, false);
    }

    void setChecklistShown() {
        prefs.edit().putBoolean(K_CHECKLIST_SHOWN, true).apply();
    }

    /** 记下已经弹过通知的消息 id；返回 false 表示之前见过（服务端重发），不要再弹 */
    synchronized boolean markSeen(String id) {
        String raw = prefs.getString(K_SEEN, "");
        Deque<String> ids = new ArrayDeque<>();
        for (String s : raw.split("\n")) {
            if (!s.isEmpty()) {
                ids.addLast(s);
            }
        }
        if (ids.contains(id)) {
            return false;
        }
        ids.addLast(id);
        while (ids.size() > SEEN_MAX) {
            ids.removeFirst();
        }
        prefs.edit().putString(K_SEEN, String.join("\n", ids)).apply();
        return true;
    }

    long lastPushAt() {
        return prefs.getLong(K_LAST_PUSH, 0);
    }

    void setLastPushAt(long at) {
        prefs.edit().putLong(K_LAST_PUSH, at).apply();
    }

    void snooze(String key, String json) {
        prefs.edit().putString(K_SNOOZE + key, json).apply();
    }

    /** 到点了取出来（取了就删）；已经处理过（被 unsnooze）的返回 null */
    synchronized String takeSnoozed(String key) {
        String v = prefs.getString(K_SNOOZE + key, null);
        if (v != null) {
            prefs.edit().remove(K_SNOOZE + key).apply();
        }
        return v;
    }

    void unsnooze(String key) {
        if (key != null && !key.isEmpty() && prefs.contains(K_SNOOZE + key)) {
            prefs.edit().remove(K_SNOOZE + key).apply();
        }
    }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(
            new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return gen.generateKey();
    }
}
