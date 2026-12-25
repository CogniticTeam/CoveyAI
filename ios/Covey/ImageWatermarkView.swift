import SwiftUI

/// "AI 生成水印管理": whether pictures saved, shared or copied keep their readable mark. Inside the app they always do.
struct ImageWatermarkView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// What was asked for and is not answered yet; without an answer the switch goes back.
    @State private var pending: Bool?
    /// What the switch itself holds. A binding made anew with every redraw of the page made it miss quick taps.
    @State private var isOn = true
    @State private var reading = false
    @State private var failed = false
    /// The text being agreed to, kept as it was when shown.
    @State private var notice: ImageWatermark.Notice?
    /// Sent once the sheet is gone, so whatever comes next has room.
    @State private var agreed: ImageWatermark.Notice?

    private var visible: Bool { pending ?? model.imageWatermark?.visible ?? true }
    /// Off as soon as it is asked for, and back on without agreement.
    private var switchedOn: Bool { visible && notice == nil && agreed == nil }

    var body: some View {
        SettingsPage {
            VStack(spacing: 18) {
                WatermarkSample(marked: visible)
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: visible)
                Text(visible ? L10n.text("保存、分享和复制的图片带有“AI 生成”水印。") : L10n.text("保存、分享和复制的图片不带水印。公开发布时，请主动声明由 AI 生成。"))
                    .font(.subheadline).foregroundStyle(CoveyColor.settingsSecondary)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("watermark-state")
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)

            if model.imageWatermark != nil {
                SettingsGroup(footer: L10n.text("在 Covey 里查看时始终显示水印。文件信息中的 AI 生成标识会保留。设置对这个账号的所有设备生效。")) {
                    SettingsToggleRow(icon: "checkmark.seal", title: L10n.text("图片水印"), isOn: $isOn)
                        .disabled(pending != nil || !model.canUseAccount)
                        .accessibilityIdentifier("watermark-switch")
                }
            } else if reading {
                ProgressView().frame(maxWidth: .infinity, minHeight: 54).accessibilityLabel(L10n.text("正在处理…"))
            } else {
                VStack(spacing: 6) {
                    Text(failed ? L10n.text("无法读取水印设置") : L10n.text("水印设置暂未开放")).font(.subheadline).foregroundStyle(CoveyColor.settingsSecondary)
                    if failed {
                        Button(L10n.text("重试")) { CoveyHaptics.tap(); Task { await read() } }
                            .font(.body.weight(.medium)).frame(minWidth: 88, minHeight: 44).contentShape(Rectangle())
                            .accessibilityIdentifier("watermark-retry")
                    }
                }
                .frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(L10n.text("AI 生成水印管理"))
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: switchedOn, initial: true) { _, now in isOn = now }
        .onChange(of: isOn) { _, now in if now != switchedOn { change() } }
        // Read again on every visit, and in the new language after a switch.
        .task(id: model.owner + L10n.language.localeIdentifier) { pending = nil; notice = nil; agreed = nil; await read() }
        // On iPhone Duo the question stands in the middle; a sheet would sit at the bottom, or beside the hinge.
        .sheet(item: RootView.isDuoHardware ? .constant(nil) : $notice, onDismiss: answered) { shown in
            WatermarkNoticeText(notice: shown, agree: { agreed = shown; notice = nil }, cancel: { notice = nil })
                .modifier(WatermarkNoticeSheet())
        }
        .fullScreenCover(item: RootView.isDuoHardware ? $notice : .constant(nil), onDismiss: answered) { shown in
            WatermarkNoticeCard(notice: shown) { agrees in
                if agrees { agreed = shown }
                ask(nil)
            }
        }
    }

    private func answered() {
        guard let shown = agreed else { return }
        agreed = nil; apply(agreeingTo: shown)
    }

    private func change() {
        guard pending == nil, notice == nil, agreed == nil else { isOn = switchedOn; return }
        CoveyHaptics.selection()
        if visible { ask(model.imageWatermark?.notice) } else { apply(agreeingTo: nil) }
    }

    /// The card fades by itself, so the empty cover that carries it must not slide.
    private func ask(_ question: ImageWatermark.Notice?) {
        var transaction = Transaction(); transaction.disablesAnimations = RootView.isDuoHardware
        withTransaction(transaction) { notice = question }
    }

    private func apply(agreeingTo text: ImageWatermark.Notice?) {
        let requestedOwner = model.owner
        pending = text == nil
        Task { @MainActor in
            do {
                let outcome = try await model.changeImageWatermark(agreeingTo: text)
                pending = nil
                if outcome == .noticeChanged, model.owner == requestedOwner {
                    ask(model.imageWatermark?.notice)
                } else { CoveyHaptics.success() }
            } catch {
                pending = nil
                guard model.owner == requestedOwner else { return }
                // Taking it off starts again from the text; putting it back can simply be repeated.
                if text == nil { model.show(error, retry: { apply(agreeingTo: nil) }) } else { model.show(error) }
            }
        }
    }

    private func read() async {
        reading = true; failed = false
        defer { reading = false }
        do { try await model.refreshImageWatermark() }
        // Known already: it stays on screen, and changing it says what is wrong.
        catch { if !Task.isCancelled { failed = true } }
    }
}

/// The server's text word for word. It scrolls when it is longer than the screen; the two answers stay in place.
private struct WatermarkNoticeText: View {
    let notice: ImageWatermark.Notice
    var agree: () -> Void
    var cancel: () -> Void
    @State private var textHeight: CGFloat = 320
    @State private var answersHeight: CGFloat = 140

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(notice.title).font(.title3.weight(.semibold)).foregroundStyle(CoveyColor.ink).accessibilityAddTraits(.isHeader)
                Text(notice.body).font(.subheadline).lineSpacing(3).foregroundStyle(CoveyColor.stone)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24).padding(.top, 30).padding(.bottom, 20)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        // The settings panel's list margins reach in here and would indent the text further than the buttons.
        .contentMargins(.horizontal, 0, for: .scrollContent)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 10) {
                Button { CoveyHaptics.tap(); agree() } label: {
                    Text(L10n.text("确认去除")).font(.body.weight(.semibold)).foregroundStyle(CoveyColor.surface)
                        .frame(maxWidth: .infinity, minHeight: 50).background(CoveyColor.ink, in: Capsule()).contentShape(Capsule())
                }
                .accessibilityIdentifier("watermark-agree")
                Button { CoveyHaptics.tap(); cancel() } label: {
                    Text(L10n.text("取消")).font(.body.weight(.medium)).foregroundStyle(CoveyColor.ink)
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("watermark-cancel")
            }
            .buttonStyle(.plain)
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            .padding(.horizontal, 24).padding(.top, 12).padding(.bottom, 10)
            .background(CoveyColor.surface)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { answersHeight = $0 }
        }
        .preference(key: NoticeHeight.self, value: textHeight + answersHeight)
    }
}

private struct NoticeHeight: PreferenceKey {
    static let defaultValue: CGFloat = 460
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// As tall as its text, from the bottom.
private struct WatermarkNoticeSheet: ViewModifier {
    @State private var height = NoticeHeight.defaultValue
    func body(content: Content) -> some View {
        content
            .onPreferenceChange(NoticeHeight.self) { height = $0 }
            .presentationDetents([.height(height)])
            .presentationDragIndicator(.hidden)
            .presentationBackground(CoveyColor.surface)
    }
}

/// In the middle of the screen in every posture of iPhone Duo.
private struct WatermarkNoticeCard: View {
    let notice: ImageWatermark.Notice
    var answer: (Bool) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var height = NoticeHeight.defaultValue
    @State private var shown = false

    var body: some View {
        GeometryReader { screen in
            ZStack {
                Color.black.opacity(shown ? 0.3 : 0).contentShape(Rectangle()).onTapGesture { leave(false) }.accessibilityHidden(true)
                // As far from both sides as the strip with the clock is wide, so it is clear of it and still in the middle.
                WatermarkNoticeText(notice: notice, agree: { leave(true) }, cancel: { leave(false) })
                    .onPreferenceChange(NoticeHeight.self) { height = $0 }
                    .frame(width: min(400, screen.size.width - 2 * (AppSideRail.clearance + 8)), height: min(height + 8, screen.size.height - 48))
                    .background(CoveyColor.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 32, style: .continuous))
                    .scaleEffect(shown || reduceMotion ? 1 : 0.94)
                    .opacity(shown ? 1 : 0)
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { leave(false) }
            }
            .frame(width: screen.size.width, height: screen.size.height)
        }
        .ignoresSafeArea()
        .presentationBackground(.clear)
        .onAppear { withAnimation(.easeOut(duration: 0.2)) { shown = true } }
    }

    private func leave(_ agrees: Bool) {
        guard shown else { return }
        withAnimation(.easeIn(duration: 0.16)) { shown = false } completion: { answer(agrees) }
    }
}

/// A drawn picture with the mark in its corner, where the real one is.
private struct WatermarkSample: View {
    let marked: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        ZStack(alignment: .bottom) {
            CoveyColor.settingsCard
            Circle().fill(CoveyColor.ink.opacity(0.10)).frame(width: 26, height: 26).offset(x: 42, y: -78)
            Hills().fill(CoveyColor.ink.opacity(0.08)).frame(height: 84)
            Hills().fill(CoveyColor.ink.opacity(0.14)).frame(height: 52).scaleEffect(x: -1)
        }
        .frame(width: 200, height: 132)
        .overlay(alignment: .bottomTrailing) {
            Text(L10n.text("AI 生成")).font(.system(size: 11, weight: .semibold)).foregroundStyle(.white)
                .padding(.horizontal, 7).padding(.vertical, 4)
                .background(.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                .padding(9)
                .opacity(marked ? 1 : 0)
        }
        .clipShape(shape)
        .overlay { shape.strokeBorder(CoveyColor.settingsSeparator, lineWidth: 0.5) }
        .accessibilityHidden(true)
    }

    private struct Hills: Shape {
        func path(in rect: CGRect) -> Path {
            Path { path in
                path.move(to: CGPoint(x: 0, y: rect.maxY))
                path.addLine(to: CGPoint(x: 0, y: rect.height * 0.55))
                path.addCurve(to: CGPoint(x: rect.width * 0.55, y: rect.height * 0.5), control1: CGPoint(x: rect.width * 0.2, y: -rect.height * 0.1), control2: CGPoint(x: rect.width * 0.35, y: rect.height * 0.2))
                path.addCurve(to: CGPoint(x: rect.width, y: rect.height * 0.45), control1: CGPoint(x: rect.width * 0.72, y: rect.height * 0.75), control2: CGPoint(x: rect.width * 0.85, y: rect.height * 0.3))
                path.addLine(to: CGPoint(x: rect.width, y: rect.maxY))
                path.closeSubpath()
            }
        }
    }
}
