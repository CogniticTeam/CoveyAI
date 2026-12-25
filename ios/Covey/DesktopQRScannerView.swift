import SwiftUI

/// Signs a computer in: scan the code on its screen, compare six digits, allow.
struct DesktopQRScannerView: View {
    private enum Phase: Equatable {
        case starting, scanning, checking
        case unavailable, denied, failed
        case confirming(AccountDataService.DesktopQRDetails), approving(AccountDataService.DesktopQRDetails)
        case expired, used, unreadable, allowed
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var camera = QRCameraController()
    @State private var phase = Phase.starting
    @State private var scanToken: String?
    @State private var showsWrongCode = false
    /// Codes the service turned down. One still on the computer's screen is not read again.
    @State private var spent: Set<String> = []

    private var cameraShows: Bool {
        switch phase {
        case .scanning, .checking, .confirming, .approving, .expired, .used, .unreadable, .allowed: true
        case .starting, .unavailable, .denied, .failed: false
        }
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if cameraShows {
                QRCameraPreview(camera: camera).ignoresSafeArea().accessibilityHidden(true)
                QRScanFrame(found: phase == .scanning ? nil : camera.codeFrame, dimmed: phase != .scanning && phase != .checking)
                    .accessibilityHidden(true)
            }
            content
        }
        .overlay(alignment: .top) { topBar }
        // Everything lies over the camera picture, so the page is dark in both appearances.
        .environment(\.colorScheme, .dark)
        .preferredColorScheme(.dark)
        .animation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.38, bounce: 0.12), value: phase)
        .coveyFeedback()
        .task { await start() }
        .task(id: scanToken) { await inspect() }
        .onChange(of: scenePhase) { _, value in
            // Back from the system settings with the camera allowed.
            if value == .active, phase == .denied { Task { await start() } }
        }
        .onChange(of: camera.failed) { _, failed in if failed, phase == .scanning || phase == .starting { phase = .failed } }
        .onChange(of: model.identityGeneration) { _, _ in dismiss() }
        .onDisappear { camera.stop() }
    }

    private var topBar: some View {
        ZStack {
            Text(L10n.text("扫码登录")).font(.body.weight(.medium)).foregroundStyle(.white)
                .accessibilityAddTraits(.isHeader)
            HStack {
                if camera.hasTorch && phase == .scanning {
                    Button { CoveyHaptics.tap(); camera.setTorch(!camera.torchOn) } label: {
                        Image(systemName: camera.torchOn ? "flashlight.on.fill" : "flashlight.off.fill")
                    }
                    .buttonStyle(ChromeButtonStyle())
                    .accessibilityLabel(L10n.text("手电筒"))
                    .accessibilityValue(camera.torchOn ? L10n.text("已开启") : L10n.text("已关闭"))
                    .accessibilityIdentifier("desktop-qr-torch")
                }
                Spacer()
                Button { CoveyHaptics.tap(); dismiss() } label: { CoveyGlyph(name: .close) }
                    .buttonStyle(ChromeButtonStyle())
                    .accessibilityLabel(L10n.text("关闭"))
                    .accessibilityIdentifier("panel-close")
            }
        }
        .frame(height: CoveyLayout.headerControlSize)
        .padding(.horizontal, CoveyLayout.headerInset)
        .padding(.top, 8)
    }

    @ViewBuilder private var content: some View {
        switch phase {
        case .starting:
            ProgressView().tint(.white)
        case .scanning, .checking:
            GeometryReader { geometry in
                VStack(spacing: 6) {
                    Text(L10n.text("扫描电脑上的登录二维码")).font(.body.weight(.medium)).foregroundStyle(.white)
                    Group {
                        if phase == .checking { Text(L10n.text("正在核对…")) }
                        else if showsWrongCode { Text(L10n.text("这不是 Covey 的登录二维码")) }
                        else { Text(L10n.text("在 Covey 桌面版的登录页打开扫码登录")) }
                    }
                    .font(.subheadline).foregroundStyle(.white.opacity(0.7))
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 32)
                .frame(maxWidth: .infinity)
                .padding(.top, QRScanFrame.rect(in: geometry.size).maxY + 28)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("desktop-qr-hint")
        case .unavailable:
            notice("camera", L10n.text("当前设备没有可用相机。"))
        case .denied:
            notice("camera", L10n.text("需要相机权限才能扫码"), detail: L10n.text("在系统设置中允许 Covey 使用相机。"), action: L10n.text("前往设置")) {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
        case .failed:
            notice("camera", L10n.text("相机暂时无法使用"), detail: L10n.text("请关闭其他正在使用相机的 App，然后重试。"), action: L10n.text("重试")) { Task { await start() } }
        case let .confirming(details), let .approving(details):
            card { confirmation(details) }
        case .expired:
            card { outcome("clock", L10n.text("二维码已过期"), detail: L10n.text("在电脑上刷新二维码后重新扫描。")) }
        case .used:
            card { outcome("exclamationmark.circle", L10n.text("二维码已被使用"), detail: L10n.text("在电脑上刷新二维码后重新扫描。")) }
        case .unreadable:
            card { outcome("exclamationmark.circle", L10n.text("暂时无法核对二维码")) }
        case .allowed:
            card {
                VStack(spacing: 14) {
                    CoveyGlyph(name: .check, size: 34, weight: 3).foregroundStyle(CoveyColor.accentForeground)
                        .frame(width: 64, height: 64).background(CoveyColor.accent, in: Circle())
                    Text(L10n.text("已允许 Desktop 登录")).font(.title3.weight(.semibold)).multilineTextAlignment(.center)
                }
                .padding(.vertical, 20)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("desktop-qr-allowed")
            }
        }
    }

    private func notice(_ symbol: String, _ title: String, detail: String? = nil, action: String? = nil,
                        perform: @escaping () -> Void = {}) -> some View {
        VStack(spacing: 10) {
            Image(systemName: symbol).font(.system(size: 34, weight: .regular)).padding(.bottom, 6).accessibilityHidden(true)
            Text(title).font(.title3.weight(.semibold))
            if let detail { Text(detail).font(.subheadline).foregroundStyle(.white.opacity(0.7)) }
            if let action {
                Button(action) { CoveyHaptics.tap(); perform() }
                    .buttonStyle(InkButtonStyle()).fixedSize().padding(.top, 14)
                    .accessibilityIdentifier("desktop-qr-notice-action")
            }
        }
        .foregroundStyle(.white)
        .multilineTextAlignment(.center)
        .padding(32)
        .frame(maxWidth: 420)
    }

    /// Rises over the stilled camera picture.
    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        let inside = content().padding(24).frame(maxWidth: .infinity)
        return ViewThatFits(in: .vertical) {
            inside
            ScrollView { inside }
        }
        .foregroundStyle(CoveyColor.ink)
        .background(CoveyColor.surface, in: RoundedRectangle(cornerRadius: 32, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 32, style: .continuous).strokeBorder(CoveyColor.surfaceBorder, lineWidth: 1).allowsHitTesting(false) }
        .frame(maxWidth: 420)
        .padding(.horizontal, 12).padding(.top, 68).padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
    }

    private func confirmation(_ details: AccountDataService.DesktopQRDetails) -> some View {
        let missing = details.canApprove == false ? details.providerName : nil
        return VStack(spacing: 0) {
            Text(L10n.text("允许这台电脑登录？")).font(.title3.weight(.semibold))
            Text(missing.map { L10n.text("请先用 \($0) 登录 Covey") } ?? L10n.text("核对 Desktop 上显示的验证码"))
                .font(.subheadline).foregroundStyle(CoveyColor.stone).padding(.top, 6)
            if missing == nil {
                HStack(spacing: 6) {
                    ForEach(Array(details.code.enumerated()), id: \.offset) { index, digit in
                        Text(String(digit)).font(.system(size: 26, weight: .semibold, design: .rounded)).monospacedDigit()
                            .frame(maxWidth: 44, minHeight: 54)
                            .background(CoveyColor.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .padding(.leading, index == details.code.count / 2 ? 10 : 0)
                    }
                }
                .environment(\.layoutDirection, .leftToRight)
                .padding(.top, 22)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(details.code.map(String.init).joined(separator: " "))
                .accessibilityIdentifier("desktop-qr-code")
                HStack(spacing: 8) {
                    AccountAvatar(profile: model.account, size: 24)
                    Text(model.account?.email ?? model.account?.displayName ?? "").font(.subheadline)
                        .foregroundStyle(CoveyColor.stone).lineLimit(1).truncationMode(.middle)
                }
                .padding(.top, 18)
                .accessibilityElement(children: .combine)
            }
            VStack(spacing: 8) {
                if missing == nil {
                    Button { Task { await approve(details) } } label: {
                        ZStack {
                            Text(L10n.text("允许登录")).opacity(phase == .approving(details) ? 0 : 1)
                            if phase == .approving(details) { ProgressView().tint(CoveyColor.accentForeground) }
                        }
                    }
                    .buttonStyle(InkButtonStyle())
                    .disabled(!model.canUseAccount)
                    .accessibilityIdentifier("desktop-qr-approve")
                }
                Button(missing == nil ? L10n.text("取消") : L10n.text("关闭")) { CoveyHaptics.tap(); dismiss() }
                    .buttonStyle(MistButtonStyle())
                    .accessibilityIdentifier("desktop-qr-cancel")
            }
            .allowsHitTesting(phase != .approving(details))
            .padding(.top, 24)
        }
        .multilineTextAlignment(.center)
    }

    private func outcome(_ symbol: String, _ title: String, detail: String? = nil) -> some View {
        VStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 30)).padding(.bottom, 4).accessibilityHidden(true)
            Text(title).font(.title3.weight(.semibold))
            if let detail { Text(detail).font(.subheadline).foregroundStyle(CoveyColor.stone) }
            Button(L10n.text("重新扫描")) { CoveyHaptics.tap(); rescan() }
                .buttonStyle(InkButtonStyle()).padding(.top, 16)
                .accessibilityIdentifier("desktop-qr-rescan")
        }
        .multilineTextAlignment(.center)
    }

    private func start() async {
        phase = .starting
        camera.onCode = { receive($0) }
        switch await camera.start() {
        case .running: phase = .scanning
        case .denied: phase = .denied
        case .unavailable: phase = .unavailable
        case .failed: phase = .failed
        }
    }

    /// True once a Covey sign-in code was read, which stills the picture.
    private func receive(_ payload: String) -> Bool {
        guard phase == .scanning else { return false }
        guard let token = DesktopQRCode.token(from: payload) else {
            if !showsWrongCode {
                showsWrongCode = true
                CoveyHaptics.warning()
                UIAccessibility.post(notification: .announcement, argument: L10n.text("这不是 Covey 的登录二维码"))
            }
            return false
        }
        guard !spent.contains(token) else { return false }
        CoveyHaptics.success()
        showsWrongCode = false
        phase = .checking
        scanToken = token
        return true
    }

    private func rescan() {
        scanToken = nil
        showsWrongCode = false
        Task { await start() }
    }

    private func inspect() async {
        guard let scanToken else { return }
        let identity = model.identityGeneration
        do {
            let details = try await model.accountDataService().inspectDesktopQR(scanToken)
            guard !Task.isCancelled, model.identityGeneration == identity, phase == .checking else { return }
            phase = .confirming(details)
        } catch {
            guard !Task.isCancelled, model.identityGeneration == identity else { return }
            finish(with: error)
        }
    }

    private func approve(_ details: AccountDataService.DesktopQRDetails) async {
        guard let scanToken, phase == .confirming(details), model.canUseAccount else { return }
        let identity = model.identityGeneration
        phase = .approving(details)
        do {
            try await model.accountDataService().approveDesktopQR(scanToken)
            guard model.identityGeneration == identity else { return }
            CoveyHaptics.success()
            phase = .allowed
            UIAccessibility.post(notification: .announcement, argument: L10n.text("已允许 Desktop 登录"))
            try? await Task.sleep(for: .seconds(1.4))
            dismiss()
        } catch {
            guard model.identityGeneration == identity else { return }
            finish(with: error, back: .confirming(details))
        }
    }

    private func finish(with error: Error, back: Phase? = nil) {
        if case let ChatError.http(status, _, _) = error, status == 410 || status == 409 {
            if let scanToken { spent.insert(scanToken) }
            phase = status == 410 ? .expired : .used
            CoveyHaptics.warning()
            return
        }
        phase = back ?? .unreadable
        model.show(error)
    }
}

/// The dark surround with a clear window. The corners close in on the code once it is read.
private struct QRScanFrame: View {
    var found: CGRect?
    var dimmed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static func rect(in size: CGSize) -> CGRect {
        let side = min(260, size.width * 0.66, size.height * 0.46)
        return CGRect(x: (size.width - side) / 2, y: max(76, (size.height - side) / 2 - size.height * 0.07), width: side, height: side)
    }

    var body: some View {
        GeometryReader { geometry in
            // Same window as the text below it, which is laid out inside the safe area.
            let insets = geometry.safeAreaInsets
            let safe = CGSize(width: geometry.size.width, height: geometry.size.height)
            let window = found.map { $0.insetBy(dx: -14, dy: -14) }
                ?? Self.rect(in: safe).offsetBy(dx: insets.leading, dy: insets.top)
            ZStack {
                QRWindow(window: window, radius: 28).fill(.black.opacity(dimmed ? 0.62 : 0.45), style: FillStyle(eoFill: true))
                QRCorners(window: window, radius: 28).stroke(.white, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .opacity(dimmed ? 0 : 1)
            }
            .ignoresSafeArea()
            .animation(reduceMotion ? nil : .spring(duration: 0.34, bounce: 0.18), value: window)
        }
    }
}

private struct QRWindow: Shape {
    var window: CGRect
    var radius: CGFloat
    var animatableData: CGRect.AnimatableData { get { window.animatableData } set { window.animatableData = newValue } }

    func path(in rect: CGRect) -> Path {
        var path = Path(rect)
        path.addRoundedRect(in: window, cornerSize: CGSize(width: radius, height: radius), style: .continuous)
        return path
    }
}

private struct QRCorners: Shape {
    var window: CGRect
    var radius: CGFloat
    var animatableData: CGRect.AnimatableData { get { window.animatableData } set { window.animatableData = newValue } }

    func path(in rect: CGRect) -> Path {
        let corner = min(radius, window.width / 3), arm = corner + min(16, window.width * 0.07)
        var path = Path()
        for (x, y, dx, dy) in [(window.minX, window.minY, 1.0, 1.0), (window.maxX, window.minY, -1, 1),
                               (window.maxX, window.maxY, -1, -1), (window.minX, window.maxY, 1, -1)] {
            path.move(to: CGPoint(x: x, y: y + dy * arm))
            path.addArc(tangent1End: CGPoint(x: x, y: y), tangent2End: CGPoint(x: x + dx * arm, y: y), radius: corner)
            path.addLine(to: CGPoint(x: x + dx * arm, y: y))
        }
        return path
    }
}
