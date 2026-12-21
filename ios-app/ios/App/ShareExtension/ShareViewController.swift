import UIKit
import UniformTypeIdentifiers

/// “分享 → Awen”：把图片、视频、文件拷进 App Group 共享目录（share/<id>/），文字和链接写进 manifest.json，
/// 然后唤起主 App（awen-share://share）。主 App 读出来交给网页（见 App/ShareInbox.swift）。只保留最近一次分享。
/// 不把大文件读进内存（分享扩展内存上限一百多 MB）：图片视频都用 loadFileRepresentation 直接拷文件。
@objc(ShareViewController)
class ShareViewController: UIViewController {
    static let appGroup = "group.app.errand.awen"
    private let label = UILabel()
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black.withAlphaComponent(0.25)
        let card = UIView()
        card.backgroundColor = UIColor(red: 0xF4 / 255, green: 0xEF / 255, blue: 0xE4 / 255, alpha: 1)
        card.layer.cornerRadius = 16
        card.translatesAutoresizingMaskIntoConstraints = false
        label.text = "正在交给 Awen…"
        label.textColor = UIColor(red: 0x1F / 255, green: 0x3A / 255, blue: 0x2E / 255, alpha: 1)
        label.font = .systemFont(ofSize: 16, weight: .medium)
        label.numberOfLines = 0
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(label)
        view.addSubview(card)
        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.widthAnchor.constraint(equalToConstant: 260),
            label.topAnchor.constraint(equalTo: card.topAnchor, constant: 24),
            label.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -24),
            label.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
            label.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16)
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { await self.collect() }
    }

    struct FileEntry: Codable {
        var name: String
        var mime: String
        var size: Int
        var file: String
    }
    struct Manifest: Codable {
        var id: String
        var text: String
        var subject: String
        var files: [FileEntry]
    }

    private func collect() async {
        guard let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroup)?
            .appendingPathComponent("share", isDirectory: true) else {
            return fail("Awen 没有共享目录（App Group 没配好）")
        }
        let id = String(Int(Date().timeIntervalSince1970 * 1000))
        let dir = base.appendingPathComponent(id, isDirectory: true)
        let fm = FileManager.default
        do { try fm.createDirectory(at: dir, withIntermediateDirectories: true) } catch { return fail("建目录失败：\(error.localizedDescription)") }

        var texts: [String] = []
        var subject = ""
        var files: [FileEntry] = []
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        for item in items {
            if subject.isEmpty, let t = item.attributedTitle?.string, !t.isEmpty { subject = t }
            if let t = item.attributedContentText?.string, !t.isEmpty { texts.append(t) }
            for p in item.attachments ?? [] {
                if let f = await copyFile(p, to: dir, index: files.count) {
                    files.append(f)
                } else if p.hasItemConformingToTypeIdentifier(UTType.url.identifier), let u = await loadURL(p), !u.isFileURL {
                    texts.append(u.absoluteString)
                } else if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), let t = await loadText(p) {
                    texts.append(t)
                }
            }
        }
        // 文字去重（有的 App 同时给 contentText 和 plainText）
        var seen = Set<String>()
        let text = texts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: "\n")
        guard !files.isEmpty || !text.isEmpty else {
            try? fm.removeItem(at: dir)
            return fail("没有能交给 Awen 的内容")
        }
        let m = Manifest(id: id, text: text, subject: subject, files: files)
        do {
            try JSONEncoder().encode(m).write(to: dir.appendingPathComponent("manifest.json"), options: .atomic)
        } catch {
            try? fm.removeItem(at: dir)
            return fail("保存失败：\(error.localizedDescription)")
        }
        // 新的一次写好了才删以前的（只保留最近一次分享；分享失败不会把还没看的上一次弄丢）
        if let old = try? fm.contentsOfDirectory(at: base, includingPropertiesForKeys: nil) {
            old.filter { $0.lastPathComponent != id }.forEach { try? fm.removeItem(at: $0) }
        }
        await MainActor.run {
            let opened = self.openApp(URL(string: "awen-share://share?id=\(id)")!)
            self.label.text = opened ? "已交给 Awen" : "已交给 Awen，打开 Awen 就能看到"
            DispatchQueue.main.asyncAfter(deadline: .now() + (opened ? 0.3 : 1.2)) {
                self.extensionContext?.completeRequest(returningItems: nil)
            }
        }
    }

    /// 图片 / 视频 / 其它文件：拷到共享目录。不是文件就返回 nil
    private func copyFile(_ p: NSItemProvider, to dir: URL, index: Int) async -> FileEntry? {
        let types: [UTType] = [.movie, .image, .pdf, .data]
        guard let type = types.first(where: { p.hasItemConformingToTypeIdentifier($0.identifier) }) else { return nil }
        // 链接、纯文字也 conforms to public.data：交给后面按文字处理
        if type == .data, p.hasItemConformingToTypeIdentifier(UTType.url.identifier) || p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            if !p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) { return nil }
        }
        let typeId = p.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: type) ?? false }) ?? type.identifier
        return await withCheckedContinuation { cont in
            _ = p.loadFileRepresentation(forTypeIdentifier: typeId) { url, _ in
                guard let url = url else { return cont.resume(returning: nil) }
                let ut = UTType(typeId) ?? UTType(filenameExtension: url.pathExtension) ?? .data
                let ext = url.pathExtension.isEmpty ? (ut.preferredFilenameExtension ?? "bin") : url.pathExtension
                let stored = "\(index).\(ext)"
                let dest = dir.appendingPathComponent(stored)
                do {
                    try FileManager.default.copyItem(at: url, to: dest)
                } catch {
                    return cont.resume(returning: nil)
                }
                let size = ((try? FileManager.default.attributesOfItem(atPath: dest.path))?[.size] as? NSNumber)?.intValue ?? 0
                let name = p.suggestedName.map { n in (n as NSString).pathExtension.isEmpty ? "\(n).\(ext)" : n } ?? url.lastPathComponent
                cont.resume(returning: FileEntry(name: name, mime: ut.preferredMIMEType ?? "application/octet-stream", size: size, file: stored))
            }
        }
    }

    private func loadURL(_ p: NSItemProvider) async -> URL? {
        await withCheckedContinuation { cont in
            p.loadItem(forTypeIdentifier: UTType.url.identifier) { v, _ in
                cont.resume(returning: (v as? URL) ?? (v as? String).flatMap(URL.init(string:)))
            }
        }
    }

    private func loadText(_ p: NSItemProvider) async -> String? {
        await withCheckedContinuation { cont in
            p.loadItem(forTypeIdentifier: UTType.plainText.identifier) { v, _ in
                cont.resume(returning: (v as? String) ?? (v as? Data).flatMap { String(data: $0, encoding: .utf8) })
            }
        }
    }

    /// 分享扩展不能直接用 UIApplication.shared：顺着响应链找到 UIApplication 再 open
    private func openApp(_ url: URL) -> Bool {
        var r: UIResponder? = self
        while let cur = r {
            if let app = cur as? UIApplication {
                app.open(url, options: [:], completionHandler: nil)
                return true
            }
            r = cur.next
        }
        return false
    }

    private func fail(_ msg: String) {
        DispatchQueue.main.async {
            self.label.text = msg
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                self.extensionContext?.completeRequest(returningItems: nil)
            }
        }
    }
}
