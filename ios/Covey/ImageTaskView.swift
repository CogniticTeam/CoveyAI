import ImageIO
import SwiftUI
import UIKit

/// Breathing dot shown while a job is being sent. Measured on the reference: 17 to 12 points every 1.33 seconds.
struct ImageWaitingDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let breath = reduceMotion ? 0 : (1 - cos(context.date.timeIntervalSinceReferenceDate * 2 * .pi / 1.33)) / 2
            Circle().fill(CoveyColor.action)
                .scaleEffect(1 - 0.3 * breath)
                .opacity(1 - 0.25 * breath)
        }
        .frame(width: 17, height: 17)
        .scaleEffect(shown || reduceMotion ? 1 : 0.01)
        .opacity(shown ? 1 : 0)
        .onAppear { withAnimation(.easeOut(duration: reduceMotion ? 0.15 : 0.3)) { shown = true } }
        .accessibilityHidden(true)
    }
}

/// Grid of dots with two slow patches of deeper color: what a picture in the making showed before the flock
/// (ImageFlock), kept for a device that gives out no graphics card.
struct ImageDotField: View {
    /// Start of the job, so scrolling away and back does not restart the drift.
    var since: Date
    var flows: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let pitch: CGFloat = 40 / 3
    private static let inset: CGFloat = 10
    private static let dot: CGFloat = 1.1

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 60, paused: reduceMotion || !flows)) { timeline in
            let time = reduceMotion ? 0 : max(0, timeline.date.timeIntervalSince(since))
            Canvas { context, size in
                let columns = Int((size.width - Self.inset * 2) / Self.pitch), rows = Int((size.height - Self.inset * 2) / Self.pitch)
                guard columns > 0, rows > 0 else { return }
                let left = (size.width - CGFloat(columns) * Self.pitch) / 2, top = (size.height - CGFloat(rows) * Self.pitch) / 2
                let patches = [Self.patch(at: UnitPoint(x: 0.27, y: 0.22), time: time, speed: 0.42, in: size),
                               Self.patch(at: UnitPoint(x: 0.76, y: 0.72), time: time, speed: 0.33, in: size)]
                var base = Path(), core = Path()
                for row in 0...rows {
                    for column in 0...columns {
                        // The corners stay empty, which rounds the field without a mask.
                        if (row == 0 || row == rows) && (column == 0 || column == columns) { continue }
                        let center = CGPoint(x: left + CGFloat(column) * Self.pitch, y: top + CGFloat(row) * Self.pitch)
                        base.addEllipse(in: Self.box(center, Self.dot))
                        let strength = patches.reduce(0) { best, patch in
                            max(best, 1 - hypot(center.x - patch.center.x, center.y - patch.center.y) / patch.radius)
                        }
                        if strength > 0 { core.addEllipse(in: Self.box(center, Self.dot * min(1, 0.25 + strength * 1.1))) }
                    }
                }
                context.fill(base, with: .color(CoveyColor.action.opacity(flows ? 0.3 : 0.2)))
                if flows { context.fill(core, with: .color(CoveyColor.action.opacity(0.72))) }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private static func box(_ center: CGPoint, _ radius: CGFloat) -> CGRect {
        CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
    }

    private static func patch(at rest: UnitPoint, time: Double, speed: Double, in size: CGSize) -> (center: CGPoint, radius: CGFloat) {
        let short = min(size.width, size.height)
        return (CGPoint(x: rest.x * size.width + sin(time * speed) * short * 0.16,
                        y: rest.y * size.height + sin(time * speed * 0.8) * short * 0.2),
                short * (0.17 + 0.06 * (1 - cos(time * speed * 1.4)) / 2))
    }
}

/// Small versions of pictures, decoded away from the main thread and dropped when memory runs short.
@MainActor
final class ImageThumbnails {
    static let shared = ImageThumbnails()
    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()

    func cached(_ key: String, pixels: Int) -> UIImage? { cache.object(forKey: "\(key)@\(pixels)" as NSString) }

    /// `key` must name the account as well as the image.
    func image(_ key: String, pixels: Int, load: @escaping @Sendable () async throws -> Data) async throws -> UIImage {
        if let ready = cached(key, pixels: pixels) { return ready }
        let data = try await load()
        let decoded = await Task.detached(priority: .userInitiated) { Self.decode(data, pixels: pixels) }.value
        try Task.checkCancellation()
        guard let decoded else { throw ChatError.invalidResponse(L10n.text("无法读取生成的图片。")) }
        cache.setObject(decoded, forKey: "\(key)@\(pixels)" as NSString, cost: Int(decoded.size.width * decoded.scale * decoded.size.height * decoded.scale * 4))
        return decoded
    }

    func clear() { cache.removeAllObjects() }

    nonisolated private static func decode(_ data: Data, pixels: Int) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: pixels
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// One job in the conversation: dot, the flock with an estimate of how far it is, real previews, then the picture.
/// Everything drawn follows `task`.
struct ImageTaskView: View {
    let task: ImageTask
    var preview: UIImage?
    var image: UIImage?
    /// The job ended while it was on screen, so the picture grows out of the dots. An old one is simply there.
    var arrives = true
    var open: () -> Void = {}
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The estimate in steps of ten, for people who have the screen read to them: not every change is worth saying.
    @State private var spoken: Int?

    static let width: CGFloat = 300
    static let radius: CGFloat = 24

    private var showsField: Bool { task.phase.isActive && task.phase != .preparing }
    /// Kept until the picture itself is drawn, or there would be an empty moment in between.
    private var showsFrame: Bool { showsField || task.phase == .completed }

    var body: some View {
        ZStack(alignment: .topLeading) {
            if showsFrame {
                frame.transition(.opacity)
            } else if task.phase == .preparing {
                ImageWaitingDot().transition(.identity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(!arrives ? nil : reduceMotion ? .easeOut(duration: 0.2) : .easeOut(duration: 0.6), value: image != nil)
        .animation(.easeInOut(duration: reduceMotion ? 0.2 : 0.35), value: preview)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(image == nil && showsPercent ? spoken.map { L10n.text("约 \("\($0)%")") } ?? "" : "")
        .accessibilityAddTraits(image == nil ? .updatesFrequently : [.isImage, .isButton])
        .accessibilityAction { if image != nil { open() } }
        .accessibilityIdentifier("image-task-" + task.phase.rawValue)
    }

    private var frame: some View {
        let shape = RoundedRectangle(cornerRadius: Self.radius, style: .continuous)
        return Color.clear
            .aspectRatio(task.aspect.ratio, contentMode: .fit)
            .overlay {
                if arrives || showsField {
                    ImageFlock(since: task.createdAt, start: task.phase == .queued || task.phase == .preparing ? nil : task.workBegan ?? task.createdAt,
                               quiet: task.phase == .queued || task.isReconnecting || task.isCancelling, leaving: image != nil)
                        .opacity(preview == nil && image == nil ? 1 : 0)
                } else if image == nil { CoveyColor.card }
            }
            .overlay {
                if let preview, image == nil {
                    // Still soft: a real preview, but not the finished picture.
                    Image(uiImage: preview).resizable().scaledToFill().blur(radius: 3).transition(.opacity)
                }
            }
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                        .transition(reduceMotion ? .opacity : .modifier(active: Reveal(progress: 0), identity: Reveal(progress: 1)))
                }
            }
            .clipShape(shape)
            .modifier(ImageZoomSource(id: "remote-" + (task.result?.id ?? task.id.uuidString)))
            .overlay(alignment: .bottomTrailing) { badge.padding(16) }
            .overlay(alignment: .bottomLeading) {
                // 100 only once the picture is drawn; it leaves with the flock.
                if arrives, showsPercent || image != nil {
                    ImagePercentBadge(task: task, done: image != nil) { spoken = $0 }
                        .padding(16).opacity(image == nil ? 1 : 0).accessibilityHidden(true)
                }
            }
            .frame(maxWidth: Self.width)
            .contentShape(shape)
            .onTapGesture { if image != nil { CoveyHaptics.tap(); open() } }
    }

    /// The work is under way, so there is something to estimate.
    private var showsPercent: Bool { showsField && task.phase != .queued && task.workBegan != nil }

    /// Words only for what the flock and the number cannot say.
    @ViewBuilder private var badge: some View {
        if image == nil, let text = badgeText {
            Text(text).font(.subheadline.weight(.medium)).foregroundStyle(CoveyColor.stone)
                .padding(.horizontal, 12).frame(minHeight: 37)
                .glassEffect(.regular, in: Capsule())
        }
    }

    private var badgeText: String? {
        if task.isCancelling { return L10n.text("正在停止…") }
        if task.isReconnecting { return L10n.text("正在重新连接…") }
        if task.phase == .queued { return L10n.text("排队中") }
        return task.phase == .previewing ? L10n.text("预览") : nil
    }

    private var label: String {
        if image != nil { return L10n.text("生成的图片") }
        return badgeText ?? (task.isEditing ? L10n.text("正在修改图片…") : L10n.text("正在生成图片…"))
    }

    /// Out of focus to sharp while it fades in over the flock.
    private struct Reveal: ViewModifier, Animatable {
        var progress: Double
        nonisolated var animatableData: Double { get { progress } set { progress = newValue } }
        func body(content: Content) -> some View { content.blur(radius: 22 * (1 - progress)).opacity(min(1, progress * 1.6)) }
    }
}

/// How far along the picture is thought to be: an estimate from the time such pictures take (ImageProgress), not the
/// service's word. Read a few times a second, drawn again only here.
private struct ImagePercentBadge: View {
    let task: ImageTask
    /// The picture is on screen.
    var done: Bool
    /// The value in steps of ten, when it reaches the next one.
    var step: (Int) -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { timeline in
            // A job that is being stopped keeps the number it had.
            let value = done ? 100 : ImageProgress.percent(task, now: timeline.date, advances: !task.isCancelling)
            Text(verbatim: "\(value)%").font(.subheadline.weight(.medium)).monospacedDigit().foregroundStyle(CoveyColor.stone)
                .padding(.horizontal, 12).frame(minHeight: 37)
                .glassEffect(.regular, in: Capsule())
                .onChange(of: value / 10, initial: true) { _, tens in step(tens * 10) }
                .accessibilityIdentifier("image-percent")
        }
    }
}
