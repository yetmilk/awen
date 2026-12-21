import UIKit
import Photos
import UserNotifications
import Capacitor

/// 网页通过 `window.ErrandIOS`（AwenViewController 注入的 shim）调用的原生能力。方法和返回值见 ios-app/README.md。
@objc(AwenNativePlugin)
public class AwenNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AwenNativePlugin"
    public let jsName = "AwenNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "registerPush", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPushToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPushToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPushStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getNotificationTags", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelNotifications", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readShareFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishShare", returnType: CAPPluginReturnPromise)
    ]

    // MARK: - 推送（APNs）

    @objc func registerPush(_ call: CAPPluginCall) {
        PushCenter.shared.register { result in
            switch result {
            case .failure(let err):
                call.reject(err.localizedDescription)
            case .success(let token):
                PushCenter.shared.notificationsAllowed { allowed in
                    call.resolve(DeviceInfo.describe(apnsToken: token, notificationsAllowed: allowed))
                }
            }
        }
    }

    @objc func setPushToken(_ call: CAPPluginCall) {
        let token = call.getString("token") ?? ""
        guard !token.isEmpty, token.count <= 4096 else { return call.reject("令牌无效") }
        PushCenter.shared.relayRegistered = true
        call.resolve()
    }

    @objc func clearPushToken(_ call: CAPPluginCall) {
        PushCenter.shared.unregister()
        call.resolve()
    }

    @objc func getPushStatus(_ call: CAPPluginCall) {
        PushCenter.shared.notificationsAllowed { allowed in
            let registered = PushCenter.shared.relayRegistered
            let hasApns = PushCenter.shared.apnsToken != nil
            call.resolve([
                "notificationsAllowed": allowed,
                "batteryUnrestricted": true,
                "serviceRunning": true,
                "connected": registered && hasApns,
                "hasToken": registered,
                "authFailed": false,
                "tokenChanged": PushCenter.shared.tokenChanged,
                "apnsEnv": DeviceInfo.apnsEnvironment
            ])
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let s: String
            if #available(iOS 16.0, *) { s = UIApplication.openNotificationSettingsURLString } else { s = UIApplication.openSettingsURLString }
            if let url = URL(string: s) { UIApplication.shared.open(url) }
            call.resolve()
        }
    }

    @objc func getNotificationTags(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getDeliveredNotifications { list in
            let tags = list.compactMap { $0.request.content.userInfo["tag"] as? String }
            call.resolve(["tags": Array(Set(tags))])
        }
    }

    @objc func cancelNotifications(_ call: CAPPluginCall) {
        let tags = Set((call.getArray("tags") ?? []).compactMap { $0 as? String })
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { list in
            let ids = list.filter { tags.contains($0.request.content.userInfo["tag"] as? String ?? "") }.map { $0.request.identifier }
            if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
            call.resolve(["removed": ids.count])
        }
    }

    // MARK: - 存图 / 存文件

    @objc func saveFile(_ call: CAPPluginCall) {
        let name = Self.safeName(call.getString("name") ?? "")
        if let data = call.getString("data"), data.hasPrefix("data:") {
            guard let (bytes, mime) = Self.decodeDataURL(data) else { return call.reject("data: 地址格式不对") }
            return save(bytes: bytes, mime: mime, name: name, call: call)
        }
        guard let raw = call.getString("url"), let url = URL(string: raw, relativeTo: bridge?.config.serverURL)?.absoluteURL,
              url.scheme == "https" || url.scheme == "http" else {
            return call.reject("没有可保存的地址")
        }
        var req = URLRequest(url: url)
        req.setValue(bridge?.webView?.customUserAgent, forHTTPHeaderField: "User-Agent")
        let server = bridge?.config.serverURL
        let sameOrigin = url.scheme == server?.scheme && url.host == server?.host && url.port == server?.port
        bridge?.webView?.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
            // 只给自己的服务器带 cookie（别的网站的图片不带），按 HTTPCookie 自己的规则（域名、路径、Secure）挑
            let mine = sameOrigin ? Self.cookies(cookies, for: url) : []
            if !mine.isEmpty {
                HTTPCookie.requestHeaderFields(with: mine).forEach { req.setValue($0.value, forHTTPHeaderField: $0.key) }
            }
            URLSession.shared.dataTask(with: req) { data, resp, err in
                guard let data = data, err == nil, (resp as? HTTPURLResponse)?.statusCode ?? 0 < 400 else {
                    return call.reject("下载失败：\(err?.localizedDescription ?? "服务器返回 \((resp as? HTTPURLResponse)?.statusCode ?? 0)")")
                }
                let mime = (resp as? HTTPURLResponse)?.mimeType ?? Self.mime(for: name)
                self.save(bytes: data, mime: mime, name: name.isEmpty ? Self.safeName(url.lastPathComponent) : name, call: call)
            }.resume()
        }
    }

    private func save(bytes: Data, mime: String, name: String, call: CAPPluginCall) {
        let isImage = mime.hasPrefix("image/")
        let isVideo = mime.hasPrefix("video/")
        let fileName = name.isEmpty ? "awen-\(Int(Date().timeIntervalSince1970)).\(isVideo ? "mp4" : isImage ? "jpg" : "bin")" : name
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("awen-save/\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        let cleanup = { try? FileManager.default.removeItem(at: tmp) }
        let file = tmp.appendingPathComponent(fileName)
        do { try bytes.write(to: file, options: .atomic) } catch { return call.reject("写临时文件失败：\(error.localizedDescription)") }

        guard isImage || isVideo else {
            // 其它文件：系统分享面板（“存储到文件”）
            return DispatchQueue.main.async {
                guard let vc = self.bridge?.viewController else { return call.reject("界面还没准备好") }
                let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                sheet.completionWithItemsHandler = { _, _, _, _ in cleanup() }
                sheet.popoverPresentationController?.sourceView = vc.view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.maxY - 40, width: 1, height: 1)
                vc.present(sheet, animated: true)
                call.resolve(["name": fileName, "mime": mime, "folder": "分享面板"])
            }
        }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                cleanup()
                return call.reject("没有相册权限：到“设置 → Awen → 照片”里允许“仅添加照片”")
            }
            PHPhotoLibrary.shared().performChanges({
                let req = PHAssetCreationRequest.forAsset()
                let opts = PHAssetResourceCreationOptions()
                opts.originalFilename = fileName
                req.addResource(with: isVideo ? .video : .photo, fileURL: file, options: opts)
            }) { ok, err in
                cleanup()
                if ok {
                    call.resolve(["name": fileName, "mime": mime, "folder": "相册"])
                } else {
                    call.reject("存进相册失败：\(err?.localizedDescription ?? "未知原因")")
                }
            }
        }
    }

    /// 按域名（点边界）、路径、Secure、过期时间挑出该带给这个地址的 cookie
    static func cookies(_ all: [HTTPCookie], for url: URL) -> [HTTPCookie] {
        guard let host = url.host?.lowercased() else { return [] }
        let path = url.path.isEmpty ? "/" : url.path
        return all.filter { c in
            let d = c.domain.lowercased()
            let domainOK = d.hasPrefix(".") ? (host == String(d.dropFirst()) || host.hasSuffix(d)) : host == d
            let pathOK = path.hasPrefix(c.path.isEmpty ? "/" : c.path)
            let secureOK = !c.isSecure || url.scheme == "https"
            let alive = c.expiresDate.map { $0 > Date() } ?? true
            return domainOK && pathOK && secureOK && alive
        }
    }

    static func safeName(_ s: String) -> String {
        let bad = CharacterSet(charactersIn: "/\\:\0")
        return String(s.components(separatedBy: bad).joined(separator: "_").prefix(120))
    }

    static func decodeDataURL(_ s: String) -> (Data, String)? {
        guard let comma = s.firstIndex(of: ",") else { return nil }
        let head = s[s.index(s.startIndex, offsetBy: 5)..<comma]
        let mime = head.split(separator: ";").first.map(String.init) ?? "application/octet-stream"
        let body = String(s[s.index(after: comma)...])
        if head.hasSuffix(";base64") {
            guard let d = Data(base64Encoded: body) else { return nil }
            return (d, mime.isEmpty ? "application/octet-stream" : mime)
        }
        guard let d = body.removingPercentEncoding?.data(using: .utf8) else { return nil }
        return (d, mime)
    }

    static func mime(for name: String) -> String {
        switch (name as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg": return "image/jpeg"
        case "png": return "image/png"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "heic": return "image/heic"
        case "mp4": return "video/mp4"
        case "mov": return "video/quicktime"
        default: return "application/octet-stream"
        }
    }

    // MARK: - 震动

    @objc func haptic(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            switch call.getString("style") ?? "light" {
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
            call.resolve()
        }
    }

    // MARK: - 冷启动时等着交给网页的东西（点开的通知地址、别的 App 分享来的内容）

    @objc func takePending(_ call: CAPPluginCall) {
        // pendingOpen / lastDelivered 都在主线程上读写
        DispatchQueue.main.async {
            var out: [String: Any] = [:]
            if let url = PushCenter.shared.takePendingOpen() { out["url"] = url }
            if let share = ShareInbox.shared.pendingDetail() { out["share"] = share }
            call.resolve(out)
        }
    }

    // MARK: - 分享

    @objc func readShareFile(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let index = call.getInt("index") ?? -1
        let offset = call.getInt("offset") ?? 0
        let length = min(max(call.getInt("length") ?? 0, 1), 4 * 1024 * 1024)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let (data, size) = try ShareInbox.shared.read(id: id, index: index, offset: offset, length: length)
                call.resolve(["data": data.base64EncodedString(), "size": size, "eof": offset + data.count >= size])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func finishShare(_ call: CAPPluginCall) {
        ShareInbox.shared.finish(id: call.getString("id") ?? "")
        call.resolve()
    }
}

/// 设备信息（registerPush 返回给网页，网页再交给 relay 登记）
enum DeviceInfo {
    static var deviceId: String {
        let key = "awen.deviceId"
        if let v = UserDefaults.standard.string(forKey: key) { return v }
        let v = UUID().uuidString.lowercased()
        UserDefaults.standard.set(v, forKey: key)
        return v
    }

    static var machine: String {
        #if targetEnvironment(simulator)
        return ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? "Simulator"
        #else
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        #endif
    }

    /// APNs 环境：Xcode 直接装的开发版是 sandbox；TestFlight / App Store 的包没有 embedded.mobileprovision（或写着 production），是 production
    static let apnsEnvironment: String = {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1) else { return "production" }
        guard let r = text.range(of: "<key>aps-environment</key>") else { return "production" }
        let rest = text[r.upperBound...].prefix(80)
        return rest.contains("development") ? "sandbox" : "production"
        #endif
    }()

    static func describe(apnsToken: String, notificationsAllowed: Bool) -> [String: Any] {
        let info = Bundle.main.infoDictionary ?? [:]
        return [
            "deviceId": deviceId,
            "platform": "ios",
            "brand": "Apple",
            "model": "\(UIDevice.current.model) (\(machine))",
            "osVersion": UIDevice.current.systemVersion,
            "appVersion": info["CFBundleShortVersionString"] as? String ?? "",
            "notificationsAllowed": notificationsAllowed,
            "apnsToken": apnsToken,
            "apnsEnv": apnsEnvironment,
            "bundleId": Bundle.main.bundleIdentifier ?? ""
        ]
    }
}
