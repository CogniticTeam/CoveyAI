import CoreSpotlight
import SwiftUI
import VisionKit
import UIKit
import UserNotifications
import Darwin

struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var push = PushNotifications.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ObservedObject private var openRouter = ConversationOpenRouter.shared
    @ObservedObject private var quickEntries = QuickEntryRouter.shared
    @StateObject private var permissions = SystemPermissions()
    @State private var presentation = AppPresentationState()
    @State private var signInStaysOn = false
    /// The opening has given way to the first page.
    @State private var opened = false
    @State private var sidebar = AppSidebarState()
    @State private var sidebarSearch: SidebarSearchOrigin?
    @State private var pendingDuoEvent = false
    @State private var pendingSubscription = false
    @State private var pendingSearchItem: String?
    @State private var pendingConversationLink: UUID?
    @State private var pendingHome = false
    /// Changes whenever something shared may have arrived.
    @State private var shareCheck = UUID()
    @State private var receivingShare = false
    @State private var historyNavigationBusy = false
    @State private var windowGeometry: AppWindowGeometry?
    /// A voice message is being recorded: its page rises from the bottom, where the tab bar is.
    @State private var recordingVoice = false
    @State private var composerBottomInset = CoveyLayout.composerBottomInset
    @State private var homeTab = HomeTab.home
    /// Pages that stay built behind the one on show, so changing tabs only changes which one is seen.
    @State private var builtTabs: Set<HomeTab> = []
    @State private var leftForBackground = false
    /// The conversation started on the image page has slid over it.
    @State private var imagesShowChat = false
    @State private var sidebarSettleRequest = UUID()
    @State private var sidebarTransitioning = false
    /// Held without observing it: only what moves with the drawer follows its frames.
    @State private var drawerClock = SidebarDisplayClock()
    @StateObject private var chatScroll = ChatScrollController()
    /// Whether the person collapsed the docked history column. Two columns are the default whenever the window is wide.
    /// Plain defaults rather than @AppStorage: recording the choice must not re-render the root mid-slide.
    private var dockedHistoryCollapsed: Bool {
        get { UserDefaults.standard.bool(forKey: "covey.dockedHistoryCollapsed") }
        nonmutating set { UserDefaults.standard.set(newValue, forKey: "covey.dockedHistoryCollapsed") }
    }

    private var shownReminder: Reminder? {
        #if DEBUG
        if let fixture = ReminderFixture.shown { return fixture }
        #endif
        return model.isBootstrapping ? nil : model.reminder
    }
    private var signInVisible: Bool {
        setupStep == nil && signInNeeded
    }
    private var signInNeeded: Bool {
        !model.isBootstrapping && !model.networkRegionUnverified
            && (model.requiresAuthentication || model.sheet == .login)
    }
    /// The first-run pages: the phone's permissions, then third-party services. They come before signing in and
    /// before anything that was asked for from outside: a share, a widget, a notification.
    private var setupStep: SetupStep? {
        guard model.asksForSetup, !model.isBootstrapping, !model.networkRegionUnverified else { return nil }
        guard let missing = permissions.missing else { return .checking }
        if !missing.isEmpty { return .permissions(missing) }
        // For an account that signs in later, the page follows the sign-in instead of covering it.
        if let disclosure = model.setupDisclosure, model.account == nil || !signInNeeded { return .services(disclosure) }
        return nil
    }
    /// Something the person has to finish first covers the chat.
    private var loginVisible: Bool { signInVisible || setupStep != nil }
    private var openingWay: OpeningView.Way {
        if model.isBootstrapping || setupStep == .checking { return .waiting }
        return setupStep == nil && !model.networkRegionUnverified ? .home : .elsewhere
    }
    private var contentDirection: LayoutDirection { model.language.isRTL ? .rightToLeft : .leftToRight }

    private func directionalClearance(_ physical: AppHeaderClearance?) -> AppHeaderClearance {
        guard let physical else { return AppHeaderClearance() }
        guard contentDirection == .rightToLeft else { return physical }
        return AppHeaderClearance(leading: physical.trailing, trailing: physical.leading)
    }

    private var duoLogin: Bool { Self.isDuoHardware || windowGeometry?.hasDisplayFold == true }
    static let isDuoHardware: Bool = {
        #if targetEnvironment(simulator)
        ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] == "iPhone19,4"
        #else
        var hardware = utsname()
        guard uname(&hardware) == 0 else { return false }
        return withUnsafeBytes(of: hardware.machine) {
            String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) == "iPhone19,4"
        }
        #endif
    }()

    var body: some View {
        ZStack {
            CoveyColor.paper.ignoresSafeArea()
            Group {
                if model.isBootstrapping {
                    Color.clear.accessibilityHidden(true)
                } else if model.networkRegionUnverified {
                    NetworkRegionVerificationView()
                } else if loginVisible && !model.isAuthenticated {
                    Color.clear.accessibilityHidden(true)
                } else {
                    chatViewport
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .overlay {
            if signInVisible || signInStaysOn { authenticationViewport }
        }
        .overlay {
            if model.showsRegionNotice, !model.isBootstrapping {
                RegionNoticeView()
                    .environment(\.layoutDirection, contentDirection)
                    .transition(.opacity)
                    .zIndex(1)
            }
        }
        .overlay {
            if !model.showsRegionNotice, let setupStep {
                SetupView(step: setupStep, permissions: permissions)
                    .environment(\.layoutDirection, contentDirection)
                    .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: setupStep)
        // The sign-in page takes the mark over where the opening shows it.
        .overlay { if !opened, !signInVisible { OpeningView(way: openingWay) { opened = true } } }
        .onAppear { if !model.isBootstrapping { opened = true } }
        .task { if model.asksForSetup { await permissions.check() } }
        // iOS keeps a picture of the screen for the app switcher; a temporary chat is not left in it.
        .overlay {
            if scenePhase == .background, model.isTemporaryChat {
                CoveyColor.paper.ignoresSafeArea().overlay { CoveyMark(size: 58).foregroundStyle(CoveyColor.ink) }.accessibilityHidden(true)
            }
        }
        .ignoresSafeArea(.container, edges: signInVisible && duoLogin ? .all : [])
        .statusBarHidden(signInVisible && duoLogin)
        .persistentSystemOverlays(signInVisible && duoLogin ? .hidden : .automatic)
        .onContinueUserActivity(CSSearchableItemActionType) { activity in
            pendingSearchItem = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String
            openPendingSearchItem()
        }
        .onOpenURL { url in
            if AppLink.opensSubscription(url) { pendingSubscription = true; return }
            if let id = AppLink.conversation(url) { pendingConversationLink = id; openPendingSearchItem(); return }
            if AppLink.opensHome(url) { pendingHome = true; openPendingSearchItem(); return }
            if SharedInbox.id(from: url) != nil { shareCheck = UUID(); return }
            guard url.absoluteString == "cognitic-tora://event/iphone-duo" else { return }
            pendingDuoEvent = true
        }

        .coveyFeedback(isActive: !model.isBootstrapping && !model.networkRegionUnverified && model.sheet?.isModalSheet != true)
        .background {
            CoveyErrorAlertPresenter(model: model)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            TemporaryExitPresenter(model: model)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .coveyAIConsentSheet(isActive: model.sheet?.isModalSheet != true)
        .coveyReviewPrompt(model: model)
        .background {
            KeyboardDismissRegion()
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .background {
            WindowGeometryReader { snapshot in
                if windowGeometry != snapshot { windowGeometry = snapshot }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .task(id: model.owner + String(model.canUseAccount)) {
            guard model.canUseAccount else { return }
            model.restoreCloudPreference()
            async let devices: Void = model.registerDevice(name: UIDevice.current.model)
            await model.refreshMobileFeatures()
            await devices
            while !Task.isCancelled, model.canUseAccount {
                await model.refreshPromotionNotice()
                await model.refreshAllowanceState()
                await model.refreshRegionAccess()
                await model.synchronizeCloud()
                do { try await Task.sleep(for:.seconds(60)) } catch { return }
            }
        }
        .task(id: model.owner + String(model.canUseAccount) + (push.registrationToken ?? "-")) {
            guard model.canUseAccount, let token = push.registrationToken else { return }
            await model.registerDevice(name: UIDevice.current.model, pushToken: token, pushEnvironment: PushNotifications.environment)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { leftForBackground = true }
            if phase == .active, leftForBackground { leftForBackground = false; model.reopenedForRegion() }
            if phase == .active { model.returnedToForeground(); Task { await push.refresh() } }
        }
        .task(id: LoginRecoveryTrigger(identity: model.identityGeneration, active: scenePhase == .active && !model.isBootstrapping)) {
            guard scenePhase == .active, !model.isBootstrapping else { return }
            await model.refreshRegionAccess()
        }
        // Texts, links and names that change without a new version.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await model.refreshContent()
                do { try await Task.sleep(for: .seconds(600)) } catch { return }
            }
        }
        // A newer version in the App Store is announced, never forced.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await AppUpdateNotice.shared.check()
                do { try await Task.sleep(for: .seconds(6 * 3600)) } catch { return }
            }
        }
        .coveyUpdateQuestion(isCalm: canAskForUpdate, isCovered: { PresentedPages.isOpen })
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await NewYearClock.shared.run { await model.askNewYear() }
        }
        .coveyNewYear(isCalm: canAskForUpdate, owner: model.owner, name: model.account?.username.flatMap { $0.isEmpty ? nil : $0 },
                      giftUntil: model.promotionEndsAt, isCovered: { PresentedPages.isOpen })
        .background {
            ReminderWindowAnchor(reminder: shownReminder, model: model)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .task(id: model.speechInputProvider.rawValue + model.speechLocale) {
            guard model.speechInputProvider == .onDevice else { model.localSpeechReady = false; return }
            await NativeSpeechAssets.shared.prepare(locale: model.speechLocale)
            model.localSpeechReady = NativeSpeechAssets.shared.readyLocale == model.speechLocale
        }
        .onChange(of: setupStep == nil) { _, finished in
            if finished { Task { await handleOpenRequest() } }
        }
        // The page stays a moment after signing in and hands its mark to the home page.
        .task(id: signInVisible) {
            if signInVisible { signInStaysOn = true; return }
            guard signInStaysOn else { return }
            try? await Task.sleep(for: .seconds(SignInMotion.exit))
            if !Task.isCancelled { signInStaysOn = false }
        }
        .onChange(of: signInVisible) { _, visible in
            if visible {
                opened = true
                resetSidebar()
                openRouter.request = nil
            }
        }
        .onChange(of: model.requiresAuthentication) { _, required in
            if required && model.sheet != .login { model.sheet = .login }
        }
        .onChange(of: model.owner) { _, _ in sidebarSearch = nil; homeTab = .home; resetSidebar() }
        .onChange(of: model.conversation?.id) { _, _ in
            // A picture just asked for opens over the image page; every other conversation belongs to the home page.
            if homeTab == .images, model.openImageTask != nil { return }
            homeTab = .home
        }
        .onChange(of: homeTab) { _, tab in
            builtTabs.insert(tab)
            if tab != .images { imagesShowChat = false }
        }
        // Built one at a time once the home page is up, before the first change of tabs needs them.
        .task(id: model.owner + String(model.canUseAccount)) {
            builtTabs = [homeTab]
            guard model.canUseAccount else { return }
            for tab in [HomeTab.more, .images] {
                do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
                builtTabs.insert(tab)
            }
        }
        .onChange(of: model.canUseAccount) { _, available in
            if !available { sidebarSearch = nil; resetSidebar() }
        }
        .task {
            await restoreLoginWhenAvailable()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
            Task { await restoreLoginWhenAvailable() }
        }
        .task(id: LoginRecoveryTrigger(identity: model.identityGeneration, active: scenePhase == .active)) {
            guard scenePhase == .active else { return }
            var delay = 1.0
            while !Task.isCancelled {
                if !model.isBootstrapping, model.account != nil, !model.sessionVerified, !model.isSigningOut {
                    await model.refreshAccount()
                    delay = min(30, delay * 2)
                } else { delay = model.isBootstrapping ? 1 : 30 }
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            }
        }
        .task { await AppStoreSubscriptions.shared.observeTransactions(model: model) }
        // Live account events, so a ban takes effect while the app is open.
        .task(id: LoginRecoveryTrigger(identity: model.identityGeneration, active: scenePhase == .active && model.canUseAccount)) {
            guard scenePhase == .active, model.canUseAccount else { return }
            await model.watchAccountEvents()
        }
        .task(id: LoginRecoveryTrigger(identity: model.identityGeneration, active: scenePhase == .active && model.canUseAccount)) {
            guard scenePhase == .active, model.canUseAccount else { return }
            await AppStoreSubscriptions.shared.reconcile(model: model)
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            CoveyShortcuts.updateAppShortcutParameters()
            await handleOpenRequest()
        }
        .onChange(of: openRouter.request?.id) { _, _ in Task { await handleOpenRequest() } }
        .onChange(of: model.canUseAccount) { _, ready in
            if ready { openPendingSearchItem(); Task { await handleOpenRequest() } }
        }
        .modifier(SharedInboxWatch(check: shareCheck, signInVisible: signInVisible))
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                sidebar.cancelDrag()
                sidebarSettleRequest = UUID()

                sidebarTransitioning = false; chatScroll.cancelWidthReflow()
                model.cancelVoiceInput()
            } else if phase == .active {
                shareCheck = UUID()
                if model.isBootstrapping { Task { await restoreLoginWhenAvailable() } }
                else if model.account != nil && !model.isSigningOut { Task { await model.refreshAccount() } }
            }
        }
    }

    private var authenticationViewport: some View {
        GeometryReader { geometry in
            let layout = AppWindowLayout(width: Double(geometry.size.width),
                                         compactHeight: verticalSizeClass == .compact,
                                         accessibilityText: dynamicTypeSize.isAccessibilitySize)
            let closedDuo = Self.isDuoHardware && windowGeometry?.hasDisplayFold == false
            AuthenticationView(closedDuo: closedDuo, hidesDuoChrome: duoLogin, leaving: !signInVisible)
            .environment(\.appWindowLayout, layout)
            .environment(\.layoutDirection, contentDirection)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityAddTraits(signInVisible ? .isModal : [])
        .accessibilityHidden(!signInVisible)
    }

    private var chatViewport: some View {
        GeometryReader { safeViewport in
            let topInset = max(safeViewport.safeAreaInsets.top, CGFloat(windowGeometry?.topInset ?? 0))
            chatCanvas(topInset: topInset)
                .ignoresSafeArea(.container, edges: windowGeometry?.isExpandedPhone == true || windowGeometry?.sideRail != nil ? [.top, .horizontal] : .top)
        }
        .background(CoveyColor.chatCanvas.ignoresSafeArea())
    }

    private func chatCanvas(topInset: CGFloat) -> some View {
        GeometryReader { geometry in
            let expandedPhone = windowGeometry?.isExpandedPhone == true
            let canvasWidth = Double(geometry.size.width)
            let layout = AppWindowLayout(
                width: canvasWidth,
                compactHeight: verticalSizeClass == .compact,
                accessibilityText: dynamicTypeSize.isAccessibilitySize,
                expandedHandset: expandedPhone,
                headerTrailingInset: windowGeometry?.headerTrailingInset ?? 0,
                fold: DisplayFold.classify(DisplayFoldReader.activeDivisions(in: geometry), in: geometry.size)
            )
            let modalVisible = model.sheet?.isModalSheet == true || sidebarSearch != nil
            let historyBusy = sidebar.isOpen && historyNavigationBusy
            let canOpenDuoEvent = pendingDuoEvent && model.canUseAccount && !model.isBootstrapping
                && !loginVisible && !modalVisible && !historyBusy
            // Same wait as the Duo event: start-up and sign-in done, no other panel open.
            let canOpenSubscription = pendingSubscription && model.canUseAccount && !model.isBootstrapping
                && !loginVisible && !modalVisible
            let bottomExtension: CGFloat = geometry.safeAreaInsets.bottom > 60 ? 0 : min(12, max(0, geometry.safeAreaInsets.bottom - 8))
            let columnHeight = geometry.size.height + bottomExtension
            let screenBottom = CGFloat(windowGeometry?.bottomInset ?? 0)
            // Independent of the keyboard, which only shortens the canvas above it.
            let fullHeight = geometry.size.height + geometry.safeAreaInsets.bottom
            let homeEmpty = model.canUseAccount && (model.conversation?.messages.isEmpty ?? true)
            // With history on the left page of a book posture, a strip on the left is that page's.
            let rail = windowGeometry?.sideRail.flatMap { layout.usesDockedSidebar && $0.isLeading ? nil : $0 }
            // Always there on a phone; two columns show the same places in the sidebar.
            let showsTabBar = model.canUseAccount && (rail != nil || !layout.usesDockedSidebar)
            let restingInset: CGFloat? = rail != nil ? AppSideRail.margin - max(0, screenBottom - bottomExtension)
                : showsTabBar ? CoveyLayout.aboveTabBar(bottomInset: screenBottom) - max(0, screenBottom - bottomExtension) : nil
            let page = model.canUseAccount ? homeTab : .home
            // The pages behind the tabs reach the edge of the screen themselves.
            let overhang = max(0, screenBottom - bottomExtension)
            let showsChat = page == .home || (page == .images && imagesShowChat)
            let covered = loginVisible || model.sheet?.isModalSheet == true || sidebarSearch != nil || (!model.isAuthenticated && !model.isBootstrapping)
            let motionRequest = sidebarSettleRequest
            let historyContent = SessionsView(
                        onClose: { setHistoryOpen(false, in: layout) },
                        onSearch: { origin in sidebarSearch = origin },
                        onOpenTab: { homeTab = $0 },
                        onNavigationBusyChange: { historyNavigationBusy = $0 },
                        drawer: drawerClock,
                        isActive: sidebar.isOpen && sidebar.dragProgress == nil && model.canUseAccount && !loginVisible && !modalVisible,
                        isOverlay: !layout.usesDockedSidebar,
                        topInset: topInset,
                        footerBottomInset: layout.usesDockedSidebar ? composerBottomInset + max(0, screenBottom - bottomExtension) : rail != nil ? AppSideRail.margin : max(16, screenBottom + 4),
                        contentClearance: directionalClearance(windowGeometry?.horizontalClearance(
                            columnStart: 0, columnWidth: layout.historyWidth)),
                        headerClearance: directionalClearance(windowGeometry?.headerClearance(
                            columnStart: 0, columnWidth: layout.historyWidth))
                    )
            SidebarMotion(progress: sidebar.progress, isDragging: sidebar.dragProgress != nil,
                          isTransitioning: sidebarTransitioning, reduceMotion: reduceMotion,
                          maximumFrameRate: chatScroll.maximumFrameRate, clock: drawerClock,
                          onSettled: {
                              guard sidebarSettleRequest == motionRequest, sidebar.dragProgress == nil else { return }
                              sidebarTransitioning = false
                              chatScroll.finishWidthReflow(at: CGFloat(layout.chatWidth(historyProgress: sidebar.progress)))
                          }) { progress in
                let textWidth = CGFloat(layout.chatWidth(historyProgress: progress))
                let overlayHistory = !layout.usesDockedSidebar && progress > 0
                let visible = progress > 0.001
                let chatStart = layout.chatOffset(historyProgress: progress)
                let chatWidth = layout.chatWidth(historyProgress: progress)
                let railClearance = rail?.clearance(columnStart: chatStart, columnWidth: chatWidth, windowWidth: canvasWidth)
                let chatClearance = directionalClearance(railClearance ?? windowGeometry?.headerClearance(
                    columnStart: chatStart, columnWidth: chatWidth))
                let contentClearance = directionalClearance(railClearance ?? windowGeometry?.horizontalClearance(
                    columnStart: chatStart, columnWidth: chatWidth))

                ZStack(alignment: .topLeading) {
                    Rectangle()
                        .fill(CoveyColor.line.opacity(0.6))
                        .frame(width: 1, height: columnHeight)
                        .offset(x: CGFloat(layout.dockedSidebarWidth * progress))
                        .opacity(layout.usesDockedSidebar && layout.showsDockedDivider ? progress : 0)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)

                    ImagePushLayout(showsChat: page != .images || imagesShowChat, width: CGFloat(chatWidth), back: page == .images ? { showImagePage() } : nil) {
                        if page == .images || (builtTabs.contains(.images) && model.canUseAccount) {
                            KeptPage(isShown: page == .images, model: model) {
                                ImageHomePage(topInset: topInset, bottomInset: restingInset ?? 12, overhang: overhang, headerClearance: chatClearance,
                                              showsHistoryToggle: !(layout.usesDockedSidebar && sidebar.isOpen), isShowing: page == .images && !imagesShowChat,
                                              sidebarInteractionActive: sidebar.dragProgress != nil,
                                              onToggleHistory: { setHistoryOpen(!sidebar.isOpen, in: layout) }) {
                                    withAnimation(ImagePush.motion(reduceMotion: reduceMotion)) { imagesShowChat = true }
                                }
                            }
                            .padding(.bottom, -overhang)
                        }
                    } chat: {
                        ChatView(
                            onToggleHistory: { setHistoryOpen(!sidebar.isOpen, in: layout) },
                            onBack: page == .images ? { showImagePage() } : nil,
                            usesOverlayHistory: !layout.usesDockedSidebar,
                            // An open column has the same button of its own.
                            showsHistoryToggle: !(layout.usesDockedSidebar && sidebar.isOpen),
                            historyToggleLabel: sidebar.isOpen ? L10n.text("收起历史侧栏") : L10n.text("打开聊天历史"),
                            sidebarInteractionActive: sidebar.dragProgress != nil,
                            interactionAllowed: !overlayHistory && showsChat && model.canUseAccount && !loginVisible && !modalVisible,
                            headerClearance: chatClearance,
                            contentClearance: contentClearance,
                            topSystemInset: topInset,
                            messageLayoutWidth: textWidth,
                            layoutTransitionActive: sidebarTransitioning,
                            restingBottomInset: restingInset,
                            onComposerBottomInsetChange: { composerBottomInset = $0 },
                            layout: layout,
                            scrollController: chatScroll
                        )
                        .equatable()
                    }
                    .environment(\.layoutDirection, contentDirection)
                    .frame(width: CGFloat(chatWidth), height: columnHeight)
                    .accessibilityHidden(page == .more || overlayHistory || covered)
                    .overlay {
                        if page == .more || (builtTabs.contains(.more) && model.canUseAccount) {
                            KeptPage(isShown: page == .more, model: model) {
                                HomeMorePage(topInset: topInset, bottomInset: restingInset ?? 12, overhang: overhang,
                                             headerClearance: chatClearance, showsHistoryToggle: !(layout.usesDockedSidebar && sidebar.isOpen),
                                             onToggleHistory: { setHistoryOpen(!sidebar.isOpen, in: layout) }, onSearch: { sidebarSearch = $0 })
                            }
                            .padding(.bottom, -overhang)
                            .allowsHitTesting(page == .more)
                            .accessibilityHidden(page != .more || overlayHistory || covered)
                            // Pages swap at once; a fading page would swallow the next tap.
                            .transition(.identity)
                        }
                    }
                    .overlay(alignment: .top) {
                        if showsTabBar {
                            let railCenter = AppSideRail.margin + AppSideRail.controlSize / 2
                            HomeTabBar(tabs: model.homeTabs, selection: $homeTab, onReselect: {
                                if $0 == .home, !homeEmpty { returnHome() }
                                if $0 == .images, imagesShowChat { showImagePage() }
                            }, vertical: rail != nil)
                                .position(x: CGFloat(rail.map { $0.isLeading ? railCenter : chatWidth - railCenter } ?? chatWidth / 2),
                                          y: rail != nil ? fullHeight - AppSideRail.margin - HomeTabBar.railSize(model.homeTabs.count).height / 2
                                              : fullHeight - CoveyLayout.tabBarCenter(bottomInset: screenBottom))
                                .modifier(HidesWithKeyboard())
                                .opacity(recordingVoice ? 0 : 1)
                                .allowsHitTesting(!recordingVoice)
                                .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: recordingVoice)
                                .accessibilityHidden(overlayHistory || covered || recordingVoice)
                        }
                    }
                    .environment(\.sideRail, rail)
                    // A plain value instead of `.disabled`, whose closure looks new each time and has every text below it checked again.
                    .environment(\.isEnabled, !(historyBusy || !model.canUseAccount || loginVisible || modalVisible || sidebar.dragProgress != nil))
                    .allowsHitTesting(!(overlayHistory && sidebar.isOpen) && model.canUseAccount && !loginVisible)
                    // The drawer has no panel of its own: the chat recedes, blurs and pales behind the list.
                    .scaleEffect(overlayHistory && !reduceMotion ? 1 - 0.054 * progress : 1)
                    .blur(radius: overlayHistory ? 22 * progress : 0)
                    .overlay {
                        if overlayHistory {
                            DrawerVeil(progress: progress)
                                .padding(.bottom, -max(60, geometry.safeAreaInsets.bottom))
                                .contentShape(Rectangle())
                                .onTapGesture { if !historyBusy { setHistoryOpen(false, in: layout) } }
                                // A drawer on its way out no longer catches taps meant for the chat.
                                .allowsHitTesting(sidebar.isOpen || sidebar.dragProgress != nil)
                                .accessibilityHidden(true)
                        }
                    }
                    .offset(x: CGFloat(chatStart))

                    historyContent
                    .environment(\.sideRail, rail)
                    .environment(\.layoutDirection, contentDirection)
                    .overlay(alignment: .topTrailing) {
                        if !layout.usesDockedSidebar && sidebar.isOpen {
                            // Beside the list only, so assistive technology never finds it on top of a row.
                            Button { setHistoryOpen(false, in: layout) } label: { Color.clear.contentShape(Rectangle()) }
                                .buttonStyle(.plain)
                                .disabled(historyBusy)
                                .frame(width: max(0, CGFloat(canvasWidth - layout.historyWidth)), height: max(0, fullHeight - topInset - 140 - max(0, screenBottom)))
                                .padding(.top, topInset)
                                .accessibilityLabel(L10n.text("关闭聊天历史"))
                                .accessibilityIdentifier("chat-history-dismiss")
                        }
                    }
                    .frame(width: layout.usesDockedSidebar ? CGFloat(layout.historyWidth) : CGFloat(canvasWidth), height: fullHeight)
                    .offset(x: layout.usesDockedSidebar ? -CGFloat(layout.historyWidth * (1 - progress)) : 0)
                    .opacity(!visible ? 0 : layout.usesDockedSidebar ? 1 : progress)
                    .allowsHitTesting(sidebar.isOpen && sidebar.dragProgress == nil && model.canUseAccount && !loginVisible && !modalVisible)
                    .accessibilityHidden(!sidebar.isOpen || loginVisible || modalVisible || !model.isAuthenticated)
                }
                .frame(width: CGFloat(canvasWidth), height: geometry.size.height, alignment: .topLeading)
            }
            .onPreferenceChange(VoiceRecordingKey.self) { recordingVoice = $0 }
            .coordinateSpace(name: "appCanvas")
            .contentShape(Rectangle())
            .gesture(SidebarPanGesture(
                layout: layout,
                isOpen: sidebar.isOpen,
                // Everywhere but in a conversation pushed over the image page, where the swipe leads back.
                opensOnThisPage: !(page == .images && imagesShowChat),
                isEnabled: model.canUseAccount && !model.isVoiceBusy && !historyBusy && !loginVisible && !modalVisible
                    && !layout.requiresHistoryColumn,
                onChange: { x in
                    sidebarSettleRequest = UUID()
                    beginSidebarMotion(in: layout)
                    var transaction = Transaction()
                    transaction.animation = nil
                    withTransaction(transaction) {
                        sidebar.updateDrag(translation: x, width: layout.historyWidth)
                    }
                },
                onEnd: { x, predicted in
                    setHistoryOpen(SidebarDragPolicy.shouldOpen(initiallyOpen: sidebar.isOpen,
                        translation: x, predictedTranslation: predicted, width: layout.historyWidth), in: layout)
                },
                onCancel: { setHistoryOpen(sidebar.isOpen, in: layout) }
            ))
            .environment(\.appWindowLayout, layout)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: loginVisible)
            .task(id: canOpenSubscription) {
                guard canOpenSubscription, !Task.isCancelled else { return }
                pendingSubscription = false
                model.sheet = .subscription
            }
            .task(id: canOpenDuoEvent) {
                guard canOpenDuoEvent, !Task.isCancelled else { return }
                setHistoryOpen(true, in: layout)
                pendingDuoEvent = false
            }
            .task(id: QuickEntryTrigger(request: quickEntries.request?.id, ready: scenePhase == .active && model.canUseAccount
                                        && !model.isBootstrapping && !loginVisible)) {
                await openQuickEntry(in: layout)
            }
            .task(id: SharedInboxTrigger(check: shareCheck, ready: canReceiveShare, busy: composerIsBusy)) {
                await receiveSharedItems(in: layout)
            }
            .onAppear { applyDockedHistoryPreference(in: layout) }
            .onChange(of: model.canUseAccount && !loginVisible) { _, ready in
                if ready { applyDockedHistoryPreference(in: layout) }
            }
            .onChange(of: layout) { previous, next in
                sidebar.cancelDrag()
                if previous.usesDockedSidebar != next.usesDockedSidebar {
                    if !next.usesDockedSidebar { sidebar.setOpen(false) }
                    clearTransientHistory()
                }
                if previous.usesDockedSidebar != next.usesDockedSidebar
                    || previous.requiresHistoryColumn != next.requiresHistoryColumn {
                    // Unfolding, folding into a book, or widening a Split View window brings back two columns.
                    applyDockedHistoryPreference(in: next)
                }
                sidebarSettleRequest = UUID()

                sidebarTransitioning = false; chatScroll.cancelSidebarReflow()
            }
            .onChange(of: model.sheet) { previous, destination in
                let resolved = presentation.transition(from: previous, to: destination)
                if resolved != destination { model.sheet = resolved }
                if resolved == .history {
                    setHistoryOpen(true, in: layout)
                } else if destination == nil && previous == .history && !layout.usesDockedSidebar {
                    setHistoryOpen(false, in: layout, afterNavigation: true)
                }
            }
            .fullScreenCover(item: modalBinding) { sheet in
                SheetHost(sheet: sheet)
                    .environmentObject(model)
                    .environment(\.appWindowLayout, layout)
                    .environment(\.layoutDirection, contentDirection)
            }
            .fullScreenCover(item: $sidebarSearch, onDismiss: model.finishSidebarSearchNavigation) { origin in
                SidebarSearchView(origin: origin, close: { sidebarSearch = nil }, openedConversation: {
                    sidebarSearch = nil
                    if !layout.usesDockedSidebar { setHistoryOpen(false, in: layout, afterNavigation: true) }
                })
                .environmentObject(model)
                .environment(\.appWindowLayout, layout)
                .environment(\.layoutDirection, contentDirection)
                .id(model.owner)
            }
        }
    }

    @MainActor
    private func restoreLoginWhenAvailable() async {
        // Do not mistake a locked device's unavailable Keychain for a missing login.
        guard UIApplication.shared.isProtectedDataAvailable else { return }
        await model.bootstrap()
        if model.requiresAuthentication { model.sheet = .login }
        await handleOpenRequest()
    }

    private var modalBinding: Binding<AppSheet?> {
        let presented = presentation.modal(for: model.sheet)
        return Binding {
            guard model.isAuthenticated else { return nil }
            return presentation.modal(for: model.sheet)
        } set: { destination in
            if let destination {
                guard model.sheet == presented, model.isAuthenticated else { return }
                model.sheet = destination
            } else {
                let resolved = presentation.dismissing(presented, current: model.sheet)
                if resolved != model.sheet { model.sheet = resolved }
            }
        }
    }

    private func showImagePage() { withAnimation(ImagePush.motion(reduceMotion: reduceMotion)) { imagesShowChat = false } }

    /// Leaves the open conversation for the empty home page; text that was not sent yet comes along.
    private func returnHome() {
        let text = model.draft
        Task {
            await model.newConversation()
            if model.conversation == nil { model.draft = text }
        }
    }

    private func setHistoryOpen(_ open: Bool, in layout: AppWindowLayout, afterNavigation: Bool = false) {
        guard model.canUseAccount, afterNavigation || !sidebar.isOpen || !historyNavigationBusy else { return }
        guard sidebar.isOpen != open || sidebar.dragProgress != nil else { return }
        sidebarSettleRequest = UUID()
        beginSidebarMotion(in: layout)
        sidebar.setOpen(open)
        if layout.usesDockedSidebar && !layout.requiresHistoryColumn { dockedHistoryCollapsed = !open }
        if layout.usesDockedSidebar || !open { clearTransientHistory() }
        else { model.sheet = .history }
    }

    /// Docked history follows the person's last choice; a book posture always keeps its own page.
    private func applyDockedHistoryPreference(in layout: AppWindowLayout) {
        guard layout.usesDockedSidebar, model.canUseAccount, !loginVisible else { return }
        let open = layout.requiresHistoryColumn || !dockedHistoryCollapsed
        guard sidebar.isOpen != open else { return }
        sidebarSettleRequest = UUID()
        beginSidebarMotion(in: layout)
        sidebar.setOpen(open)
        clearTransientHistory()
    }

    private func beginSidebarMotion(in layout: AppWindowLayout) {
        sidebarTransitioning = true
        if layout.usesDockedSidebar { chatScroll.beginWidthReflow() }
    }

    private func clearTransientHistory() {
        let resolved = presentation.clearTransientHistory(current: model.sheet)
        if resolved != model.sheet { model.sheet = resolved }
    }

    private func resetSidebar() {
        sidebar.setOpen(false)
        sidebarSettleRequest = UUID()
        sidebarTransitioning = false
        historyNavigationBusy = false
        chatScroll.cancelWidthReflow()
        clearTransientHistory()
    }

    /// A widget or a control was tapped: whatever covers the chat closes, then the chat page takes over.
    /// Runs again with every change of the trigger, so a request made during start-up or sign-in waits for its end.
    private func openQuickEntry(in layout: AppWindowLayout) async {
        guard let request = quickEntries.request, scenePhase == .active, model.canUseAccount, !model.isBootstrapping,
              !loginVisible else { return }
        // The camera is open already, or someone is speaking: that is what is being written, and it stays.
        if model.isVoiceBusy || (request.entry == .camera && PresentedPages.cameraIsOpen) { return quickEntries.discard(request) }
        uncoverChat(in: layout)
        // A question on screen is answered first.
        while !(await PresentedPages.close(unless: { model.aiDataDisclosure != nil })) {
            guard !Task.isCancelled else { return }
            guard request.isFresh else { return quickEntries.discard(request) }
        }
        guard !Task.isCancelled else { return }
        if request.isFresh { quickEntries.deliver(request) } else { quickEntries.discard(request) }
    }

    private func uncoverChat(in layout: AppWindowLayout) {
        sidebarSearch = nil
        if model.sheet?.isModalSheet == true { model.sheet = nil }
        if sidebar.isOpen, !layout.usesDockedSidebar { setHistoryOpen(false, in: layout, afterNavigation: true) }
        homeTab = .home
    }

    /// A system search result opens its conversation once start-up and sign-in are done,
    /// and only when it belongs to the person signed in now.
    private func openPendingSearchItem() {
        guard !model.isBootstrapping, model.canUseAccount else { return }
        if let id = pendingConversationLink {
            // From a notification: the conversation is looked up for the signed-in person only.
            pendingConversationLink = nil
            openRouter.enqueue(id, owner: model.owner)
        }
        if pendingHome {
            pendingHome = false
            // A message being written on the home page stays.
            if model.conversation != nil || model.draft.isEmpty { openRouter.enqueue(.newConversation, owner: model.owner) }
        }
        guard let identifier = pendingSearchItem else { return }
        pendingSearchItem = nil
        guard let id = SystemSearch.conversation(from: identifier, scope: ChatPreferences.scope(model.owner)) else { return }
        openRouter.enqueue(id, owner: model.owner)
    }

    private var canReceiveShare: Bool {
        scenePhase == .active && model.canUseAccount && !model.isBootstrapping && !loginVisible
    }
    /// Signed in, past every page that has to be finished first, and nothing under way.
    private var canAskForUpdate: Bool {
        opened && canReceiveShare && shownReminder == nil && !composerIsBusy && !recordingVoice
            && model.sheet?.isModalSheet != true && sidebarSearch == nil
    }
    private var composerIsBusy: Bool {
        model.isGenerating || model.isVoiceBusy || model.isEditingMessage || model.isImportingAttachments
    }

    /// Picks up what the share extension left in the App Group. Runs again with every change of the trigger,
    /// so a share waits for the end of start-up, of sign-in, or of what the composer is busy with.
    private func receiveSharedItems(in layout: AppWindowLayout) async {
        guard canReceiveShare, !receivingShare, let root = SharedInbox.defaultRoot,
              !SharedInbox.pending(root: root).isEmpty else { return }
        if composerIsBusy {
            // Files being added take a moment; the rest can last, so the person is told.
            if model.isImportingAttachments { return }
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            model.banner = L10n.text("已收到分享的内容，当前操作完成后会放进输入框。")
            return
        }
        uncoverChat(in: layout)
        // A question on screen is answered first.
        while !(await PresentedPages.close(unless: { model.aiDataDisclosure != nil })) { guard !Task.isCancelled else { return } }
        guard !Task.isCancelled, !receivingShare else { return }
        receivingShare = true
        // On its own: a change of the trigger must not stop files half-way.
        Task {
            var received = true
            for item in SharedInbox.pending(root: root) where received {
                received = await SharedInboxReceiver.receive(item, root: root, model: model)
            }
            receivingShare = false
            if received { shareCheck = UUID() }
        }
    }

    private func handleOpenRequest() async {
        // Kept until the first-run pages are answered.
        guard setupStep == nil else { return }
        if signInVisible || (!model.isBootstrapping && model.requiresAuthentication) {
            openRouter.request = nil
            return
        }
        guard let request = openRouter.request, !model.isBootstrapping, model.canUseAccount else { return }
        openRouter.request = nil
        guard Date().timeIntervalSince(request.createdAt) < 60, request.owner == model.owner else { return }
        switch request.action {
        case .open(let id): await model.openConversation(id)
        case .newConversation: await model.newConversation()
        case .draft(let text):
            await model.newConversation()
            guard model.canUseAccount, request.owner == model.owner else { return }
            model.draft = text
        }
    }
}

/// Pale wash over the receding chat, darkest along the edge the list hangs from.
private struct DrawerVeil: View {
    let progress: Double
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let dark = scheme == .dark
        ZStack(alignment: .leading) {
            (dark ? Color.black.opacity(0.62) : Color.white.opacity(0.72))
            LinearGradient(colors: [dark ? .white.opacity(0.1) : .black.opacity(0.105), .clear], startPoint: .leading, endPoint: .trailing)
                // 270 of 440 points on a phone, 580 of 951 across an unfolded iPhone Duo.
                .containerRelativeFrame(.horizontal) { width, _ in width * 0.61 }
        }
        .opacity(progress)
        .environment(\.layoutDirection, .leftToRight)
    }
}

private struct QuickEntryTrigger: Equatable {
    let request: UUID?
    let ready: Bool
}

/// Pages that views deep in the chat opened themselves, such as the picture viewer or the photo picker.
@MainActor
private enum PresentedPages {
    private static var root: UIViewController? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }?.keyWindow?.rootViewController
    }
    private static var open: [UIViewController] {
        Array(sequence(first: root?.presentedViewController, next: { $0?.presentedViewController }).compactMap { $0 })
    }
    static var isOpen: Bool { !open.isEmpty }
    static var cameraIsOpen: Bool {
        // SwiftUI puts a camera page into a page of its own.
        open.flatMap { [$0] + $0.children }.contains { ($0 as? UIImagePickerController)?.sourceType == .camera || $0 is VNDocumentCameraViewController }
    }

    /// Closes them. False while something is still there; a question is never closed, it waits for its answer.
    static func close(unless asking: @MainActor () -> Bool) async -> Bool {
        // Time for the pages just closed through their own state.
        for _ in 0..<12 {
            do { try await Task.sleep(for: .milliseconds(60)) } catch { return false }
            if open.isEmpty { return true }
        }
        if !asking(), !open.contains(where: { $0 is UIAlertController || $0.isBeingDismissed || $0.isBeingPresented }) {
            root?.dismiss(animated: true)
        }
        return false
    }
}

private struct LoginRecoveryTrigger: Equatable {
    let identity: Int
    let active: Bool
}

private struct NetworkRegionVerificationView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                CoveyMark(size: 44).foregroundStyle(CoveyColor.brand)
                Text(L10n.text("请检查网络连接，然后重新打开 Covey。"))
                    .foregroundStyle(CoveyColor.stone)
            }
            .multilineTextAlignment(.center)
            .padding(24)
            .frame(maxWidth: 440)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .accessibilityIdentifier("network-region-verification")
        .accessibilityAddTraits(.isModal)
        .task { model.showError(L10n.text("暂时无法确认网络地区"), L10n.text("请检查网络连接，然后重新打开 Covey。")) }
    }
}

/// Covers the app where Covey is not offered, until the person goes on to their chats and account.
private struct RegionNoticeView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 18) {
                    CoveyMark(size: 44)
                        .foregroundStyle(CoveyColor.brand)
                        .accessibilityHidden(true)
                    Text(L10n.text("Covey 暂不向中国大陆提供服务"))
                        .font(.title.weight(.semibold))
                        .foregroundStyle(CoveyColor.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(L10n.text("你仍可以查看和导出本机对话、管理订阅、申请退款或注销账号。离开中国大陆后，Covey 会恢复正常使用。"))
                        .font(.body)
                        .foregroundStyle(CoveyColor.stone)
                    Button(L10n.text("查看对话和账号")) { model.readRegionNotice() }
                        .buttonStyle(InkButtonStyle())
                        .frame(maxWidth: 340)
                        .padding(.top, 8)
                        .accessibilityIdentifier("region-notice-continue")
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 440)
                .padding(24)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(CoveyColor.paper.ignoresSafeArea())
        .accessibilityIdentifier("region-notice")
        .accessibilityAddTraits(.isModal)
        .onAppear { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    }
}
