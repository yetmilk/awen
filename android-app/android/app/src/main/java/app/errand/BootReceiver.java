package app.errand;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机、App 更新后，如果已经开启了推送，就把推送服务拉起来 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        PushStore store = new PushStore(context);
        if (store.token() != null && !store.authFailed()) {
            PushService.start(context);
        }
    }
}
