import PhotosUI
import SwiftUI
import UIKit

struct AuthenticationView: View {
    var closedDuo = false
    var hidesDuoChrome = false
    /// Signed in: the page plays its way out and shows the home page behind it.
    var leaving = false
    @EnvironmentObject private var model: AppModel
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.appWindowLayout) private var windowLayout
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showsSignInFlow = false
    @State private var stage: Stage = .entry
    @State private var method: Method = .password
    @State private var hasAgreedToTerms = false
    @State private var hasAgreedToQQPrivacy = false
    @State private var agreementIncludesQQ = false
    @State private var showAgreement = false
    @State private var agreementAction: (() -> Void)?
    @State private var afterFlowDismissal: (() -> Void)?
    @State private var recent: RecentPasswordAccount?
    @State private var quickAccount: RecentPasswordAccount?
    @State private var passwordVisible = false
    @State private var showHelp = false
    @State private var account = ""
    @State private var username = ""
    @State private var signupAvatar: String?
    @State private var avatarItem: PhotosPickerItem?
    @State private var avatarLoading = false
    @State private var password = ""
    @State private var code = ""
    @State private var formCodeSent = false
    @State private var busy = false
    @State private var notice: String?
    @State private var formCodeCooldown = Date.distantPast
    @State private var loginCodeDelivery: LoginCodeDelivery?
    @State private var formHistory: [Method] = []
    @State private var registration: PendingRegistration?
    @State private var operation: Task<Void, Never>?
    @State private var operationID: UUID?
    @StateObject private var appleAuthorization = AppleAccountAuthorization()
    @StateObject private var gitHubAuthorization = GitHubAccountSignIn()
    @FocusState private var focusedField: Field?
    private let flow = MarkFlow.shared
    /// The first page: its content has arrived, and its mark has risen from the middle.
    @State private var entryShown = false
    @State private var risen = false
    /// The pages over it: covering the first page, with the mark in its place on them.
    @State private var covering = false
    @State private var closing = false
    @State private var markAway = false
    @State private var landing = false
    @State private var direction = SignInDirection.up

    private enum Stage { case entry, methods, form }
    private enum Method: String { case password, code, signup, federatedSignup, reset }
    private enum Field { case account, username, password, visiblePassword, code }

    private struct FormContext: Equatable {
        let method: Method
        let account: String
        let serviceURL: String
        let owner: String
    }

    private struct LoginCodeDelivery {
        let context: FormContext
        let sentAt: Date?
        let resendAt: Date
    }

    private struct PendingRegistration {
        let proof: FederatedRegistration
        let identity: Int
    }

    private var title: String {
        switch method {
        case .password: L10n.text("密码登录")
        case .code: currentLoginCode != nil ? L10n.text("请查收验证码") : L10n.text("邮箱验证码登录")
        case .signup, .federatedSignup: L10n.text("创建 Covey 账号")
        case .reset: L10n.text("重置密码")
        }
    }

    private var accountLabel: String {
        if stage == .methods || method == .password { return L10n.text("邮箱或用户名") }
        if method == .federatedSignup, registration?.proof.allowsEmailVerification == true {
            return L10n.text("联系邮箱（选填）")
        }
        return L10n.text("邮箱")
    }
    private var needsPassword: Bool { method == .password || method == .signup || method == .reset }
    private var offersFederatedEmail: Bool {
        guard method == .federatedSignup, let proof = registration?.proof else { return false }
        return proof.requiresEmailVerification || proof.allowsEmailVerification
    }
    private var needsFederatedEmail: Bool {
        offersFederatedEmail && (registration?.proof.requiresEmailVerification == true || !cleanAccount.isEmpty)
    }
    private var needsCode: Bool { method == .code || method == .signup || method == .reset || needsFederatedEmail }
    private var isRegistering: Bool { method == .signup || method == .federatedSignup }
    private var cleanAccount: String { account.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var emailValid: Bool {
        cleanAccount.range(of: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", options: .regularExpression) != nil && cleanAccount.count <= 254
    }
    private var passwordValid: Bool { (8...128).contains(password.count) }
    private var codeValid: Bool { code.utf8.count == 6 && code.utf8.allSatisfy { (48...57).contains($0) } }
    private var usernameValid: Bool { AuthInputPolicy.username(username) != nil }
    private var avatarValid: Bool { signupAvatar != nil }
    private var passwordFocus: Field { passwordVisible ? .visiblePassword : .password }
    private var currentLoginCode: LoginCodeDelivery? {
        guard let loginCodeDelivery, loginCodeDelivery.context == formContext else { return nil }
        let expiresAt = loginCodeDelivery.sentAt?.addingTimeInterval(600) ?? .distantPast
        return max(expiresAt, loginCodeDelivery.resendAt) > Date() ? loginCodeDelivery : nil
    }
    private var codeSent: Bool { method == .code ? currentLoginCode?.sentAt != nil : formCodeSent }
    private var cooldownUntil: Date {
        if method == .code { return currentLoginCode?.resendAt ?? .distantPast }
        return formCodeCooldown
    }
    private var canSubmit: Bool {
        if busy || appleAuthorization.working || model.isSigningOut { return false }
        if method == .password { return !cleanAccount.isEmpty && !password.isEmpty && password.count <= 128 }
        if method == .code { return emailValid && codeValid }
        if method == .federatedSignup {
            return registration != nil && usernameValid && avatarValid && (!needsFederatedEmail || (emailValid && codeSent && codeValid))
        }
        // A code from an earlier visit to this page is still good for ten minutes, so the server alone decides about it.
        return emailValid && codeValid && passwordValid && (method != .signup || (usernameValid && avatarValid))
    }
    private var canCloseAuthentication: Bool {
        model.isAuthenticated && !model.isSigningOut && model.sheet == .login
    }
    private var formContext: FormContext {
        FormContext(method: method, account: cleanAccount, serviceURL: model.activeServiceURL, owner: model.owner)
    }
    /// What leaves fades where it is; what arrives comes in piece by piece, see ArrivingPage.
    private var pageTransition: AnyTransition {
        reduceMotion ? .opacity : .asymmetric(insertion: .identity, removal: .opacity.animation(SignInMotion.leave))
    }
    private var waiting: Bool { busy || appleAuthorization.working }
    /// The page whose mark is on show.
    private var markPage: String { showAgreement ? "agreement" : stage == .methods ? "methods" : "form-" + method.rawValue }

    private var adaptiveRow: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 16))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 16))
    }

    var body: some View {
        entryContent
            // `showAgreement` has to be read here, not only inside the cover: SwiftUI builds a cover from the last
            // evaluated body, so opening it straight on the agreement would otherwise show an empty page.
            .accessibilityHidden(stage != .entry || showAgreement)
            .overlay(alignment: .topTrailing) {
                if canCloseAuthentication {
                    closeButton(action: closeAuthentication)
                        .keyboardShortcut(.cancelAction)
                        .padding(.trailing, 16)
                        .padding(.top, 16)
                }
            }
            .background(CoveyColor.paper.opacity(landing ? 0 : 1).ignoresSafeArea())
            .foregroundStyle(CoveyColor.ink)
            .tint(CoveyColor.accentText)
            .allowsHitTesting(!leaving)
            .onAppear(perform: arrive)
            .onChange(of: waiting) { _, waiting in flow.wait(waiting) }
            .onChange(of: leaving) { _, leaving in
                if leaving { leave() }
                // Signing in was needed again before this page had gone.
                else { landing = false; entryShown = true; HomeMark.shared.expect(); flow.push() }
            }
            .toolbar(.hidden, for: .navigationBar)
            .disabled(appleAuthorization.working)
            .fullScreenCover(isPresented: $showsSignInFlow, onDismiss: finishFlowDismissal) {
                signInFlow
            }
            .task(id: model.serviceURL) { recent = model.recentPasswordAccount() }
            .onChange(of: account) { old, new in
                // AutoFill can write the same address again; the code sent to it stays good.
                guard old.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                        != new.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return }
                code = ""
                formCodeSent = false
                notice = nil
            }
            .onChange(of: model.serviceURL) { _, _ in returnToEntry() }
            .onDisappear {
                HomeMark.shared.land()
                guard !showsSignInFlow else { return }
                cancel()
                appleAuthorization.cancel()
                clearSensitiveFields()
            }
            .accessibilityAction(.escape) {
                if canCloseAuthentication { closeAuthentication() }
            }
    }

    private var signInFlow: some View {
        Group {
            if closedDuo {
                NavigationStack {
                    signInPages
                        .ignoresSafeArea(.container, edges: showsSignInChrome ? .top : [])
                        .containerBackground(.clear, for: .navigation)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar(showsSignInChrome ? .visible : .hidden, for: .navigationBar)
                        .toolbar {
                            if showsSignInChrome {
                                ToolbarItem(placement: .cancellationAction) {
                                    Button(L10n.text("关闭登录"), systemImage: "xmark", action: dismissSignIn)
                                        .labelStyle(.iconOnly)
                                        .accessibilityIdentifier("sign-in-close")
                                        .keyboardShortcut(stage == .methods ? .cancelAction : nil)
                                }
                            }
                        }
                }
            } else {
                signInPages.safeAreaInset(edge: .top, spacing: 0) {
                    if showsSignInChrome {
                        signInToolbar.opacity(covering ? 1 : 0).animation(SignInMotion.leave, value: covering)
                    }
                }
            }
        }
        .background(CoveyColor.paper.opacity(covering ? 1 : 0).animation(SignInMotion.cover, value: covering).ignoresSafeArea())
        .foregroundStyle(CoveyColor.ink)
        .tint(CoveyColor.accentText)
        .allowsHitTesting(covering && !leaving)
        .presentationBackground(.clear)
        .onAppear(perform: cover)
        .preferredColorScheme(colorScheme)
        .statusBarHidden(hidesDuoChrome)
        .persistentSystemOverlays(hidesDuoChrome ? .hidden : .automatic)
        .fullScreenCover(isPresented: $showHelp) {
            NavigationStack {
                AppHelpView()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L10n.text("关闭"), systemImage: "xmark") {
                                showHelp = false
                            }
                            .labelStyle(.iconOnly)
                            .accessibilityIdentifier("close-authentication-help")
                            .frame(minWidth: 44, minHeight: 44)
                            .keyboardShortcut(.cancelAction)
                        }
                    }
            }
            .background(CoveyColor.paper.ignoresSafeArea())
        }
        .accessibilityAction(.escape) {
            if showAgreement {
                declineAgreement()
            } else if showHelp {
                showHelp = false
            } else {
                back()
            }
        }
    }

    private var showsSignInChrome: Bool { !showAgreement && stage != .entry }

    private var signInPages: some View {
        ZStack(alignment: .top) {
            if showAgreement {
                ArrivingPage(direction: direction) { agreementPage }.transition(pageTransition)
            } else if stage == .methods {
                ArrivingPage(direction: direction) { methodsContent }.transition(pageTransition)
            } else if stage == .form {
                VStack(spacing: 0) {
                    // Keep the native close button in the same slot on the folded display.
                    if closedDuo { signInToolbar }
                    if method == .password || method == .code {
                        ArrivingPage(direction: direction) { loginFormContent }.id(method).transition(pageTransition)
                            .frame(maxWidth: min(600, CGFloat(windowLayout.authenticationWidth)))
                    } else {
                        ArrivingPage(direction: direction) { formContent }.id(method).transition(pageTransition)
                            .frame(maxWidth: CGFloat(windowLayout.authenticationWidth))
                    }
                }
                .transition(pageTransition)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .opacity(covering ? 1 : 0)
        // Going back, the pages are gone before the first page's content returns.
        .animation(SignInMotion.leave, value: covering)
        .overlayPreferenceValue(MarkPlaceKey.self, alignment: .topLeading) { places in
            GeometryReader { geometry in travellingMark(places[markPage], in: geometry) }
                .allowsHitTesting(false)
        }
    }

    /// The one mark above the pages. It comes from the first page and goes back there, or on to the home page.
    @ViewBuilder
    private func travellingMark(_ place: MarkPlace?, in geometry: GeometryProxy) -> some View {
        if let place, markAway || !covering {
            let window = geometry.frame(in: .global)
            let outside = (landing ? HomeMark.shared.frame : nil) ?? flow.entryFrame
            let frame = covering ? geometry[place.bounds] : outside.offsetBy(dx: -window.minX, dy: -window.minY)
            FlowingMark(flow: flow)
                .frame(width: frame.width, height: frame.height)
                .position(x: frame.midX, y: frame.midY)
                .opacity(covering && !place.visible ? 0 : landing && HomeMark.shared.frame == nil ? 0 : 1)
        }
    }

    // MARK: Moving between the pages

    /// The first page: the mark rises from where the launch logo stood, its waves set off, and the name and buttons follow.
    private func arrive() {
        HomeMark.shared.expect()
        flow.wait(waiting)
        guard !risen else { return }
        // Known before anything arrives, or its row would stand there ahead of the others.
        recent = model.recentPasswordAccount()
        guard !reduceMotion else { risen = true; entryShown = true; return }
        flow.push()
        withAnimation(SignInMotion.rise.delay(0.08)) { risen = true }
        Task {
            try? await Task.sleep(for: .milliseconds(30))
            if !showsSignInFlow, !leaving { entryShown = true }
        }
    }

    /// Opens the pages over the first one. They come without the system's slide and arrive by themselves.
    private func openPages() {
        guard !showsSignInFlow else { return }
        direction = .up
        entryShown = reduceMotion
        withoutAnimation { showsSignInFlow = true }
    }

    private func cover() {
        guard !covering, !closing else { return }
        flow.push()
        markAway = true
        withAnimation(reduceMotion ? SignInMotion.cover : SignInMotion.travel) { covering = true }
    }

    private func closePages() {
        guard showsSignInFlow, !closing else { return }
        closing = true
        flow.push()
        entryShown = true
        withAnimation(reduceMotion ? SignInMotion.cover : SignInMotion.travel, completionCriteria: .logicallyComplete) {
            covering = false
        } completion: {
            markAway = false
            withoutAnimation { showsSignInFlow = false }
        }
    }

    /// Signed in: everything but the mark goes, and the mark flies to the one on the home page.
    private func leave() {
        flow.settle()
        HomeMark.shared.approach()
        entryShown = false
        withAnimation(reduceMotion ? SignInMotion.cover : SignInMotion.travel) {
            landing = true
            covering = false
        }
        Task {
            try? await Task.sleep(for: .seconds(SignInMotion.exit - 0.08))
            guard leaving else { return }
            // Both marks look the same and stand in the same place now.
            HomeMark.shared.land()
            // Before this page is taken away, or the system would slide the empty cover down.
            if showsSignInFlow { withoutAnimation { showsSignInFlow = false } }
        }
    }

    private func turnPage(_ way: SignInDirection, _ change: () -> Void) {
        direction = way
        flow.push()
        withAnimation(reduceMotion ? nil : SignInMotion.travel, change)
    }

    private func withoutAnimation(_ change: () -> Void) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction, change)
    }

    private var signInToolbar: some View {
        HStack(spacing: 12) {
            if stage == .form {
                signInCircleButton("chevron.backward", label: L10n.text("返回登录方式"),
                                   diameter: closedDuo ? 38 : 48, action: goBack)
                    .keyboardShortcut(.cancelAction)
            }
            Spacer()
            if stage == .form { helpButton }
            if !closedDuo {
                closeButton(action: dismissSignIn)
                    .keyboardShortcut(stage == .methods ? .cancelAction : nil)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .background(CoveyColor.paper)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: stage)
    }

    private var helpButton: some View {
        Button(L10n.text("帮助")) {
            showHelp = true
        }
        .font(.subheadline)
        .buttonStyle(AuthenticationTextButtonStyle())
    }

    private func goBack() {
        back()
    }

    private func dismissSignIn() {
        if stage == .form && canCloseAuthentication { closeAuthentication() }
        else { returnToEntry() }
    }

    private var entryContent: some View {
        GeometryReader { geometry in
            let buttonHeight: CGFloat = 56
            ScrollView {
                VStack(spacing: 0) {
                    VStack(spacing: 26) {
                        entryMark(from: Self.launchMark(in: geometry))
                        Text("Covey")
                            .font(.system(size: 30, weight: .semibold))
                            .textRenderer(RisingLetters(progress: entryShown ? 1 : 0))
                            .animation(entryShown ? .linear(duration: 0.7).delay(showsSignInFlow ? 0.16 : 0.6) : SignInMotion.leave, value: entryShown)
                            .frame(minHeight: 36)
                    }
                    .foregroundStyle(.primary)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Covey")

                    Spacer(minLength: 32)
                    if let recent, !model.isAuthenticated {
                        recentAccountButton(recent).arrives(0)
                        alternativeDivider.frame(height: 40).arrives(1)
                    }

                    providerButton(.apple, minimumHeight: buttonHeight, authorize: signInWithApple).arrives(2)
                    Button(L10n.text("登录或注册")) {
                        stage = .methods
                        openPages()
                    }
                    .buttonStyle(LoginPillStyle(outlined: true, height: buttonHeight))
                    .accessibilityIdentifier("login-or-register")
                    .arrives(4)
                    .padding(.top, 12)
                    statusNotice
                    LegalNotice()
                        .font(.footnote)
                        .tint(CoveyColor.authSecondary)
                        .foregroundStyle(CoveyColor.authSecondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 24)
                        .padding(.top, 12)
                        .padding(.horizontal, 10)
                        .arrives(6)
                }
                .environment(\.signInArrival, SignInArrival(shown: entryShown, offset: CGSize(width: 0, height: 26),
                                                            delay: showsSignInFlow ? 0.12 : 0.55))
                .frame(maxWidth: 600)
                .padding(.horizontal, 20)
                .padding(.top, min(100, geometry.size.height * 0.133))
                .padding(.bottom, min(44, geometry.size.height * 0.066))
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
                .disabled(busy || model.isSigningOut)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("auth-welcome-surface")
    }

    /// The middle of the whole window, safe areas included: where the opening leaves the mark.
    private static func launchMark(in geometry: GeometryProxy) -> CGPoint {
        let frame = geometry.frame(in: .global), insets = geometry.safeAreaInsets
        return CGPoint(x: frame.midX + (insets.trailing - insets.leading) / 2, y: frame.midY + (insets.bottom - insets.top) / 2)
    }

    private func entryMark(from launch: CGPoint) -> some View {
        let home = landing ? HomeMark.shared.frame : nil
        return FlowingMark(flow: flow)
            .frame(width: 48, height: 48)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { [flow] in flow.entryFrame = $0 }
            .visualEffect { [risen, landing] content, proxy in
                let here = proxy.frame(in: .global)
                let away = landing ? CGSize(width: (home?.midX ?? here.midX) - here.midX, height: (home?.midY ?? here.midY) - here.midY)
                    : risen ? .zero : CGSize(width: launch.x - here.midX, height: launch.y - here.midY)
                return content
                    .scaleEffect(landing ? (home?.width ?? here.width) / here.width : risen ? 1 : OpeningView.markSize / 48)
                    .offset(away)
                    .opacity(landing && home == nil ? 0 : 1)
            }
            .opacity(markAway ? 0 : 1)
    }

    private var alternativeDivider: some View {
        HStack(spacing: 12) {
            Rectangle().fill(CoveyColor.line).frame(height: 1)
            Text(L10n.text("或")).font(.system(size: 13)).fixedSize()
            Rectangle().fill(CoveyColor.line).frame(height: 1)
        }
        .accessibilityHidden(true)
    }

    private func recentAccountButton(_ summary: RecentPasswordAccount) -> some View {
        Button {
            clearSensitiveFields()
            // Saved only after a successful password login or registration on this device.
            hasAgreedToTerms = true
            account = summary.email
            quickAccount = summary
            method = .password
            stage = .form
            openPages()
        } label: {
            HStack(spacing: 12) {
                Text(summary.displayName.prefix(1).uppercased())
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Color(red: 0.50, green: 0.54, blue: 1), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(summary.displayName).font(.system(size: 16, weight: .semibold))
                    Text(summary.email).font(.system(size: 14)).foregroundStyle(CoveyColor.authSecondary)
                }
                .lineLimit(1)
                Spacer()
                Image(systemName: "chevron.forward")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(CoveyColor.stone)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.trailing, 8)
            .frame(minHeight: 66)
            .foregroundStyle(.primary)
            .overlay { RoundedRectangle(cornerRadius: 25).strokeBorder(CoveyColor.line, lineWidth: 1) }
            .contentShape(RoundedRectangle(cornerRadius: 25))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("recent-password-account")
    }

    private var methodsContent: some View {
        ScrollView {
            VStack(spacing: 0) {
                Color.clear
                    .frame(width: 36, height: 36)
                    .markPlace("methods")
                    .padding(.top, closedDuo ? 68 : 6)
                Text(L10n.text("登录或注册"))
                    .font(.title2.weight(.semibold))
                    .padding(.top, 12)
                    .accessibilityAddTraits(.isHeader)
                    .arrives(0)
                accountField.padding(.top, 22).arrives(1)
                Button {
                    if cleanAccount.isEmpty { focusedField = .account }
                    else { continueWithAccount() }
                } label: {
                    HStack(spacing: 8) {
                        if busy { ProgressView().tint(CoveyColor.authPrimaryText) }
                        Text(L10n.text("继续"))
                    }
                }
                .buttonStyle(LoginPillStyle(outlined: false, height: 54))
                .disabled(busy || appleAuthorization.working || model.isSigningOut)
                .accessibilityIdentifier("continue-with-account")
                .padding(.top, 16)
                .arrives(2)
                alternativeDivider.frame(height: 42).arrives(3)
                signInMethods
                statusNotice
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxWidth: CGFloat(windowLayout.authenticationWidth), maxHeight: .infinity)
        .task(id: suggestsPasskeys) { await suggestPasskeys() }
    }

    private func closeButton(action: @escaping () -> Void) -> some View {
        signInCircleButton("xmark", label: L10n.text("关闭登录"), action: action)
            .accessibilityIdentifier("sign-in-close")
    }

    private func signInCircleButton(_ symbol: String, label: String, diameter: CGFloat = 48,
                                    action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: diameter * (23.0 / 48.0), weight: .medium))
                .frame(width: diameter, height: diameter)
                .coveyGlass(.regular.interactive(), in: Circle())
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var signInMethods: some View {
        VStack(spacing: 12) {
            Button(action: signInWithPasskey) {
                Label(L10n.text("使用通行密钥登录"), systemImage: "person.badge.key")
                    .font(.body.weight(.medium))
                    .frame(maxWidth: .infinity, minHeight: 48)
            }
            .buttonStyle(.plain)
            .foregroundStyle(CoveyColor.ink)
            .background(CoveyColor.signInProviderSurface, in: Capsule())
            .overlay { Capsule().strokeBorder(CoveyColor.line, lineWidth: 1).allowsHitTesting(false) }
            .contentShape(Capsule())
            .accessibilityIdentifier("login-passkey")
            .arrives(4)
            providerButton(.google, authorize: signInWithGoogle).arrives(5)
            providerButton(.apple, authorize: signInWithApple).arrives(6)
            providerButton(.github, authorize: signInWithGitHub).arrives(7)
            providerButton(.qq) { _ in signInWithQQ() }.arrives(8)
        }
        .disabled(busy || appleAuthorization.working || model.isSigningOut)
    }

    private func providerButton(_ provider: LoginProviderButton.Provider, minimumHeight: CGFloat = 48,
                                authorize: @escaping (UIWindow) -> Void) -> some View {
        LoginProviderButton(provider: provider, minimumHeight: minimumHeight, authorize: authorize)
            .frame(maxWidth: .infinity)
            .background(provider == .apple ? .white : CoveyColor.signInProviderSurface, in: Capsule())
            .clipShape(Capsule())
            .overlay {
                Capsule().strokeBorder(CoveyColor.line, lineWidth: 1)
                    .allowsHitTesting(false)
            }
            .contentShape(Capsule())
    }

    private var agreementPage: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                CoveyMark(size: 24)
                    .foregroundStyle(CoveyColor.settingsPlanInk)
                    .frame(width: 52, height: 52)
                    .background(CoveyColor.settingsPlanSurface, in: RoundedRectangle(cornerRadius: 16))
                    .arrives(0)
                    .overlay { Color.clear.frame(width: 24, height: 24).markPlace("agreement", visible: false) }
                VStack(alignment: .leading, spacing: 8) {
                    Text(L10n.text("协议与隐私"))
                        .font(.largeTitle.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                    Text(L10n.text("请阅读以下协议与政策。"))
                        .font(.body)
                        .foregroundStyle(CoveyColor.stone)
                }
                .arrives(1)
                SettingsGroup(outlined: true) {
                    Link(destination: SettingsLinks.terms) {
                        SettingsRow(icon: "doc.text", title: L10n.text("用户协议"))
                    }
                    .accessibilityIdentifier("agreement-terms")
                    SettingsDivider()
                    Link(destination: SettingsLinks.privacy) {
                        SettingsRow(icon: "lock.shield", title: L10n.text("隐私政策"))
                    }
                    .accessibilityIdentifier("agreement-privacy")
                    SettingsDivider()
                    GlobalTransferAgreementRow()
                    if agreementIncludesQQ {
                        SettingsDivider()
                        Link(destination: QQAccountSignIn.privacyURL) {
                            SettingsRow(icon: "person.badge.shield.checkmark", title: L10n.text("QQ 互联 SDK 隐私保护声明"))
                        }
                        .accessibilityIdentifier("agreement-qq-privacy")
                    }
                }
                .arrives(2)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 24)
            .frame(maxWidth: 540, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 8) {
                Button(L10n.text("同意并继续"), action: acceptAgreement).buttonStyle(InkButtonStyle())
                Button(L10n.text("取消"), role: .cancel, action: declineAgreement).buttonStyle(MistButtonStyle())
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 12)
            .frame(maxWidth: 540)
            .arrives(3)
            .frame(maxWidth: .infinity)
            .background(CoveyColor.paper)
        }
        .accessibilityIdentifier("authentication-agreement")
    }

    private var loginFormContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 12) {
                    Color.clear
                        .frame(width: 26, height: 26)
                        .markPlace("form-" + method.rawValue)
                        .frame(width: 44, height: 44)
                    Text(title)
                        .font(.title2.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                        // After the mark has passed this place.
                        .arrives(6)
                }

                if method == .code {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(codeSent ? L10n.text("验证码已发送至 \(cleanAccount)。") : cleanAccount)
                        if !codeSent, currentLoginCode != nil {
                            Text(L10n.text("如已收到验证码，可直接使用。"))
                        }
                    }
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.authSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .arrives(1)
                    fieldCapsule { codeInput }
                        .disabled(busy || model.isSigningOut)
                        .background(KeyboardDismissExclusion())
                        .arrives(2)
                    submitButton.arrives(3)
                    codeDeliveryButton
                        .frame(maxWidth: .infinity)
                        .arrives(4)
                } else {
                    VStack(spacing: 10) {
                        if let quickAccount {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(quickAccount.displayName).font(.body.weight(.medium))
                                Text(quickAccount.email)
                                    .font(.subheadline)
                                    .foregroundStyle(CoveyColor.authSecondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(accountLabel)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(CoveyColor.authSecondary)
                                    .accessibilityHidden(true)
                                accountField
                            }
                        }
                        passwordField
                    }
                    .disabled(busy || model.isSigningOut)
                    .background(KeyboardDismissExclusion())
                    .arrives(1)

                    submitButton.arrives(3)
                    Button(L10n.text("忘记密码")) {
                        chooseMethod(.reset)
                    }
                    .font(.subheadline.weight(.medium))
                    .disabled(busy || model.isSigningOut)
                    .frame(maxWidth: .infinity)
                    .background(KeyboardDismissExclusion())
                    .arrives(4)
                }

                if method == .code || (emailValid && quickAccount == nil) {
                    VStack(spacing: 12) {
                        alternativeDivider
                        if method == .code {
                            Button(L10n.text("密码登录")) {
                                chooseMethod(.password)
                            }
                            .accessibilityIdentifier("use-password-login")
                        } else {
                            Button(L10n.text("邮箱验证码登录"), action: useEmailCode)
                                .accessibilityIdentifier("use-email-code")
                        }
                    }
                    .buttonStyle(MistButtonStyle())
                    .disabled(busy || model.isSigningOut)
                    .background(KeyboardDismissExclusion())
                    .arrives(5)
                }
                statusNotice
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(AuthenticationTextButtonStyle())
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
    }

    private var formContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(title)
                    .font(.title3.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .accessibilityAddTraits(.isHeader)
                    .arrives(0)
                    .background(alignment: .top) {
                        Color.clear.frame(width: 26, height: 26).markPlace("form-" + method.rawValue, visible: false).offset(y: -30)
                    }
                    .padding(.bottom, 16)

                VStack(spacing: 12) {
                    if method == .federatedSignup { avatarField.arrives(1); usernameField.arrives(2) }
                    if method != .federatedSignup || offersFederatedEmail {
                        accountField.arrives(method == .federatedSignup ? 3 : 1)
                    }
                    if method == .signup { avatarField.arrives(2); usernameField.arrives(3) }
                    if needsPassword { passwordField.arrives(method == .signup ? 4 : 2) }
                    if needsCode { codeField.arrives(method == .reset ? 3 : 5) }
                }
                .disabled(busy || model.isSigningOut)
                .background(KeyboardDismissExclusion())

                if needsCode && codeSent {
                    Text(L10n.text("验证码请求已提交。请查看邮箱及垃圾邮件文件夹。"))
                        .font(.footnote)
                        .foregroundStyle(CoveyColor.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }
                statusNotice
                if method == .signup || method == .reset {
                    Button(L10n.text("返回密码登录")) {
                        chooseMethod(.password)
                    }
                    .font(.subheadline)
                    .foregroundStyle(CoveyColor.accentText)
                    .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                    .disabled(busy || model.isSigningOut)
                    .background(KeyboardDismissExclusion())
                    .arrives(6)
                }
                if windowLayout.compactHeight {
                    submitButton
                        .padding(.top, 8)
                }
            }
            .padding(.horizontal, 28)
            .padding(.top, 20)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(AuthenticationTextButtonStyle())
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !windowLayout.compactHeight {
                submitButton
                    .padding(.horizontal, 28)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity)
                    .background(CoveyColor.paper)
            }
        }
    }

    private var submitButton: some View {
        Button {
            submit()
        } label: {
            HStack(spacing: 10) {
                if busy { ProgressView().tint(CoveyColor.accentForeground) }
                Text(busy ? L10n.text("正在处理…") : submitTitle)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .buttonStyle(InkButtonStyle())
        .accessibilityIdentifier("submit-authentication")
        .disabled(!canSubmit)
        // Acts before the keyboard leaves and moves it.
        .background(KeyboardDismissExclusion())
    }

    private var submitTitle: String {
        switch method {
        case .password, .code: L10n.text("继续")
        case .signup, .federatedSignup: L10n.text("注册并登录")
        case .reset: L10n.text("重置密码")
        }
    }

    private var accountField: some View {
        let placeholder = switch (stage, method) {
        case (.methods, _): accountLabel
        case (_, .federatedSignup): accountLabel
        default: L10n.text("请输入\(accountLabel)")
        }
        return fieldCapsule {
            TextField(placeholder, text: $account, prompt: Text(placeholder).foregroundStyle(CoveyColor.inputHint))
                .accessibilityLabel(accountLabel)
                .textContentType(method == .federatedSignup ? .emailAddress : .username)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.emailAddress)
                .submitLabel(method == .federatedSignup && !codeSent ? .done : .next)
                .focused($focusedField, equals: .account)
                .frame(minHeight: 44)
                .onSubmit {
                    if stage == .methods { continueWithAccount() }
                    else if method == .federatedSignup { focusedField = codeSent ? .code : nil }
                    else if isRegistering { focusedField = .username }
                    else if needsPassword { focusedField = passwordFocus }
                    else if needsCode { focusedField = .code }
                }
        }
    }

    /// Sign-up profile photo: required, sent as a 128 px JPEG with the registration.
    private var avatarField: some View {
        HStack(spacing: 14) {
            PhotosPicker(selection: $avatarItem, matching: .images) {
                ZStack {
                    Circle().strokeBorder(CoveyColor.stone.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: signupAvatar == nil ? [4, 3] : []))
                    if let image = avatarPreview {
                        Image(uiImage: image).resizable().scaledToFill().clipShape(Circle())
                    } else if avatarLoading {
                        ProgressView()
                    } else {
                        Image(systemName: "camera").foregroundStyle(CoveyColor.stone)
                    }
                }
                .frame(width: 56, height: 56)
                .contentShape(Circle())
            }
            .accessibilityLabel(L10n.text(signupAvatar == nil ? "选择头像" : "更换头像"))
            .accessibilityIdentifier("registration-avatar")
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.text("头像")).font(.subheadline.weight(.medium))
                Text(L10n.text(signupAvatar == nil ? "注册需要上传一张头像。" : "点按头像可更换。"))
                    .font(.footnote)
                    .foregroundStyle(CoveyColor.stone)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .onChange(of: avatarItem) { _, item in
            guard let item else { return }
            avatarLoading = true
            Task {
                let data = try? await item.loadTransferable(type: Data.self)
                let encoded = data.flatMap(AvatarEncoder.dataURL(from:))
                await MainActor.run {
                    avatarLoading = false
                    if let encoded { signupAvatar = encoded; notice = nil }
                    else { notice = L10n.text("头像格式不支持或图片过大，请换一张图片。") }
                }
            }
        }
    }

    private var avatarPreview: UIImage? {
        guard let signupAvatar, let comma = signupAvatar.firstIndex(of: ","),
              let data = Data(base64Encoded: String(signupAvatar[signupAvatar.index(after: comma)...])) else { return nil }
        return UIImage(data: data)
    }

    private var usernameField: some View {
        VStack(alignment: .leading, spacing: 6) {
            fieldCapsule {
                TextField(L10n.text("用户名"), text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(needsCode || needsPassword ? .next : .go)
                    .focused($focusedField, equals: .username)
                    .accessibilityIdentifier("registration-username")
                    .frame(minHeight: 44)
                    .onSubmit {
                        if method == .signup { focusedField = passwordFocus }
                        else if canSubmit { submit() }
                        else if needsFederatedEmail { focusedField = codeSent ? .code : .account }
                    }
            }
            Text(L10n.text("用户名需为 2–32 位字母、数字、下划线或连字符。"))
                .font(.footnote)
                .foregroundStyle(CoveyColor.stone)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 4)
        }
    }

    private var passwordField: some View {
        let label = method == .password ? L10n.text("密码") : L10n.text("新密码")
        let placeholder = method == .password ? L10n.text("请输入密码") : L10n.text("新密码（8 至 128 位）")
        let prompt = method == .password ? Text(placeholder).foregroundStyle(CoveyColor.authSecondary) : nil
        return fieldCapsule {
            HStack(spacing: 4) {
                ZStack {
                    SecureField(placeholder, text: $password, prompt: prompt)
                        .focused($focusedField, equals: .password)
                        .opacity(passwordVisible ? 0 : 1)
                        .allowsHitTesting(!passwordVisible)
                        .accessibilityHidden(passwordVisible)
                        .accessibilityLabel(label)
                    TextField(placeholder, text: $password, prompt: prompt)
                        .focused($focusedField, equals: .visiblePassword)
                        .opacity(passwordVisible ? 1 : 0)
                        .allowsHitTesting(passwordVisible)
                        .accessibilityHidden(!passwordVisible)
                        .accessibilityLabel(label)
                }
                .textContentType(method == .password ? .password : .newPassword)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(needsCode ? .next : .go)
                .frame(minHeight: 44)
                .onSubmit {
                    if needsCode { focusedField = .code }
                    else if canSubmit {
                        submit()
                    }
                }
                Button {
                    let wasEditing = focusedField == passwordFocus
                    passwordVisible.toggle()
                    if wasEditing { focusedField = passwordFocus }
                } label: {
                    Image(systemName: passwordVisible ? "eye.slash" : "eye")
                        .foregroundStyle(CoveyColor.stone)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(AuthenticationTextButtonStyle())
                .accessibilityLabel(passwordVisible ? L10n.text("隐藏密码") : L10n.text("显示密码"))
            }
        }
    }

    private var codeField: some View {
        fieldCapsule {
            adaptiveRow {
                codeInput
                codeDeliveryButton.fixedSize(horizontal: true, vertical: false)
            }
        }
    }

    private var codeInput: some View {
        let placeholder = L10n.text("六位邮箱验证码")
        let prompt = method == .code ? Text(placeholder).foregroundStyle(CoveyColor.authSecondary) : nil
        return TextField(placeholder, text: $code, prompt: prompt)
            .accessibilityLabel(L10n.text("邮箱验证码"))
            .textContentType(.oneTimeCode)
            .keyboardType(.numberPad)
            .submitLabel(.go)
            .focused($focusedField, equals: .code)
            .frame(minHeight: 44)
            .onChange(of: code) { _, value in
                code = AuthInputPolicy.verificationCode(value)
            }
            .onSubmit {
                if canSubmit {
                    submit()
                }
            }
    }

    private var codeDeliveryButton: some View {
        TimelineView(.periodic(from: .now, by: 1)) { timeline in
            let remaining = max(0, Int(ceil(cooldownUntil.timeIntervalSince(timeline.date))))
            Button {
                requestCode()
            } label: {
                if method == .code, remaining > 0 {
                    HStack(spacing: 8) {
                        Text(L10n.text("重新发送"))
                        Text(L10n.text("\(remaining) 秒")).monospacedDigit()
                    }
                } else {
                    Text(remaining > 0 ? L10n.text("\(remaining) 秒") : codeSent ? L10n.text("重新发送") : L10n.text("获取验证码"))
                }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(CoveyColor.accentText)
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityIdentifier(method == .code ? "resend-login-code" : "send-account-code")
            .disabled(!emailValid || remaining > 0 || busy || model.isSigningOut || (method == .signup && (!passwordValid || !usernameValid)))
        }
    }

    @ViewBuilder
    private var statusNotice: some View {
        if let notice {
            Text(notice)
                .font(.subheadline)
                .foregroundStyle(CoveyColor.faint)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func fieldCapsule<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .font(.system(size: 16))
            .padding(.horizontal, 13)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            .background(CoveyColor.paper, in: RoundedRectangle(cornerRadius: 16))
            .overlay {
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(CoveyColor.line, lineWidth: 1)
                    .allowsHitTesting(false)
            }
    }

    private func authorizeAfterTerms(includingQQ: Bool = false, _ action: @escaping () -> Void) {
        guard !busy, !appleAuthorization.working, !model.isSigningOut else { return }
        agreementIncludesQQ = includingQQ && !hasAgreedToQQPrivacy
        if hasAgreedToTerms && !agreementIncludesQQ {
            action()
        } else {
            focusedField = nil
            agreementAction = action
            if showsSignInFlow {
                turnPage(.forward) { showAgreement = true }
            } else {
                showAgreement = true
                openPages()
            }
        }
    }

    private func acceptAgreement() {
        guard let action = agreementAction else { return }
        hasAgreedToTerms = true
        if agreementIncludesQQ { hasAgreedToQQPrivacy = true }
        agreementAction = nil
        if stage == .entry {
            afterFlowDismissal = action
            closePages()
        } else {
            turnPage(.back) { showAgreement = false }
            action()
        }
    }

    private func declineAgreement() {
        agreementAction = nil
        agreementIncludesQQ = false
        if stage == .entry {
            closePages()
        } else {
            turnPage(.back) { showAgreement = false }
        }
    }

    private func continueWithAccount() {
        guard stage == .methods, !cleanAccount.isEmpty else { return }
        let submitted = cleanAccount
        let identity = model.identityGeneration
        authorizeAfterTerms {
            perform(requiresForm: false) {
                let service = try model.authenticationService()
                let exists = try await service.accountExists(submitted)
                try Task.checkCancellation()
                guard stage == .methods, submitted == cleanAccount, identity == model.identityGeneration else { throw CancellationError() }
                if !exists, !emailValid {
                    model.showError(L10n.text("请使用邮箱继续"), L10n.text("用户名只能登录已有账号。请检查用户名，或输入邮箱登录或注册。"))
                    return
                }
                clearFormCredentials()
                turnPage(.forward) {
                    if exists {
                        method = emailValid ? .code : .password
                    } else {
                        method = .signup
                    }
                    stage = .form
                }
                if method == .code, currentLoginCode == nil {
                    try await sendFormCode(using: service, context: formContext)
                }
            }
        }
    }

    private func useEmailCode() {
        guard method == .password, emailValid, !busy else { return }
        chooseMethod(.code)
        if currentLoginCode == nil { requestCode() }
    }

    private func beginFederatedSignup(_ proof: FederatedRegistration) {
        guard stage != .form, hasAgreedToTerms, !model.isSigningOut else { return }
        clearSensitiveFields()
        registration = PendingRegistration(proof: proof, identity: model.identityGeneration)
        turnPage(.forward) {
            method = .federatedSignup
            stage = .form
        }
        openPages()
    }

    private func signInWithGoogle(_ window: UIWindow) {
        guard stage != .form else { return }
        let identity = model.identityGeneration
        authorizeAfterTerms {
            perform(requiresForm: false) {
                let service = try model.authenticationService()
                let challenge = try await service.googleChallenge()
                try Task.checkCancellation()
                guard identity == model.identityGeneration else { throw CancellationError() }
                let token = try await GoogleAccountSignIn.identityToken(in: window, nonce: challenge.nonceHash)
                guard identity == model.identityGeneration else { throw CancellationError() }
                let result = try await service.googleSignIn(identityToken: token, challengeID: challenge.id)
                try await acceptProviderSignIn(result, service: service, identity: identity)
            }
        }
    }

    private func signInWithApple(_ window: UIWindow) {
        authorizeAfterTerms {
            appleAuthorization.start(model: model, linking: false, window: window,
                                     onRegistration: beginFederatedSignup)
        }
    }

    private func signInWithPasskey() {
        guard stage == .methods else { return }
        authorizeAfterTerms {
            acceptPasskey { try await $0.signIn() }
        }
    }

    private func acceptPasskey(_ signIn: @escaping @MainActor (PasskeyService) async throws -> AuthSession) {
        let identity = model.identityGeneration
        perform(requiresForm: false) {
            let service = try model.authenticationService()
            let session = try await signIn(service.passkeys)
            PasskeyUse.remember()
            try Task.checkCancellation()
            guard identity == model.identityGeneration else { throw CancellationError() }
            try await model.acceptSession(session, from: service.baseURL, rememberPasswordAccount: false)
            if model.account?.banned == true { returnToEntry() }
        }
    }

    /// The system takes one request at a time, so suggestions stop while any other way of signing in is running.
    private var suggestsPasskeys: Bool {
        PasskeyUse.isKnown && stage == .methods && !showAgreement && !showHelp && !busy && !appleAuthorization.working && !model.isSigningOut
    }

    /// Suggests a passkey above the keyboard. Problems stay silent: the passkey button reports its own.
    private func suggestPasskeys() async {
        guard suggestsPasskeys, let service = try? model.authenticationService(),
              let proof = try? await service.passkeys.autoFillSignIn(),
              !Task.isCancelled, stage == .methods else { return }
        authorizeAfterTerms {
            acceptPasskey { try await $0.finishSignIn(proof) }
        }
    }

    private func signInWithGitHub(_ window: UIWindow) {
        guard stage != .form else { return }
        let identity = model.identityGeneration
        authorizeAfterTerms {
            perform(requiresForm: false) {
                let service = try model.authenticationService()
                let flow = try await service.beginGitHubSignIn()
                try Task.checkCancellation()
                guard identity == model.identityGeneration else { throw CancellationError() }
                let callback = try await gitHubAuthorization.authorize(flow.authorization_url, in: window)
                try Task.checkCancellation()
                guard identity == model.identityGeneration else { throw CancellationError() }
                let result = try await service.completeGitHubSignIn(flow, callback: callback)
                try await acceptProviderSignIn(result, service: service, identity: identity)
            }
        }
    }

    private func signInWithQQ() {
        guard stage == .methods else { return }
        let identity = model.identityGeneration
        authorizeAfterTerms(includingQQ: true) {
            perform(requiresForm: false) {
                let service = try model.authenticationService()
                let token = try await QQAccountSignIn.shared.accessToken()
                try Task.checkCancellation()
                guard identity == model.identityGeneration else { throw CancellationError() }
                let result = try await service.qqSignIn(accessToken: token)
                try await acceptProviderSignIn(result, service: service, identity: identity)
            }
        }
    }

    private func acceptProviderSignIn(_ result: FederatedAuthResult, service: AuthService, identity: Int) async throws {
        if let proof = try await model.acceptFederatedAuthorization(result, from: service.baseURL, expectedIdentity: identity) {
            beginFederatedSignup(proof)
        }
    }

    private func chooseMethod(_ selected: Method) {
        guard selected != method else { return }
        if formHistory.last == selected {
            formHistory.removeLast()
            switchMethod(selected, .back)
        } else {
            formHistory.append(method)
            switchMethod(selected, .forward)
        }
    }

    private func switchMethod(_ selected: Method, _ way: SignInDirection) {
        clearFormCredentials()
        turnPage(way) {
            method = selected
        }
    }

    private func returnToEntry() {
        cancel()
        appleAuthorization.cancel()
        focusedField = nil
        afterFlowDismissal = nil
        agreementAction = nil
        if showsSignInFlow { closePages() }
        else { finishFlowDismissal() }
    }

    private func finishFlowDismissal() {
        let action = afterFlowDismissal
        afterFlowDismissal = nil
        agreementAction = nil
        showAgreement = false
        agreementIncludesQQ = false
        showHelp = false
        stage = .entry
        covering = false
        closing = false
        markAway = false
        entryShown = !leaving
        clearSensitiveFields()
        action?()
    }

    private func back() {
        guard stage == .form, quickAccount == nil else { returnToEntry(); return }
        cancel()
        if let previous = formHistory.popLast() {
            switchMethod(previous, .back)
            return
        }
        clearFormCredentials()
        turnPage(.back) { stage = .methods }
    }

    private func closeAuthentication() {
        guard canCloseAuthentication else { return }
        returnToEntry()
        model.sheet = nil
    }

    private func clearSensitiveFields() {
        account = ""
        formHistory.removeAll()
        clearFormCredentials()
    }

    private func clearFormCredentials() {
        focusedField = nil
        quickAccount = nil
        username = ""
        signupAvatar = nil
        avatarItem = nil
        password = ""
        code = ""
        formCodeSent = false
        passwordVisible = false
        registration = nil
        notice = nil
    }

    private func checkContext(_ context: FormContext) throws {
        try Task.checkCancellation()
        guard stage == .form, hasAgreedToTerms, context == formContext else { throw CancellationError() }
    }

    private func submit() {
        guard stage == .form, canSubmit else { return }
        authorizeAfterTerms { submitApproved() }
    }

    private func submitApproved() {
        let context = formContext
        let submittedUsername = AuthInputPolicy.username(username)
        let submittedAvatar = signupAvatar
        let submittedPassword = password
        let submittedCode = code
        perform {
            try checkContext(context)
            let service = try model.authenticationService()
            let session: AuthSession
            switch context.method {
            case .password:
                session = try await service.signIn(account: context.account, password: submittedPassword)
            case .code:
                session = try await service.emailLogin(email: context.account, code: submittedCode)
            case .signup:
                guard let submittedUsername, let submittedAvatar else { throw CancellationError() }
                session = try await service.signUp(email: context.account, username: submittedUsername, avatar: submittedAvatar,
                                                   code: submittedCode, password: submittedPassword)
            case .federatedSignup:
                guard let submittedUsername, let submittedAvatar, let registration, registration.identity == model.identityGeneration else {
                    throw CancellationError()
                }
                session = try await service.completeRegistration(registration.proof, username: submittedUsername, avatar: submittedAvatar,
                                                                  email: context.account, code: submittedCode)
            case .reset:
                try await service.resetPassword(email: context.account, code: submittedCode, password: submittedPassword)
                try checkContext(context)
                chooseMethod(.password)
                notice = L10n.text("密码已重置，请使用新密码登录。")
                UIAccessibility.post(notification: .announcement, argument: notice)
                return
            }
            try checkContext(context)
            try await model.acceptSession(session, from: service.baseURL,
                                          rememberPasswordAccount: context.method == .password || context.method == .signup)
            try Task.checkCancellation()
            if model.account?.banned == true {
                returnToEntry()
            }
        }
    }

    private func requestCode() {
        guard stage == .form, needsCode, !busy, !model.isSigningOut, emailValid,
              method != .signup || (passwordValid && usernameValid), cooldownUntil <= Date() else { return }
        authorizeAfterTerms { requestApprovedCode() }
    }

    private func requestApprovedCode() {
        focusedField = nil
        let context = formContext
        perform {
            let service = try model.authenticationService()
            try await sendFormCode(using: service, context: context)
        }
    }

    private func sendFormCode(using service: AuthService, context: FormContext) async throws {
        try checkContext(context)
        if context.method == .federatedSignup {
            guard let registration, registration.identity == model.identityGeneration else { throw CancellationError() }
            try await service.sendQQRegistrationCode(registration.proof, email: context.account)
        } else {
            do {
                // The server takes a code only for the purpose it was sent for.
                let purpose: EmailPurpose = switch context.method {
                case .signup: .signup
                case .reset: .reset
                case .password, .code, .federatedSignup: .login
                }
                try await service.sendCode(email: context.account, purpose: purpose)
            } catch ChatError.http(429, "email_cooldown", _) where context.method == .code {
                try checkContext(context)
                loginCodeDelivery = LoginCodeDelivery(context: context, sentAt: currentLoginCode?.sentAt,
                                                      resendAt: Date().addingTimeInterval(60))
                return
            }
        }
        try checkContext(context)
        didSendCode()
    }

    private func didSendCode() {
        let sentAt = Date()
        if method == .code {
            loginCodeDelivery = LoginCodeDelivery(context: formContext, sentAt: sentAt, resendAt: sentAt.addingTimeInterval(60))
        } else {
            formCodeCooldown = sentAt.addingTimeInterval(60)
            formCodeSent = true
        }
        code = ""
        UIAccessibility.post(notification: .announcement, argument: L10n.text("验证码请求已提交，请查看邮箱及垃圾邮件文件夹。"))
    }

    private func perform(requiresForm: Bool = true, _ action: @escaping @MainActor () async throws -> Void) {
        guard !busy, !appleAuthorization.working, !model.isSigningOut else { return }
        if requiresForm {
            guard stage == .form, hasAgreedToTerms else { return }
        }
        let id = UUID()
        operationID = id
        busy = true
        focusedField = nil
        notice = nil
        operation = Task { @MainActor in
            defer {
                if operationID == id {
                    busy = false
                    operation = nil
                    operationID = nil
                }
            }
            do {
                try Task.checkCancellation()
                try await action()
                try Task.checkCancellation()
            } catch {
                guard operationID == id, !Task.isCancelled, !(error is CancellationError),
                      (error as? URLError)?.code != .cancelled else { return }
                if method == .federatedSignup, case ChatError.http(_, let code, _) = error,
                   code == "registration_expired" || code == "identity_registered" {
                    model.show(error, context: .signIn)
                    back()
                    return
                }
                let switched = await model.recoverChinaLoginRoute(after: error)
                guard operationID == id, !Task.isCancelled else { return }
                if switched { model.showSentences(L10n.text("已切换到备用登录线路，请重新提交。")) }
                else { model.show(error, context: .signIn) }
            }
        }
    }

    private func cancel() {
        operation?.cancel()
        operation = nil
        operationID = nil
        busy = false
    }
}

private struct LoginPillStyle: ButtonStyle {
    @ScaledMetric(relativeTo: .body) private var titleSize = LoginProviderButton.titlePointSize

    let outlined: Bool
    let height: CGFloat

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: titleSize, weight: .medium))
            .foregroundStyle(outlined ? Color.primary : Color(uiColor: .systemBackground))
            .frame(maxWidth: .infinity, minHeight: height)
            .background(outlined ? Color(uiColor: .systemBackground) : Color.primary, in: Capsule())
            .overlay {
                if outlined { Capsule().strokeBorder(CoveyColor.line, lineWidth: 1).allowsHitTesting(false) }
            }
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

private struct AuthenticationTextButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
            .opacity(!isEnabled ? 0.45 : configuration.isPressed ? 0.7 : 1)
    }
}

/// The line under the sign-in buttons. The agreement it names leaves mainland China out, where Covey is not offered.
private struct LegalNotice: View {
    /// The website has no page for this agreement, so its link opens the text inside the app.
    private static let globalTransfer = URL(string: "covey-agreement://global-transfer")!
    @State private var showsGlobalTransfer = false

    private var copy: AttributedString {
        let terms = L10n.text("条款")
        let privacy = L10n.text("隐私政策")
        let global = L10n.text("全球用户跨境传输协议")
        // Marked, because in some languages a title is also an ordinary word earlier in the sentence.
        let mark = "\u{E001}"
        var copy = AttributedString(L10n.text("Covey 是AI。使用 Covey 即表示你同意我们的\(mark + terms + mark)、\(mark + privacy + mark)、\(mark + global + mark)，并同意在特殊情况下允许我们使用 Cloudflare 中转您的数据。"))
        for (title, url) in [(terms, SettingsLinks.terms), (privacy, SettingsLinks.privacy), (global, Self.globalTransfer)] {
            if let range = copy.range(of: mark + title + mark) {
                var link = AttributedString(title)
                link.link = url
                link.underlineStyle = Text.LineStyle(pattern: .dot)
                copy.replaceSubrange(range, with: link)
            }
        }
        return copy
    }

    var body: some View {
        Text(copy)
            .environment(\.openURL, OpenURLAction { url in
                guard url == Self.globalTransfer else { return .systemAction }
                showsGlobalTransfer = true
                return .handled
            })
            .sheet(isPresented: $showsGlobalTransfer) { GlobalTransferAgreementView() }
            .accessibilityIdentifier("sign-in-legal-notice")
    }
}

private struct GlobalTransferAgreementRow: View {
    @State private var showsAgreement = false

    var body: some View {
        Button { showsAgreement = true } label: {
            SettingsRow(icon: "globe", title: L10n.text("全球用户跨境传输协议"))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("agreement-global-transfer")
        .sheet(isPresented: $showsAgreement) { GlobalTransferAgreementView() }
    }
}

private struct GlobalTransferAgreementView: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(L10n.text("Covey 全球用户数据跨境传输协议"))
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(CoveyColor.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(L10n.text("我们检测到您位于新加坡以外的地区进行访问 Covey，为了用户的数据安全，我们特此通知您，您的数据将会被 Cognitic 保存在位于新加坡的 Cognitic 服务器上，您需要同意才可以继续使用 Covey，否则您需要退出软件。"))
                        .font(.body)
                        .foregroundStyle(CoveyColor.stone)
                    Text(L10n.text("本协议不适用于中国大陆，Covey 暂不在中国大陆提供服务。"))
                        .font(.body)
                        .foregroundStyle(CoveyColor.stone)
                }
                // The sign-in page that opens this centres its text.
                .multilineTextAlignment(.leading)
                .padding(24)
                .frame(maxWidth: 540, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .background(CoveyColor.paper.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.text("关闭"), systemImage: "xmark") { dismiss() }
                        .labelStyle(.iconOnly)
                        .keyboardShortcut(.cancelAction)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("global-transfer-agreement")
    }
}
