import SwiftUI
import UIKit
import CoreHaptics
import QuartzCore
import OSLog

@MainActor
enum CoveyHaptics {
    private static let supported = CHHapticEngine.capabilitiesForHardware().supportsHaptics
    private static let impact = UIImpactFeedbackGenerator(style: .soft)
    private static let picker = UISelectionFeedbackGenerator()
    private static let notification = UINotificationFeedbackGenerator()
    private static let voiceImpact = UIImpactFeedbackGenerator(style: .heavy)
    private static let voiceDriver = VoiceHapticController(hardware: VoiceCoreHaptics())
    private static var voiceWanted = false
    private static var voiceWarmupScheduled = false
    private static var lastFeedback: CFTimeInterval = 0

    /// Every moment that may be felt, apart from the voice pulses below. Ordinary taps, switching pages,
    /// opening and closing, scrolling, copying and replies coming in stay still; the system's own controls
    /// and long-press menus bring their feedback with them.
    enum Moment {
        /// A message or a picture request leaves the composer.
        case sent
        /// The thinking slider passes a step under the finger.
        case sliderStep
        /// Something is permanently deleted, once, when it is confirmed.
        case deleted
        /// The camera recognized a sign-in code.
        case scanned
        /// A subscription took effect.
        case subscribed
        /// The action could not go through.
        case failed
    }

    static func play(_ moment: Moment) {
        guard shouldPlay() else { return }
        switch moment {
        case .sent, .deleted:
            impact.prepare()
            impact.impactOccurred()
        case .sliderStep:
            picker.prepare()
            picker.selectionChanged()
        case .scanned, .subscribed: notification.notificationOccurred(.success)
        case .failed: notification.notificationOccurred(.warning)
        }
    }

    static func prepareVoice() {
        guard supported else { return }
        voiceImpact.prepare()
        voiceWanted = true
        guard !voiceWarmupScheduled, voiceDriver.state == .idle else { return }
        voiceWarmupScheduled = true
        Task { @MainActor in
            voiceWarmupScheduled = false
            guard voiceWanted else { return }
            voiceDriver.prepare()
        }
    }

    static func suspendVoice() {
        guard supported else { return }
        voiceWanted = false
        voiceDriver.suspend()
    }

    static func voicePulse() {
        guard supported else { return }
        // Play an already-warm hardware pattern directly. UIKit's impact path is
        // only a fallback; do not hold a pulse until an asynchronous start finishes.
        if !voiceDriver.pulse() { voiceImpact.impactOccurred(intensity: 1.0) }
        voiceImpact.prepare()
        if voiceDriver.state == .idle { prepareVoice() }
    }

    #if DEBUG
    /// Explicit device diagnostic: two haptic pulses, no microphone or messages.
    static func diagnoseVoiceHardware() async {
        guard supported else { print("VOICE_HAPTIC_DIAGNOSTIC unsupported"); return }
        let deadline = CACurrentMediaTime() + 6
        while voiceDriver.state != .ready && CACurrentMediaTime() < deadline {
            prepareVoice()
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
        }
        guard voiceDriver.state == .ready else { print("VOICE_HAPTIC_DIAGNOSTIC not_ready"); return }
        let first = CACurrentMediaTime()
        let firstPlayed = voiceDriver.pulse()
        print("VOICE_HAPTIC_DIAGNOSTIC first played=\(firstPlayed) submit_ms=\((CACurrentMediaTime() - first) * 1000)")
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
        let wasReady = voiceDriver.state == .ready
        let second = CACurrentMediaTime()
        let secondPlayed = voiceDriver.pulse()
        print("VOICE_HAPTIC_DIAGNOSTIC idle5s ready=\(wasReady) played=\(secondPlayed) submit_ms=\((CACurrentMediaTime() - second) * 1000)")
    }
    #endif

    private static func shouldPlay() -> Bool {
        guard supported else { return false }
        let now = CACurrentMediaTime()
        guard now - lastFeedback >= 0.06 else { return false }
        lastFeedback = now
        return true
    }
}

/// Kept warm while chat is in the foreground; recording has already enabled
/// haptics through AVAudioSession. No sound events or microphone work run here.
@MainActor
private final class VoiceCoreHaptics: VoiceHapticHardware {
    var invalidated: (() -> Void)?
    private var engine: CHHapticEngine?
    private var player: (any CHHapticPatternPlayer)?
    private var generation = UUID()
    private let logger = Logger(subsystem: "com.cogniticteam.tora", category: "VoiceHapticHardware")

    func prepare(completion: @escaping @MainActor (Bool) -> Void) {
        guard UIApplication.shared.applicationState == .active else { completion(false); return }
        let request = UUID(); generation = request
        do {
            let current: CHHapticEngine
            if let engine { current = engine }
            else {
                current = try CHHapticEngine()
                current.playsHapticsOnly = true
                current.isAutoShutdownEnabled = false
                engine = current
                current.resetHandler = { [weak self, weak current] in
                    Task { @MainActor in
                        guard let self, let current, self.engine === current else { return }
                        self.generation = UUID(); self.player = nil; self.invalidated?()
                    }
                }
                current.stoppedHandler = { [weak self, weak current] reason in
                    Task { @MainActor in
                        guard let self, let current, self.engine === current else { return }
                        self.generation = UUID(); self.player = nil
                        self.logger.debug("engine_stopped reason=\(reason.rawValue, privacy: .public)")
                        self.invalidated?()
                    }
                }
            }
            current.start { [weak self, weak current] error in
                Task { @MainActor in
                    guard let self, let current, self.engine === current, self.generation == request else { completion(false); return }
                    guard error == nil else {
                        self.logger.error("engine_start_failed"); completion(false); return
                    }
                    do {
                        let event = CHHapticEvent(eventType: .hapticTransient, parameters: [
                            CHHapticEventParameter(parameterID: .hapticIntensity, value: 1),
                            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.45)
                        ], relativeTime: 0)
                        let pattern = try CHHapticPattern(events: [event], parameters: [])
                        self.player = try current.makePlayer(with: pattern)
                        self.logger.notice("engine_ready haptics_only=true")
                        completion(true)
                    } catch { self.player = nil; self.logger.error("player_prepare_failed"); completion(false) }
                }
            }
        } catch { logger.error("engine_create_failed"); completion(false) }
    }

    func play() throws {
        guard let player else { throw CocoaError(.featureUnsupported) }
        let began = CACurrentMediaTime()
        do { try player.start(atTime: CHHapticTimeImmediate) }
        catch { self.player = nil; logger.error("pulse_failed"); throw error }
        logger.debug("pulse_submitted api_ms=\((CACurrentMediaTime() - began) * 1000, privacy: .public)")
    }

    func suspend() {
        generation = UUID(); player = nil
        let previous = engine; engine = nil
        previous?.resetHandler = {}; previous?.stoppedHandler = { _ in }
        previous?.stop(completionHandler: nil)
    }
}

enum CoveyVoiceInteraction {
    static let holdDuration: TimeInterval = 0.10
}

enum CoveyMotion {
    static func page(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.9)
    }
}

enum CoveyColor {
    static let paper = paired(0xFFFFFF, 0x101010)
    static let chatCanvas = paired(0xFCFCFC, 0x101010)
    static let controlInk = paired(0x000000, 0xFFFFFF)
    static let controlFace = paired(0xFFFFFF, 0x111111)
    static let inputHint = paired(0x8B8B8B, 0xA1A1A1)
    /// Primary actions outside the composer are ink: new chat and the thinking slider.
    static let action = accent
    /// The composer's send button and caret.
    static let engaged = Color(.displayP3, red: 0.283, green: 0.627, blue: 0.953)
    static let selection = paired(0xE9E9E9, 0x2B2B2B)
    static let surface = paired(0xFFFFFF, 0x1B1B1B)
    static let surfaceBorder = paired(0xE5E5E5, 0x323232)
    static let authSecondary = paired(0x5D5D5D, 0xB6B6B6)
    static let guestBubble = paired(0xEEF2FF, 0x242C4B)
    static let guestText = paired(0x2E4ACE, 0xC2CDFF)
    static let sheet = paired(0xF5F5F5, 0x1F1F1F)
    static let ink = paired(0x0D0D0D, 0xF5F5F5)
    static let card = paired(0xF0F0F0, 0x2B2B2B)
    static let mist = paired(0xE5E5E5, 0x383838)
    static let voiceRecording = paired(0xD2D2D2, 0x202020)
    static let line = paired(0xDADADA, 0x444444)
    static let chrome = paired(0xEEEEEE, 0x303030)
    static let stone = paired(0x5D5D5D, 0xA5A5A5)
    static let faint = stone
    static let userBubble = paired(0xEDEDED, 0x2B2B2B)
    static let composer = paired(0xF2F2F2, 0x2B2B2B)
    static let settingsBackground = paired(0xF7F7F7, 0x111111)
    static let settingsCard = paired(0xFFFFFF, 0x222222)
    static let settingsSeparator = paired(0xEAEAEA, 0x343434)
    static let settingsSecondary = paired(0x60636C, 0xB1B1B5)
    static let settingsPlanSurface = paired(0xEDF0FA, 0x22293A)
    static let settingsPlanInk = paired(0x333E66, 0xD3DBFF)
    static let signInProviderSurface = paired(0xF5F5F6, 0x242425)
    static let danger = paired(0x333333, 0xE8E8E8)
    static let accent = paired(0x0D0D0D, 0xF5F5F5)
    static let accentForeground = paired(0xFFFFFF, 0x141414)
    static let accentText = ink
    static let brand = ink
    /// Covey's mark is black and white, like the text.
    static let mark = ink
    static let authPrimary = paired(0x1C1C1C, 0xFFFFFF)
    static let authPrimaryText = paired(0xFFFFFF, 0x141414)

    private static func paired(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((value >> 16) & 0xFF) / 255,
                green: CGFloat((value >> 8) & 0xFF) / 255,
                blue: CGFloat(value & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

private struct ComposerPicker: ViewModifier {
    var fill: Bool
    func body(content: Content) -> some View {
        content
            .font(.footnote.weight(.medium))
            .foregroundStyle(CoveyColor.ink)
            .frame(maxWidth: fill ? .infinity : nil)
            .padding(.horizontal, 10)
            .frame(minWidth: 44, minHeight: 32)
            .coveyGlass(.regular.tint(CoveyColor.accent.opacity(0.12)).interactive(), in: Capsule())
            .clipShape(Capsule())
            .frame(minHeight: 44)
            .contentShape([.interaction, .contextMenuPreview], Capsule())
    }
}

extension View {
    func coveyComposerPicker(fill: Bool = false) -> some View { modifier(ComposerPicker(fill: fill)) }
}

private struct AppWindowLayoutKey: EnvironmentKey {
    static let defaultValue = AppWindowLayout(width: 0)
}

extension EnvironmentValues {
    /// iPhone Duo's side strip, when the page has one.
    @Entry var sideRail: AppSideRail?
    var appWindowLayout: AppWindowLayout {
        get { self[AppWindowLayoutKey.self] }
        set { self[AppWindowLayoutKey.self] = newValue }
    }
}

struct CoveyPanelConfirmationKey: PreferenceKey {
    static let defaultValue = false

    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        let next = nextValue()
        value = value || next
    }
}

struct CoveyPanelBusyKey: PreferenceKey {
    static let defaultValue = false

    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        let next = nextValue()
        value = value || next
    }
}

enum CoveyLayout {
    static let pageInset: CGFloat = 22
    static let contentWidth: CGFloat = 680
    static let headerControlSize: CGFloat = 44
    static let headerInset: CGFloat = 20

    static func controlSize(_ rail: AppSideRail?) -> CGFloat { rail == nil ? headerControlSize : AppSideRail.controlSize }
    static let composerWidth: CGFloat = 692
    /// Cards and message bubbles share one corner.
    static let corner: CGFloat = 16
    static let composerInset: CGFloat = 24
    static let expandedComposerInset: CGFloat = 12
    static let composerBottomInset: CGFloat = 4
    static let messageSpacing: CGFloat = 30

    /// Controls sit right under a tall status bar; short ones (iPad, Home button phones) need air.
    static func headerTopInset(systemInset: CGFloat) -> CGFloat { systemInset >= 44 ? 0 : 8 }

    /// Distance from the bottom of the screen to the middle of the tab bar.
    static func tabBarCenter(bottomInset: CGFloat) -> CGFloat { max(36, bottomInset + 12) }
    /// Distance from the bottom of the screen to the composer while the tab bar shows.
    static func aboveTabBar(bottomInset: CGFloat) -> CGFloat { tabBarCenter(bottomInset: bottomInset) + 36 }
}

struct CoveyMark: View {
    var size: CGFloat = 22

    var body: some View {
        Image("CoveyMark")
            .resizable()
            .renderingMode(.template)
            .scaledToFit()
            .foregroundStyle(CoveyColor.mark)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct InkButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(isEnabled ? CoveyColor.accentForeground : CoveyColor.stone)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(isEnabled ? CoveyColor.accent : CoveyColor.mist, in: Capsule())
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.86 : 1)
    }
}

struct MistButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(isEnabled ? CoveyColor.ink : CoveyColor.stone)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(CoveyColor.paper, in: Capsule())
            .overlay { Capsule().strokeBorder(CoveyColor.line, lineWidth: 1).allowsHitTesting(false) }
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.72 : 1)
    }
}

struct MonochromeButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(CoveyColor.authPrimaryText)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(CoveyColor.authPrimary, in: Capsule())
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.8 : 1)
    }
}

extension View {
    /// Puts a page's round buttons in iPhone Duo's side strip, under the clock.
    func sideRailControls<Controls: View>(_ rail: AppSideRail?, @ViewBuilder _ controls: () -> Controls) -> some View {
        overlay {
            if let rail {
                controls()
                    .padding(.top, CGFloat(rail.controlsTop))
                    .padding(rail.isLeading ? .leading : .trailing, CGFloat(AppSideRail.margin))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: rail.isLeading ? .topLeading : .topTrailing)
                    .environment(\.layoutDirection, .leftToRight)
            }
        }
    }
}

struct SidebarHeaderButton: View {
    let usesOverlay: Bool
    let title: String
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if usesOverlay { CoveyGlyph(name: .menu, weight: 2.33) } else { Image(systemName: "sidebar.left") }
        }
        .buttonStyle(ChromeButtonStyle())
        .accessibilityLabel(title)
        .accessibilityIdentifier(identifier)
    }
}

struct ChromeButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.sideRail) private var rail

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 18, weight: .regular))
            .foregroundStyle(CoveyColor.ink)
            .frame(width: CoveyLayout.controlSize(rail), height: CoveyLayout.controlSize(rail))
            .contentShape(Rectangle())
            .coveyGlass(.regular.interactive(), in: Circle())
            .opacity(!isEnabled ? 0.35 : configuration.isPressed ? 0.65 : 1)
    }
}

/// Asks before a temporary chat ends, also from the search page and the drawer, which are on top of the root view.
struct TemporaryExitPresenter: UIViewRepresentable {
    @ObservedObject var model: AppModel

    func makeUIView(context: Context) -> CoveyErrorAlertPresenter.Anchor {
        let view = CoveyErrorAlertPresenter.Anchor()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: CoveyErrorAlertPresenter.Anchor, context: Context) {
        view.present(model.temporaryExit?.id) { [weak model] in
            guard let model, model.temporaryExit != nil else { return nil }
            let alert = UIAlertController(title: L10n.text("结束临时对话？"), message: L10n.text("这段对话会被删除，无法恢复。"), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: L10n.text("取消"), style: .cancel) { [weak model] _ in model?.answerTemporaryExit(false) })
            alert.addAction(UIAlertAction(title: L10n.text("结束并删除"), style: .destructive) { [weak model] _ in CoveyHaptics.play(.deleted); model?.answerTemporaryExit(true) })
            return alert
        }
    }

    static func dismantleUIView(_ view: CoveyErrorAlertPresenter.Anchor, coordinator: ()) { view.cancelPendingPresentation() }
}

struct CoveyErrorAlertPresenter: UIViewRepresentable {
    @ObservedObject var model: AppModel

    func makeUIView(context: Context) -> Anchor {
        let view = Anchor()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Anchor, context: Context) {
        view.schedulePresentation(for: model)
    }

    static func dismantleUIView(_ view: Anchor, coordinator: ()) {
        view.cancelPendingPresentation()
    }

    final class Anchor: UIView {
        private weak var sceneWindow: UIWindow?
        private var scheduledID: UUID?
        private var pending: Task<Void, Never>?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if let window { sceneWindow = window }
        }

        func schedulePresentation(for model: AppModel) {
            present(model.errorNotice?.id) { [weak model] in
                guard let model, let notice = model.errorNotice else { return nil }
                let id = notice.id
                let alert = UIAlertController(
                    title: notice.title,
                    message: notice.message,
                    preferredStyle: .alert
                )
                alert.addAction(UIAlertAction(title: notice.dismissTitle ?? L10n.text("关闭"), style: .cancel) { [weak model] _ in
                    model?.dismissError(id)
                })
                if notice.isAccountSuspension {
                    alert.addAction(UIAlertAction(title: L10n.text("发送申诉邮件"), style: .default) { [weak model] _ in
                        guard let draft = AppErrorNotice.appealDraft(for: model?.account) else { return }
                        UIApplication.shared.open(draft) { [weak model] opened in
                            // Without a mail app the address is copied instead.
                            if !opened { UIPasteboard.general.string = AppErrorNotice.appealEmail }
                            model?.keepAccountSuspension(id, addressCopied: !opened)
                        }
                    })
                    alert.addAction(UIAlertAction(title: notice.addressCopied ? L10n.text("已复制支持邮箱") : L10n.text("复制支持邮箱"), style: .default) { [weak model] _ in
                        UIPasteboard.general.string = AppErrorNotice.appealEmail
                        model?.keepAccountSuspension(id, addressCopied: true)
                    })
                }
                if notice.retry != nil {
                    alert.addAction(UIAlertAction(title: notice.retryTitle ?? L10n.text("重试"), style: .default) { [weak model] _ in
                        model?.dismissError(id, retry: true)
                    })
                }
                return alert
            }
        }

        /// Shows one alert per id over whatever is on screen, waiting for a moment when that is possible.
        func present(_ id: UUID?, _ alert: @escaping @MainActor () -> UIAlertController?) {
            guard id != scheduledID else { return }
            cancelPendingPresentation()
            scheduledID = id
            guard let id else { return }
            pending = Task { @MainActor [weak self] in
                while !Task.isCancelled {
                    guard let self, self.scheduledID == id else { return }
                    if let presenter = self.activePresenter {
                        guard let alert = alert() else { return }
                        presenter.present(alert, animated: true)
                        return
                    }
                    do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                }
            }
        }

        func cancelPendingPresentation() {
            pending?.cancel()
            pending = nil
        }

        private var activePresenter: UIViewController? {
            guard let sceneWindow, let scene = sceneWindow.windowScene, scene.activationState == .foregroundActive,
                  var presenter = (scene.keyWindow ?? sceneWindow).rootViewController, !(presenter is HoldsAlerts) else { return nil }
            while let next = presenter.presentedViewController {
                guard !(next is UIAlertController), !next.isBeingPresented, !next.isBeingDismissed else { return nil }
                presenter = next
            }
            guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed else { return nil }
            return presenter
        }
    }
}

private struct CoveyFeedback: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var displayedNotice: AppFeedbackNotice?
    @State private var isPresented = false
    @State private var isExiting = false

    var body: some View {
        Group {
            if let notice = displayedNotice {
                CoveyFeedbackCard(notice: notice)
                    .id(notice.id)
                    .opacity(isPresented ? 1 : 0)
                    .offset(y: isPresented || reduceMotion ? 0 : -40)
                    .allowsHitTesting(isPresented)
                    .onAppear {
                        guard model.feedbackNotice?.id == notice.id, !isExiting else { return }
                        withAnimation(reduceMotion ? .easeOut(duration: 0.14) : .spring(duration: 0.42, bounce: 0.2)) {
                            isPresented = true
                        }
                    }
            }
        }
        .onChange(of: model.feedbackNotice, initial: true) { _, notice in
            guard displayedNotice?.id != notice?.id, !isExiting else { return }
            guard let current = displayedNotice, isPresented else {
                displayedNotice = notice
                return
            }
            isExiting = true
            // Keep the card mounted until SwiftUI finishes drawing the exit.
            withAnimation(.easeInOut(duration: reduceMotion ? 0.16 : 0.34), completionCriteria: .removed) {
                isPresented = false
            } completion: {
                guard displayedNotice?.id == current.id else { return }
                displayedNotice = model.feedbackNotice
                isExiting = false
            }
        }
    }
}

private struct CoveyFeedbackCard: View {
    let notice: AppFeedbackNotice
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    var body: some View {
        HStack(spacing: 0) {
            Button { model.dismissFeedback(notice.id) } label: {
                Image(systemName: "xmark").font(.system(size: 8, weight: .black))
                    .foregroundStyle(CoveyColor.stone)
                    .frame(width: 17, height: 17)
                    .background(Color.primary.opacity(0.18), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.text("关闭提示"))
            Text(notice.message)
                .font(.body.weight(.semibold))
                .lineLimit(6)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 12)
            Spacer(minLength: 0)
        }
            .foregroundStyle(CoveyColor.ink)
            .padding(.leading, 4)
            .padding(.trailing, 20)
            .frame(maxWidth: 408, minHeight: 55)
            .coveyGlass(.regular.interactive(), in: RoundedRectangle(cornerRadius: 27.5, style: .continuous))
            .padding(.horizontal, 12)
            // Flicked up and away, like a system banner.
            .gesture(DragGesture(minimumDistance: 10).onEnded { if $0.translation.height < -10 { model.dismissFeedback(notice.id) } })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("app-feedback-toast")
            .accessibilityAction(named: L10n.text("关闭提示")) { model.dismissFeedback(notice.id) }
            .task(id: notice.id) {
                let duration = notice.remainingDuration(voiceOver: voiceOver)
                guard duration > 0 else { model.dismissFeedback(notice.id); return }
                UIAccessibility.post(notification: .announcement, argument: notice.message)
                do { try await Task.sleep(for: .seconds(duration)) } catch { return }
                guard !Task.isCancelled else { return }
                model.dismissFeedback(notice.id)
            }
    }
}

extension View {
    func coveyScreen() -> some View {
        background(CoveyColor.paper)
            .foregroundStyle(CoveyColor.ink)
            .toolbarBackground(CoveyColor.paper, for: .navigationBar)
    }

    func coveyPanel() -> some View {
        background(CoveyColor.sheet)
            .foregroundStyle(CoveyColor.ink)
            .toolbarBackground(CoveyColor.sheet, for: .navigationBar)
    }



    func coveyFeedback(isActive: Bool = true) -> some View {
        overlay {
            GeometryReader { geometry in
                if isActive {
                    CoveyFeedback()
                        .frame(maxWidth: .infinity, alignment: .top)
                        // Right under the status bar, over the page's own buttons.
                        .padding(.top, geometry.safeAreaInsets.top > 0 ? -3 : 12)
                }
            }
        }
    }
}
