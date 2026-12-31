import SwiftUI
import AVFoundation

// Covey runs from iOS 18. What only iOS 26 has goes through here, and iOS 26 and later get exactly the system's own:
// Liquid Glass, bars that blur what scrolls under them, and recognition on the device.

/// Liquid Glass, described so that it can also be drawn on a system without it.
struct CoveyGlass {
    fileprivate var tint: Color?
    fileprivate var isInteractive = false
    static let regular = CoveyGlass()

    func tint(_ color: Color) -> CoveyGlass { var glass = self; glass.tint = color; return glass }
    func interactive() -> CoveyGlass { var glass = self; glass.isInteractive = true; return glass }

    @available(iOS 26.0, *) fileprivate var system: Glass {
        let glass = tint.map { Glass.regular.tint($0) } ?? .regular
        return isInteractive ? glass.interactive() : glass
    }
}

extension View {
    @ViewBuilder func coveyGlass<S: InsettableShape>(_ glass: CoveyGlass, in shape: S) -> some View {
        if #available(iOS 26.0, *) { glassEffect(glass.system, in: shape) }
        else { background { FrostedSurface(shape: shape, tint: glass.tint) } }
    }

    /// `fade` is the page's own color. On older systems scrolled text disappears into it behind the bar.
    @ViewBuilder func coveySafeAreaBar<Bar: View>(edge: VerticalEdge, fade: Color? = nil, @ViewBuilder bar: () -> Bar) -> some View {
        if #available(iOS 26.0, *) { safeAreaBar(edge: edge, spacing: 0, content: bar) }
        else {
            safeAreaInset(edge: edge, spacing: 0) {
                bar().background {
                    if let fade {
                        LinearGradient(stops: [.init(color: fade.opacity(0.96), location: 0), .init(color: fade.opacity(0.86), location: 0.7), .init(color: fade.opacity(0), location: 1)],
                                       startPoint: edge == .top ? .top : .bottom, endPoint: edge == .top ? .bottom : .top)
                            .padding(edge == .top ? .bottom : .top, -12)
                            .ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
            }
        }
    }

    @ViewBuilder func coveySoftTopEdge() -> some View {
        if #available(iOS 26.0, *) { scrollEdgeEffectStyle(.soft, for: .top) } else { self }
    }
}

extension ToolbarContent {
    /// For a toolbar button that brings its own surface.
    @ToolbarContentBuilder func withoutSharedGlass() -> some ToolbarContent {
        if #available(iOS 26.0, *) { sharedBackgroundVisibility(.hidden) } else { self }
    }
}

struct CoveyGlassContainer<Content: View>: View {
    let spacing: CGFloat
    @ViewBuilder var content: () -> Content
    var body: some View {
        if #available(iOS 26.0, *) { GlassEffectContainer(spacing: spacing, content: content) } else { content() }
    }
}

/// Frosted, with a hairline and a soft shadow, so a control stands off a white page as well as a black one.
private struct FrostedSurface<S: InsettableShape>: View {
    let shape: S
    let tint: Color?
    @Environment(\.accessibilityReduceTransparency) private var opaque

    var body: some View {
        ZStack {
            shape.fill(CoveyColor.surface).shadow(color: .black.opacity(0.07), radius: 10, y: 3).opacity(opaque ? 1 : 0.35)
            if !opaque { shape.fill(.ultraThinMaterial) }
            shape.fill(CoveyColor.surface.opacity(opaque ? 1 : 0.62))
            shape.strokeBorder(CoveyColor.surfaceBorder.opacity(0.8), lineWidth: 0.5)
            if let tint { shape.fill(tint) }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// The tab bar before iOS 26. The system's segmented control draws its lens differently there, so the pill is Covey's own.
struct FrostedTabBar: View {
    let tabs: [HomeTab]
    let selection: HomeTab
    let vertical: Bool
    let choose: (HomeTab) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { area in
            let count = CGFloat(max(1, tabs.count)), index = CGFloat(tabs.firstIndex(of: selection) ?? 0)
            let cell = vertical ? CGSize(width: area.size.width, height: area.size.height / count) : CGSize(width: area.size.width / count, height: area.size.height)
            let layout = vertical ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
            ZStack(alignment: .topLeading) {
                Capsule().fill(CoveyColor.selection).padding(3)
                    .frame(width: cell.width, height: cell.height)
                    .offset(x: vertical ? 0 : index * cell.width, y: vertical ? index * cell.height : 0)
                    .animation(reduceMotion ? nil : .spring(duration: 0.32, bounce: 0.16), value: selection)
                layout {
                    ForEach(tabs) { tab in
                        Button { choose(tab) } label: {
                            CoveyGlyph(name: tab.glyph, filled: tab == selection)
                                .frame(width: cell.width, height: cell.height).contentShape(Rectangle())
                        }
                        .buttonStyle(ComposerButtonStyle())
                        .accessibilityLabel(tab.title)
                        .accessibilityAddTraits(tab == selection ? .isSelected : [])
                        .accessibilityIdentifier("home-tab-" + String(tab.rawValue))
                    }
                }
            }
        }
        .foregroundStyle(CoveyColor.ink)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home-tabs")
    }
}

/// Recognition on the device needs iOS 26. Voice input itself works everywhere, through the Covey service.
@MainActor
enum OnDeviceSpeech {
    static func recorder(locale: String) -> any MobileAudioRecording {
        if #available(iOS 26.0, *) { return NativeSpeechRecorder(locale: locale) }
        return UnavailableSpeechRecorder()
    }

    /// A finished recording, for a voice message.
    static func transcribe(_ file: URL, locale: String) async throws -> String {
        guard #available(iOS 26.0, *) else { throw ChatError.invalidResponse(L10n.text("本地识别不支持此语言。")) }
        return try await NativeSpeechFile.transcribe(file, locale: locale)
    }
}

/// Settings restored from a newer iPhone can ask for recognition on the device. It says so instead of
/// sending the recording to a service the person did not choose.
@MainActor
private final class UnavailableSpeechRecorder: MobileAudioRecording {
    let recording = false, preparing = false, level = 0.0, elapsed = 0.0
    var completed: ((URL) -> Void)?
    var failed: ((String) -> Void)?
    var transcriptionCompleted: ((String) -> Void)?
    var partialTranscript: ((String) -> Void)?
    func requestPermission() async -> Bool { await AVAudioApplication.requestRecordPermission() }
    func start() async { failed?(L10n.text("本地识别不支持此语言。")) }
    func stop() {}
    func cancel() {}
}
