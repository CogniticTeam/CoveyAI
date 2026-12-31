import SwiftUI
import UIKit

/// The places behind the tab bar.
enum HomeTab: Int, CaseIterable, Identifiable {
    case home, images, more
    var id: Self { self }
    var title: String {
        switch self {
        case .home: L10n.text("首页")
        case .images: L10n.text("图像")
        case .more: L10n.text("更多")
        }
    }
    var glyph: CoveyGlyph.Name {
        switch self {
        case .home: .home
        case .images: .images
        case .more: .more
        }
    }
}

extension AppModel {
    /// Always the same places: a tab that comes and goes with the network moves the others under the finger.
    var homeTabs: [HomeTab] { HomeTab.allCases }
}

/// Icon-only tabs in a system segmented control, so the glass lens that swells under a finger is the system's own.
/// Not a tab bar: that one always draws a tray, and in iPhone Duo's side strip the tray itself swells
/// a moment after the lens does. Here the strip's tray is a plain capsule that never changes size.
struct HomeTabBar: View {
    let tabs: [HomeTab]
    @Binding var selection: HomeTab
    /// Tapping the tab that is already selected goes back to its first page.
    var onReselect: (HomeTab) -> Void = { _ in }
    /// Stands in iPhone Duo's side strip.
    var vertical = false
    static func size(_ tabs: Int) -> CGSize { CGSize(width: 80 * CGFloat(tabs), height: 44) }
    static func railSize(_ tabs: Int) -> CGSize { CGSize(width: AppSideRail.controlSize, height: 64 * CGFloat(tabs)) }

    var body: some View {
        let size = vertical ? Self.railSize(tabs.count) : Self.size(tabs.count)
        Group {
            if #available(iOS 26.0, *) {
                TabControl(tabs: tabs, choose: choose, selection: selection, vertical: vertical)
                    // The control is made for its number of tabs.
                    .id(tabs)
            } else { FrostedTabBar(tabs: tabs, selection: selection, vertical: vertical, choose: choose) }
        }
            .frame(width: size.width, height: size.height)
            .background { if vertical { Color.clear.coveyGlass(.regular, in: Capsule()) } }
            // The drawer's swipe starts anywhere on the page, except on the bar.
            .background { SidebarPanExclusion().padding(-8).accessibilityHidden(true) }
    }

    private func choose(_ tab: HomeTab) {
        if tab == selection { onReselect(tab) } else { selection = tab }
    }

    /// Lying on its side for the standing bar, whose control is turned a quarter.
    /// Drawn once each: the bar is updated with every frame of the drawer and every piece of a reply.
    fileprivate static func image(_ tab: HomeTab, filled: Bool, turned: Bool) -> UIImage? {
        let key = "\(tab.rawValue)|\(filled)|\(turned)|\(tab.title)"
        if let ready = drawn[key] { return ready }
        let renderer = ImageRenderer(content: CoveyGlyph(name: tab.glyph, filled: filled).foregroundStyle(.black).rotationEffect(.degrees(turned ? -90 : 0)))
        renderer.scale = 3
        let image = renderer.uiImage?.withRenderingMode(.alwaysTemplate)
        image?.accessibilityLabel = tab.title
        drawn[key] = image
        return image
    }
    private static var drawn: [String: UIImage] = [:]
}

private struct TabControl: UIViewRepresentable {
    let tabs: [HomeTab]
    let choose: (HomeTab) -> Void
    let selection: HomeTab
    let vertical: Bool

    /// Holds the control, turned a quarter when it stands.
    final class Holder: UIView {
        let control: Control
        var vertical = false { didSet { if vertical != oldValue { setNeedsLayout() } } }

        init(_ control: Control) {
            self.control = control
            super.init(frame: .zero)
            addSubview(control)
        }
        required init?(coder: NSCoder) { fatalError() }

        override func layoutSubviews() {
            super.layoutSubviews()
            control.transform = vertical ? CGAffineTransform(rotationAngle: .pi / 2) : .identity
            control.bounds = CGRect(origin: .zero, size: vertical ? CGSize(width: bounds.height, height: bounds.width) : bounds.size)
            control.center = CGPoint(x: bounds.midX, y: bounds.midY)
        }

        /// A turned control still reports its segments side by side, so VoiceOver would press the wrong one.
        /// The standing bar speaks for its tabs itself.
        private var spoken: [Tab] = []

        override var accessibilityElements: [Any]? {
            get {
                guard vertical, !control.tabs.isEmpty else { return nil }
                if spoken.map(\.tab) != control.tabs { spoken = control.tabs.map { Tab($0, in: self) } }
                return spoken
            }
            set { super.accessibilityElements = newValue }
        }

        final class Tab: UIAccessibilityElement {
            let tab: HomeTab
            private weak var holder: Holder?

            init(_ tab: HomeTab, in holder: Holder) {
                self.tab = tab
                self.holder = holder
                super.init(accessibilityContainer: holder)
                accessibilityIdentifier = "home-tab-" + String(tab.rawValue)
            }

            private var index: Int { holder?.control.tabs.firstIndex(of: tab) ?? 0 }

            override var accessibilityLabel: String? { get { tab.title } set {} }
            override var accessibilityTraits: UIAccessibilityTraits {
                get {
                    guard let control = holder?.control else { return .button }
                    return control.isEnabled ? control.selectedSegmentIndex == index ? [.button, .selected] : .button : [.button, .notEnabled]
                }
                set {}
            }
            override var accessibilityFrameInContainerSpace: CGRect {
                get {
                    guard let holder else { return .zero }
                    let height = holder.bounds.height / CGFloat(max(1, holder.control.tabs.count))
                    return CGRect(x: 0, y: height * CGFloat(index), width: holder.bounds.width, height: height)
                }
                set {}
            }
            override func accessibilityActivate() -> Bool {
                guard let control = holder?.control, control.isEnabled else { return false }
                control.choose(tab)
                return true
            }
        }
    }

    final class Control: UISegmentedControl, UIGestureRecognizerDelegate {
        var tabs: [HomeTab] = []
        var choose: (HomeTab) -> Void = { _ in }
        /// Selected when the finger came down, to tell a second tap from a switch.
        private var before = 0
        var turned = false

        func prepare() {
            let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
            tap.cancelsTouchesInView = false
            tap.delegate = self
            addGestureRecognizer(tap)
            addTarget(self, action: #selector(changed), for: .valueChanged)
        }

        /// Chosen on the bar, while its page is still to come.
        private(set) var coming: HomeTab?

        @objc private func changed() {
            guard tabs.indices.contains(selectedSegmentIndex) else { return }
            let tab = tabs[selectedSegmentIndex]
            refresh(tab)
            quicken()
            // The lens sets off first and the page follows a frame later; changed together, the page held up its start.
            coming = tab
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 120) { [weak self] in
                guard let self, self.coming == tab else { return }
                self.coming = nil
                self.choose(tab)
            }
        }

        /// UIKit moves the lens inside the app and asks for no more than 60 frames a second. While a finger is down and
        /// until the lens has come to rest, the whole display is asked for its best.
        private lazy var pace: UIUpdateLink = {
            let link = UIUpdateLink(view: self)
            link.addAction { _, _ in }
            let best = Float(max(60, window?.windowScene?.screen.maximumFramesPerSecond ?? 60))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, best), maximum: best, preferred: best)
            link.requiresContinuousUpdates = true
            return link
        }()
        private var rest: DispatchWorkItem?

        private func quicken() {
            guard window != nil else { return }
            pace.isEnabled = true
            rest?.cancel()
            let item = DispatchWorkItem { [weak self] in
                guard let self else { return }
                if self.isTracking { self.quicken() } else { self.pace.isEnabled = false }
            }
            rest = item
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9, execute: item)
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil { rest?.cancel(); pace.isEnabled = false }
        }

        @objc private func tapped(_ tap: UITapGestureRecognizer) {
            let index = min(numberOfSegments - 1, max(0, Int(tap.location(in: self).x / (bounds.width / CGFloat(numberOfSegments)))))
            if index == before, tabs.indices.contains(index) { choose(tabs[index]) }
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            before = selectedSegmentIndex
            quicken()
            return true
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        /// The selected icon is the filled one.
        func refresh(_ selected: HomeTab) {
            for (index, tab) in tabs.enumerated() {
                let image = HomeTabBar.image(tab, filled: tab == selected, turned: turned)
                // Setting even the same picture lays the control out again.
                if imageForSegment(at: index) !== image { setImage(image, forSegmentAt: index) }
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            // The tray is the only picture directly inside the control; segments and lens sit deeper.
            for case let tray as UIImageView in subviews where !tray.isHidden { tray.isHidden = true }
        }
    }

    func makeUIView(context: Context) -> Holder {
        let control = Control(items: tabs.map { HomeTabBar.image($0, filled: $0 == selection, turned: vertical) ?? UIImage() })
        control.tabs = tabs
        control.prepare()
        control.selectedSegmentTintColor = UIColor(CoveyColor.selection)
        control.backgroundColor = .clear
        control.accessibilityIdentifier = "home-tabs"
        return Holder(control)
    }

    func updateUIView(_ holder: Holder, context: Context) {
        let control = holder.control
        holder.vertical = vertical
        control.turned = vertical
        control.choose = choose
        control.isEnabled = context.environment.isEnabled
        let selection = control.coming ?? selection
        let index = tabs.firstIndex(of: selection) ?? 0
        if control.selectedSegmentIndex != index { control.selectedSegmentIndex = index }
        control.refresh(selection)
    }
}

/// Fades with the keyboard and at its pace. Kept in a view of its own, so the page is not laid out again for it.
struct HidesWithKeyboard: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var window: UIWindow?
    @State private var covered = false

    func body(content: Content) -> some View {
        content
            .opacity(covered ? 0 : 1)
            .allowsHitTesting(!covered)
            .accessibilityHidden(covered)
            .background(WindowFinder { window = $0 }.allowsHitTesting(false).accessibilityHidden(true))
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification), perform: update)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification), perform: update)
    }

    private func update(_ notification: Notification) {
        guard let window, let screen = window.windowScene?.screen,
              notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false else { return }
        if let other = notification.object as? UIScreen, other !== screen { return }
        var covers = false
        if notification.name != UIResponder.keyboardWillHideNotification,
           let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
            covers = !window.bounds.intersection(window.convert(frame, from: screen.coordinateSpace)).isEmpty
        }
        guard covers != covered else { return }
        withAnimation(reduceMotion ? nil : KeyboardMotion.animation(for: notification, in: window)) { covered = covers }
    }

    private struct WindowFinder: UIViewRepresentable {
        let found: (UIWindow?) -> Void

        final class Probe: UIView {
            var found: (UIWindow?) -> Void = { _ in }
            override func didMoveToWindow() {
                super.didMoveToWindow()
                DispatchQueue.main.async { [weak self] in self?.found(self?.window) }
            }
        }

        func makeUIView(context: Context) -> Probe { let view = Probe(); view.found = found; return view }
        func updateUIView(_ view: Probe, context: Context) {}
    }
}

/// A page that stays built behind the tab on show. It lives in a view of its own, so changing tabs only hides one view and
/// shows another: a waiting page is not laid out, drawn, or found by VoiceOver, whatever controls it holds.
struct KeptPage<Page: View>: UIViewControllerRepresentable {
    let isShown: Bool
    let model: AppModel
    @ViewBuilder var page: () -> Page

    /// Holds the page and takes its view out while another tab is on show. Hiding the view is not enough: SwiftUI
    /// still lists the controls of a hidden view for VoiceOver.
    final class Holder: UIViewController {
        fileprivate let host: UIHostingController<AnyView>

        init(_ page: AnyView) {
            host = UIHostingController(rootView: page)
            super.init(nibName: nil, bundle: nil)
            // The page is told its insets, the keyboard's included, by the frame it is given.
            host.safeAreaRegions = []
            host.view.backgroundColor = .clear
            host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addChild(host)
            host.didMove(toParent: self)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        private var isShown = false
        private var isLaidOut = false

        fileprivate func show(_ shown: Bool) {
            isShown = shown
            if shown { attach() } else { host.view.removeFromSuperview() }
        }

        private func attach() {
            guard host.view.superview == nil else { return }
            host.view.frame = view.bounds
            view.addSubview(host.view)
        }

        /// A page that waits from the start is laid out once out of sight, or its first visit would have to do it.
        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            guard !isLaidOut, view.window != nil, view.bounds.width > 0 else { return }
            isLaidOut = true
            guard !isShown else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.isShown else { return }
                self.attach()
                self.host.view.layoutIfNeeded()
                self.host.view.removeFromSuperview()
            }
        }
    }

    final class Coordinator { fileprivate var wasShown = true }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIViewController(context: Context) -> Holder {
        let holder = Holder(root(context))
        holder.show(isShown)
        return holder
    }

    func updateUIViewController(_ holder: Holder, context: Context) {
        // Leaving is passed on once more, so the page can end what only belongs to a page on show.
        if isShown || context.coordinator.wasShown { holder.host.rootView = root(context) }
        context.coordinator.wasShown = isShown
        holder.show(isShown)
    }

    /// Named one by one: the whole environment also holds what the system tracks for each window itself, such as whether
    /// an assistive technology is running, and a copy of that would go stale.
    private func root(_ context: Context) -> AnyView {
        let values = context.environment
        return AnyView(page()
            .environmentObject(model)
            .environment(\.appWindowLayout, values.appWindowLayout)
            .environment(\.sideRail, values.sideRail)
            .environment(\.mobileRecorderFactory, values.mobileRecorderFactory)
            .environment(\.layoutDirection, values.layoutDirection)
            .environment(\.locale, values.locale)
            .environment(\.scenePhase, values.scenePhase)
            .environment(\.isEnabled, values.isEnabled)
            .tint(CoveyColor.accent))
    }
}

/// Same frame as the chat screen: 44-point round controls over a scrolling page.
struct HomePageFrame<Trailing: View, Content: View, Bottom: View>: View {
    var topInset: CGFloat
    var bottomInset: CGFloat
    /// How far the page runs on below the place `bottomInset` counts from, down to the edge of the screen.
    var overhang: CGFloat = 0
    var headerClearance = AppHeaderClearance()
    var showsHistoryToggle = true
    var onToggleHistory: () -> Void
    @ViewBuilder var trailing: () -> Trailing
    @ViewBuilder var content: () -> Content
    @ViewBuilder var bottom: () -> Bottom
    @State private var bottomHeight: CGFloat = 0
    @Environment(\.sideRail) private var rail

    var body: some View {
        ScrollView {
            content()
                .padding(.horizontal, CoveyLayout.composerInset)
                .padding(.top, 18)
                .frame(maxWidth: (rail == nil ? CoveyLayout.composerWidth : HomeCardGrid<EmptyView>.railWidth) + CoveyLayout.composerInset * 2)
                .frame(maxWidth: .infinity)
                .padding(.leading, rail == nil ? 0 : CGFloat(headerClearance.leading))
                .padding(.trailing, rail == nil ? 0 : CGFloat(headerClearance.trailing))
        }
        .contentMargins(.bottom, bottomHeight + bottomInset + overhang + 16, for: .scrollContent)
        .coveySafeAreaBar(edge: .top, fade: CoveyColor.chatCanvas) {
            HStack(spacing: 12) {
                if showsHistoryToggle {
                    SidebarHeaderButton(usesOverlay: true, title: L10n.text("打开聊天历史"), identifier: "chat-history-toggle", action: onToggleHistory)
                }
                Spacer(minLength: 0)
                if rail == nil { trailing() }
            }
            .frame(height: CoveyLayout.controlSize(rail))
            .padding(.leading, CoveyLayout.headerInset + CGFloat(headerClearance.leading))
            .padding(.trailing, CoveyLayout.headerInset + CGFloat(headerClearance.trailing))
            .padding(.top, rail == nil ? topInset + CoveyLayout.headerTopInset(systemInset: topInset) : AppSideRail.margin)
        }
        .coveySoftTopEdge()
        .sidewaysSwipesDoNotTap()
        .overlay(alignment: .bottom) {
            bottom()
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if abs($0 - bottomHeight) > 0.5 { bottomHeight = $0 } }
                .padding(.leading, rail == nil ? 0 : CGFloat(headerClearance.leading))
                .padding(.trailing, rail == nil ? 0 : CGFloat(headerClearance.trailing))
                .padding(.bottom, bottomInset + overhang)
        }
        .background(CoveyColor.chatCanvas)
        .sideRailControls(rail) { trailing() }
        .foregroundStyle(CoveyColor.ink)
    }
}

/// Two columns of 118-point cards with 16-point gutters, three across an unfolded iPhone Duo.
struct HomeCardGrid<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.sideRail) private var rail
    @State private var width: CGFloat = 0
    @ViewBuilder var content: () -> Content
    static var railWidth: CGFloat { 704 }
    var body: some View {
        let count = typeSize.isAccessibilitySize ? 1 : rail != nil && width >= 600 ? 3 : 2
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 120), spacing: 16), count: count),
                  spacing: 16, content: content)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
}

struct HomeCard<Art: View>: View {
    let title: String
    @ViewBuilder var art: () -> Art

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            art()
            Spacer(minLength: 8)
            Text(title).font(.body.weight(.medium)).lineLimit(2)
        }
        .padding(18)
        .frame(maxWidth: .infinity, minHeight: 118, alignment: .topLeading)
        .background(CoveyColor.surface, in: RoundedRectangle(cornerRadius: CoveyLayout.corner, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: CoveyLayout.corner, style: .continuous).strokeBorder(CoveyColor.surfaceBorder, lineWidth: 1).allowsHitTesting(false) }
        .shadow(color: .black.opacity(0.042), radius: 20, y: 4)
        .contentShape(RoundedRectangle(cornerRadius: CoveyLayout.corner, style: .continuous))
    }
}

struct HomeCardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

/// Everything Covey offers beyond chat, each card opening the real page.
struct HomeMorePage: View {
    enum Destination: String, Identifiable {
        case voice, memory, plan
        var id: Self { self }
    }

    @EnvironmentObject private var model: AppModel
    @State private var destination: Destination?
    @State private var showsDesktopQR = false
    var topInset: CGFloat
    var bottomInset: CGFloat
    var overhang: CGFloat = 0
    var headerClearance = AppHeaderClearance()
    var showsHistoryToggle = true
    var onToggleHistory: () -> Void
    var onSearch: (SidebarSearchOrigin) -> Void

    var body: some View {
        HomePageFrame(topInset: topInset, bottomInset: bottomInset, overhang: overhang, headerClearance: headerClearance,
                      showsHistoryToggle: showsHistoryToggle, onToggleHistory: onToggleHistory) {
            Button { model.sheet = .settings } label: { CoveyGlyph(name: .settings) }
                .buttonStyle(ChromeButtonStyle())
                .accessibilityLabel(L10n.text("打开设置"))
                .accessibilityIdentifier("more-settings")
        } content: {
            HomeCardGrid {
                card(.library, L10n.text("资料空间"), id: "more-library") { onSearch(.library) }
                card(.images, L10n.text("图像"), id: "more-images") { onSearch(.images) }
                card(.voice, L10n.text("语音"), id: "more-voice") { destination = .voice }
                card(.memory, L10n.text("记忆与偏好"), id: "more-memory") { destination = .memory }
                card(.plan, L10n.text("订阅与额度"), id: "more-plan") { destination = .plan }
                card(.scan, L10n.text("扫码登录"), id: "more-desktop-qr") { showsDesktopQR = true }
            }
        } bottom: {
            Button { onSearch(.search) } label: {
                Text(L10n.text("搜索")).font(.body).foregroundStyle(CoveyColor.inputHint)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .overlay(alignment: .leading) { CoveyGlyph(name: .search).frame(width: 46, height: 46) }
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .coveyGlass(.regular, in: Capsule())
            .frame(maxWidth: CoveyLayout.composerWidth)
            .padding(.horizontal, CoveyLayout.composerInset)
            .accessibilityIdentifier("more-search")
        }
        .fullScreenCover(isPresented: $showsDesktopQR) { DesktopQRScannerView().environmentObject(model) }
        .fullScreenCover(item: $destination) { page in
            NavigationStack {
                Group {
                    switch page {
                    case .voice: VoiceSettingsView()
                    case .memory: MemorySettingsView()
                    case .plan: SubscriptionQuotaView()
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(L10n.text("关闭"), systemImage: "xmark") { destination = nil }
                            .labelStyle(.iconOnly).accessibilityIdentifier("panel-close")
                    }
                }
            }
            .coveyFeedback()
            .environmentObject(model)
        }
        .onChange(of: model.canUseAccount) { _, allowed in if !allowed { destination = nil; showsDesktopQR = false } }
    }

    private func card(_ art: CoveyCardArt.Name, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button { action() } label: {
            HomeCard(title: title) { CoveyCardArt(name: art) }
        }
        .buttonStyle(HomeCardButtonStyle())
        .accessibilityLabel(title)
        .accessibilityIdentifier(id)
    }
}
