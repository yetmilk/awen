import UIKit
import WebKit
import Capacitor

/// Awen 的主界面：Capacitor 的 WebView 套线上网页，外加
/// - `window.ErrandIOS`（页面脚本运行前注入，只在 server.url 这个源的主框架里）：推送、存图、分享、震动，见 ios-app/README.md；
/// - 左边缘右滑 = 返回：先问网页 `window.errandHandleBack()`（和安卓返回键同一个约定）；
/// - 切后台 / 锁屏 / 回前台：`window.__errandAppState` + `errand-app-state` 事件。
class AwenViewController: CAPBridgeViewController {
    private var observers: [NSObjectProtocol] = []

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AwenNativePlugin())
        guard let webView = webView, let bridge = bridge else { return }
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        PushCenter.shared.controller = self
        PushCenter.shared.serverURL = bridge.config.serverURL
        let origin = AwenViewController.origin(of: bridge.config.serverURL)
        let script = WKUserScript(source: AwenViewController.shimSource(origin: origin), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        webView.configuration.userContentController.addUserScript(script)

        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeBack(_:)))
        edge.edges = .left
        edge.cancelsTouchesInView = true
        webView.addGestureRecognizer(edge)

        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.setAppState("background")
        })
        observers.append(nc.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main) { [weak self] _ in
            self?.setAppState("locked")
        })
        observers.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.setAppState("foreground")
            ShareInbox.shared.deliverIfPending()
        })
        observers.append(nc.addObserver(forName: .capacitorOpenURL, object: nil, queue: .main) { note in
            if let url = (note.object as? [String: Any])?["url"] as? URL, url.host == "share" {
                ShareInbox.shared.deliverIfPending()
            }
        })
    }

    #if DEBUG
    /// 调试版：Safari“开发”菜单里能检查网页；启动参数 -AwenSelfTest 时定时把桥接自检结果打到控制台（scripts/sim-test.sh 用）
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if #available(iOS 16.4, *) { webView?.isInspectable = true }
        guard ProcessInfo.processInfo.arguments.contains("-AwenSelfTest"), !selfTestStarted else { return }
        selfTestStarted = true
        Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in self?.selfTest() }
    }
    private var selfTestStarted = false
    private func selfTest() {
        let js = """
        const A = window.ErrandIOS;
        const out = { origin: location.origin, ua: navigator.userAgent, ios: !!A, cap: !!window.Capacitor, vibrate: typeof navigator.vibrate,
          features: A && A.features, version: A && A.version, appState: window.__errandAppState || null, href: location.href };
        if (A) {
          out.push = await A.getPushStatus().catch(e => 'ERR ' + e.message);
          out.tags = await A.getNotificationTags().catch(e => 'ERR ' + e.message);
          await A.haptic('light').then(() => out.haptic = 'ok', e => out.haptic = 'ERR ' + e.message);
          const d = window.__errandShare;
          if (d) {
            out.share = { id: d.id, text: d.text, files: (d.files || []).map(f => f.name + ':' + f.mime + ':' + f.size) };
            if (d.files && d.files[0]) {
              const r = await A.readShareFile({ id: d.id, index: 0, offset: 0, length: 64 }).catch(e => ({ error: e.message }));
              out.shareRead = r.error ? 'ERR ' + r.error : atob(r.data).length + ' bytes eof=' + r.eof;
            }
          }
        }
        return JSON.stringify(out);
        """
        webView?.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): print("AWEN_SELFTEST \(v)")
            case .failure(let e): print("AWEN_SELFTEST_ERR \(e.localizedDescription)")
            }
        }
    }
    #endif

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    static func origin(of url: URL) -> String {
        var s = "\(url.scheme ?? "https")://\(url.host ?? "")"
        if let port = url.port { s += ":\(port)" }
        return s
    }

    @objc private func edgeBack(_ g: UIScreenEdgePanGestureRecognizer) {
        guard g.state == .ended, let view = g.view else { return }
        let t = g.translation(in: view)
        guard t.x > 60, abs(t.y) < t.x else { return }
        let js = "(function(){try{if(typeof window.errandHandleBack==='function')return !!window.errandHandleBack();}catch(e){}if(history.length>1){history.back();return true;}return false;})()"
        webView?.evaluateJavaScript(js, completionHandler: nil)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    private func setAppState(_ state: String) {
        let js = "window.__errandAppState='\(state)';window.dispatchEvent(new CustomEvent('errand-app-state',{detail:{state:'\(state)'}}));"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    /// 在页面里执行一段脚本（插件、分享用）
    func run(_ js: String) {
        DispatchQueue.main.async { self.webView?.evaluateJavaScript(js, completionHandler: nil) }
    }

    static func shimSource(origin: String) -> String {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? ""
        let build = Int(info["CFBundleVersion"] as? String ?? "") ?? 1
        let o = jsString(origin)
        return """
        (function () {
          if (window.ErrandIOS || location.origin !== \(o)) return;
          var call = function (m, opts) {
            var C = window.Capacitor;
            if (!C || typeof C.nativePromise !== 'function') return Promise.reject(new Error('App 还没准备好，稍后再试'));
            return C.nativePromise('AwenNative', m, opts || {});
          };
          var api = {
            isApp: true,
            platform: 'ios',
            version: \(jsString(version)),
            versionCode: \(build),
            features: ['notifications', 'saveFile', 'share', 'haptic', 'appState', 'apns'],
            registerPush: function () { return call('registerPush'); },
            setPushToken: function (token) { return call('setPushToken', { token: String(token || '') }); },
            clearPushToken: function () { return call('clearPushToken'); },
            getPushStatus: function () { return call('getPushStatus'); },
            openPushGuide: function () { return call('openSettings'); },
            getNotificationTags: function () { return call('getNotificationTags'); },
            cancelNotifications: function (tags) { return call('cancelNotifications', { tags: tags || [] }); },
            saveFile: function (o) { return call('saveFile', o || {}); },
            haptic: function (style) { return call('haptic', { style: style || 'light' }); },
            readShareFile: function (o) { return call('readShareFile', o || {}); },
            finishShare: function (id) { return call('finishShare', { id: String(id || '') }); }
          };
          // 冷启动时点开的通知、别的 App 分享来的内容：页面加载完向原生要一次
          var deliver = function () {
            call('takePending').then(function (r) {
              if (r && r.share) {
                window.__errandShare = r.share;
                window.dispatchEvent(new CustomEvent('errand-share', { detail: r.share }));
              }
              if (r && r.url && location.href !== r.url) location.href = r.url;
            }).catch(function () {});
          };
          if (document.readyState === 'complete') setTimeout(deliver, 0);
          else window.addEventListener('load', deliver);
          Object.defineProperty(window, 'ErrandIOS', { value: Object.freeze(api), configurable: false, writable: false });
          if (!navigator.vibrate) {
            try {
              navigator.vibrate = function (p) {
                var ms = Array.isArray(p) ? p[0] : p;
                if (ms) api.haptic(ms > 30 ? 'medium' : 'light').catch(function () {});
                return true;
              };
            } catch (e) {}
          }
        })();
        """
    }

    static func jsString(_ s: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: [s], options: [])
        let arr = data.flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        return String(arr.dropFirst().dropLast())
    }
}
