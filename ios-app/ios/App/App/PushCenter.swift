import UIKit
import UserNotifications
import Capacitor

/// APNs 推送：申请通知权限、拿设备令牌、处理“点开通知”。
/// 自己当 UNUserNotificationCenter 的 delegate（capacitor.config.json 里 ios.handleApplicationNotifications = false），
/// 在 AppDelegate 启动时就设好：冷启动点通知也能拿到要打开的地址。
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()

    /// 十六进制的 APNs 设备令牌（拿到过才有）
    private(set) var apnsToken: String?
    private var waiting: [(Result<String, Error>) -> Void] = []
    private var timeout: DispatchWorkItem?
    /// 点了通知、还没交给网页的地址（冷启动时网页还没加载）
    private var pendingOpen: String?
    weak var controller: AwenViewController?
    var serverURL: URL?

    private let registeredKey = "awen.push.relayRegistered"
    private let relayTokenKey = "awen.push.relayApnsToken"
    /// 网页已经把这台设备登记到 relay（setPushToken / clearPushToken）
    var relayRegistered: Bool {
        get { UserDefaults.standard.bool(forKey: registeredKey) }
        set {
            UserDefaults.standard.set(newValue, forKey: registeredKey)
            // 登记时记下这次交给 relay 的 APNs 令牌：以后令牌变了（换机恢复、系统重装），getPushStatus 报 tokenChanged，网页重新登记
            UserDefaults.standard.set(newValue ? apnsToken : nil, forKey: relayTokenKey)
        }
    }
    /// 已登记到 relay、但苹果给的令牌和登记时的不一样了
    var tokenChanged: Bool {
        guard relayRegistered, let now = apnsToken else { return false }
        return UserDefaults.standard.string(forKey: relayTokenKey) != now
    }

    /// 关掉推送：不再向苹果要通知（relay 那边网页会移除设备；同一个令牌再登记时 relay 也会清掉旧的）
    func unregister() {
        relayRegistered = false
        DispatchQueue.main.async { UIApplication.shared.unregisterForRemoteNotifications() }
    }

    func start() {
        UNUserNotificationCenter.current().delegate = self
        // 已经允许过通知：每次启动都重新注册，令牌变了也能拿到新的
        notificationsAllowed { ok in
            if ok { DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() } }
        }
    }

    func notificationsAllowed(_ done: @escaping (Bool) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            done(s.authorizationStatus == .authorized || s.authorizationStatus == .provisional || s.authorizationStatus == .ephemeral)
        }
    }

    /// 申请通知权限 + 注册 APNs，拿到设备令牌后回调
    func register(_ done: @escaping (Result<String, Error>) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, err in
            if let err = err { return done(.failure(err)) }
            guard granted else {
                return done(.failure(PushError("没有通知权限：到“设置 → Awen → 通知”里打开“允许通知”")))
            }
            DispatchQueue.main.async {
                self.waiting.append(done)
                self.timeout?.cancel()
                let t = DispatchWorkItem { [weak self] in
                    self?.finish(.failure(PushError("20 秒内没拿到苹果推送令牌：检查网络；模拟器和没有推送权限的签名拿不到")))
                }
                self.timeout = t
                DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: t)
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    func didRegister(token: Data) {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        DispatchQueue.main.async {
            self.apnsToken = hex
            self.finish(.success(hex))
        }
    }

    func didFail(error: Error) {
        DispatchQueue.main.async {
            self.finish(.failure(PushError("注册苹果推送失败：\(error.localizedDescription)")))
        }
    }

    private func finish(_ r: Result<String, Error>) {
        timeout?.cancel()
        timeout = nil
        let list = waiting
        waiting = []
        list.forEach { $0(r) }
    }

    // MARK: - 点开通知

    func takePendingOpen() -> String? {
        defer { pendingOpen = nil }
        return pendingOpen.flatMap(resolve)
    }

    /// 只认和 server.url 同源的地址（绝对地址或 / 开头的相对地址），别的忽略（只打开 App）
    func resolve(_ raw: String) -> String? {
        guard let base = serverURL, !raw.isEmpty, let u = URL(string: raw, relativeTo: base)?.absoluteURL else { return nil }
        guard u.scheme == base.scheme, u.host == base.host, u.port == base.port else { return nil }
        return u.absoluteString
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // App 在前台也弹横幅：网页会自己清掉正在看的那件事的通知
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        defer { completionHandler() }
        guard let raw = response.notification.request.content.userInfo["url"] as? String, !raw.isEmpty else { return }
        DispatchQueue.main.async {
            if let vc = self.controller, vc.webView?.url != nil, let url = self.resolve(raw) {
                vc.run("if (location.href !== \(AwenViewController.jsString(url))) location.href = \(AwenViewController.jsString(url));")
            } else {
                self.pendingOpen = raw
            }
        }
    }
}

struct PushError: LocalizedError {
    let message: String
    init(_ m: String) { message = m }
    var errorDescription: String? { message }
}
