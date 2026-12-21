import Foundation

/// 别的 App“分享 → Awen”的内容：分享扩展（ShareExtension）把文件拷进 App Group 共享目录 share/<id>/，
/// 最后写 manifest.json；主 App 回到前台 / 被 awen-share:// 唤起时读出来，交给网页（errand-share 事件）。
/// 网页按块读文件（readShareFile，base64），处理完调 finishShare 删掉。只保留最近一次分享。
final class ShareInbox {
    static let shared = ShareInbox()
    static let appGroup = "group.app.errand.awen"

    struct Manifest: Codable {
        struct File: Codable {
            var name: String
            var mime: String
            var size: Int
            var file: String
        }
        var id: String
        var text: String
        var subject: String
        var files: [File]
    }

    var root: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroup)?.appendingPathComponent("share", isDirectory: true)
    }

    private var lastDelivered: String?

    /// 最近一次、还没处理完的分享
    func latest() -> Manifest? {
        guard let root = root, let dirs = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { return nil }
        let manifests = dirs.compactMap { dir -> Manifest? in
            guard let data = try? Data(contentsOf: dir.appendingPathComponent("manifest.json")) else { return nil }
            return try? JSONDecoder().decode(Manifest.self, from: data)
        }
        return manifests.max { $0.id < $1.id }
    }

    /// 交给网页的格式（和安卓的 errand-share 一样，files[] 没有 url，改成 ios: true + index，用 readShareFile 读）
    func pendingDetail() -> [String: Any]? {
        guard let m = latest() else { return nil }
        lastDelivered = m.id
        return [
            "id": m.id,
            "text": m.text,
            "subject": m.subject,
            "files": m.files.enumerated().map { i, f in
                ["name": f.name, "mime": f.mime, "size": f.size, "index": i, "ios": true] as [String: Any]
            }
        ]
    }

    /// App 回到前台：有新的分享就发给网页（同一个 id 只发一次；网页那边也按 id 去重）
    func deliverIfPending() {
        guard let m = latest(), m.id != lastDelivered, let vc = PushCenter.shared.controller, let d = pendingDetail(),
              let json = try? JSONSerialization.data(withJSONObject: d), let s = String(data: json, encoding: .utf8) else { return }
        vc.run("window.__errandShare=\(s);window.dispatchEvent(new CustomEvent('errand-share',{detail:window.__errandShare}));")
    }

    func read(id: String, index: Int, offset: Int, length: Int) throws -> (Data, Int) {
        guard let m = latest(), m.id == id, index >= 0, index < m.files.count, let root = root else {
            throw PushError("这次分享的文件已经不在了，请重新分享")
        }
        let f = m.files[index]
        guard !f.file.contains("/"), !f.file.contains("..") else { throw PushError("文件名不对") }
        let url = root.appendingPathComponent(m.id, isDirectory: true).appendingPathComponent(f.file)
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
        try h.seek(toOffset: UInt64(max(0, offset)))
        let data = try h.read(upToCount: length) ?? Data()
        return (data, size)
    }

    func finish(id: String) {
        guard let root = root, !id.isEmpty, !id.contains("/"), !id.contains("..") else { return }
        try? FileManager.default.removeItem(at: root.appendingPathComponent(id, isDirectory: true))
    }
}
