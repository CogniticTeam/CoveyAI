import SwiftUI
import UIKit
import AVFoundation
import GameController

struct ChatView: View {
    var onToggleHistory: (() -> Void)? = nil
    /// Set while the chat was opened from another page; a back button then stands where the menu button is.
    var onBack: (() -> Void)? = nil
    var usesOverlayHistory = true
    var showsHistoryToggle = true
    var historyToggleLabel = L10n.text("聊天历史")
    var sidebarInteractionActive = false
    var interactionAllowed = true
    var headerClearance: AppHeaderClearance? = nil
    var contentClearance = AppHeaderClearance()
    var topSystemInset: CGFloat = 0
    var messageLayoutWidth: CGFloat? = nil
    var layoutTransitionActive = false
    /// Where the composer rests above the tab bar, measured from the bottom of this view.
    var restingBottomInset: CGFloat? = nil
    var onComposerBottomInsetChange: (CGFloat) -> Void = { _ in }
    /// What the closures above were made for; they are kept as long as nothing below or above changes.
    var layout: AppWindowLayout? = nil
    private let isAssisted = UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning
    @ObservedObject var scrollController = ChatScrollController()

    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.appWindowLayout) private var windowLayout
    @Environment(\.sideRail) private var rail
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.mobileRecorderFactory) private var recorderFactory
    @StateObject private var voice = MobileVoiceController()
    @StateObject private var readout = ChatReadoutController()
    /// Records voice messages. `voice` stays with dictation, which may listen with another recorder.
    @StateObject private var talk = MobileVoiceController()
    /// The person switched to the keyboard in a chat held by voice.
    @State private var typesInVoiceChat = false
    /// The reply that was asked for on this page and has been waited for since: only this one plays by itself.
    @State private var awaitedVoice: UUID?
    @State private var composerFocus = ChatTextFocus(focused: false)
    /// The thinking opened by hand. Unlike on Desktop it never opens by itself, not even while it runs.
    @State private var expandedReasoning: Set<UUID> = []
    @State private var followsBottom = true
    @State private var animateNextMessagePosition = false
    @State private var positionedConversation: UUID?
    @State private var geometryNearBottom = true
    @State private var bottomMarkerVisible = false
    @State private var isUserScrolling = false
    @State private var isJumpingToBottom = false
    @State private var scrollRequest = 0
    @State private var headerHeight: CGFloat = 64
    @State private var composerHeight: CGFloat = 130
    /// The room the composer stands in, whatever its own width is at the moment.
    @State private var composerSpan: CGFloat = 0
    @State private var keyboardWindowFrame: CGRect?
    @State private var editorFocused = false
    @State private var showsThinking = false
    @State private var pendingAction: ConversationAction?
    /// The editor took focus and no keyboard came up, as with some external keyboards.
    @State private var typesWithoutKeyboard = false
    @State private var showsModels = false
    @State private var plansAfterModels = false
    @State private var editingBeforeModels = false
    @State private var isStartingConversation = false
    @State private var cameraRequest: UUID?
    @State private var editingMessage: ChatMessage?
    @State private var editedText = ""
    @State private var submittingEdit = false
    @State private var editTask: Task<Void, Never>?
    @State private var enteringMessage: UUID?
    @State private var conversationVisible = true
    @State private var selectingMessageID: UUID?
    @State private var historyTransition = UUID()
    @State private var stoppingImage: ImageTask?
    @Namespace private var imageZoom
    @State private var composerOnFold = false
    @State private var composerRestingInset = CoveyLayout.composerBottomInset
    @StateObject private var flight = SendFlightController()
    /// The question sent last in this visit; the conversation keeps room for it to stand at the top with its answer below.
    @State private var newestTurn: UUID?
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.legibilityWeight) private var legibilityWeight

    /// Nothing typed yet: the hint sits in the middle of the resting composer and slides to the edge on focus.
    private var hintWidth: CGFloat? {
        guard composerText.wrappedValue.isEmpty else { return nil }
        let font = UIFont.preferredFont(forTextStyle: .body)
        return ceil((composerHint as NSString).size(withAttributes: [.font: font]).width) + 2
    }
    private var composerHint: String { L10n.text("有问题，就问我") }

    private var composerText: Binding<String> {
        editingMessage == nil ? $model.draft : $editedText
    }
    private var composerAttachments: [ChatAttachment] {
        if let editingMessage { return editingMessage.attachments ?? [] }
        return model.draftAttachments
    }

    private let bottomID = "chat-bottom"
    /// Free space above the composer, part of its height.
    private static let composerMargin: CGFloat = 8
    /// Until the person moves the page it goes to its end by itself, after an answer as well as after the keyboard;
    /// with VoiceOver it does not.
    private var offersJumpToLatest: Bool {
        !geometryNearBottom && !messages.isEmpty && !messageIsArriving && (!followsBottom || voiceOverEnabled)
    }
    private var defersOffscreenParagraphs: Bool {
        layoutTransitionActive && !voiceOverEnabled && !reduceMotion && scrollController.reflowLayout?.hasDeferredParagraphs == true
    }
    private var visibleSearchDestination: SidebarMessageDestination? {
        guard interactionAllowed, !layoutTransitionActive, let target = model.sidebarDestination,
              target.conversation == model.conversation?.id else { return nil }
        return target
    }

    private var canFollowBottom: Bool {
        followsBottom && !scrollController.isAnimatingMessageJump && !layoutTransitionActive && !voiceOverEnabled && !isUserScrolling && !scrollController.isUserInteracting && !messages.isEmpty
    }

    var body: some View {
        chatLifecycle
            .environment(\.imageZoom, imageZoom)
            .modifier(ChatAttachmentDrop(isEnabled: interactionAllowed && editingMessage == nil && !submittingEdit))
            .onChange(of: model.canUseAccount) { _, allowed in
                if !allowed {
                    cancelEditing()
                    readout.invalidate()
                    MarkdownRenderCache.clear()
                }
            }
    }

    private var chatCanvas: some View {
        GeometryReader { container in
            // A laptop-shaped fold keeps messages on the upper half and the composer on the lower one.
            let foldPlacement = ChatFoldPlacement.resolve(
                fold: DisplayFold.classify(DisplayFoldReader.activeDivisions(in: container), in: container.size),
                canvasHeight: Double(container.size.height), composerHeight: Double(composerHeight),
                footerHeight: 0)
            let transcriptBottom = foldPlacement.map { CGFloat($0.transcriptBottomInset) } ?? composerHeight
            let readingHeight = max(0, container.size.height - headerHeight - transcriptBottom)
            ScrollViewReader { proxy in
                ZStack(alignment: .top) {
                    ScrollView {
                        Group {
                            if (messages.isEmpty && model.pendingVoiceMessage == nil) || !model.canUseAccount {
                                NowView().frame(minHeight: readingHeight)
                                    .opacity(composerExpanded ? 0 : 1)
                                    .accessibilityHidden(composerExpanded)
                            } else {
                                TranscriptStack(spacing: CoveyLayout.messageSpacing, turnHeight: newestTurn == nil ? nil : max(0, readingHeight - 20)) {
                                    // Measure long Markdown rows directly; lazy estimates can recycle visible text mid-stream.
                                    let access = model.messageAccess
                                    // An answer without a question before it cannot be asked for again.
                                    let unasked = Set(messages.prefix { $0.role != .user }.map(\.id))
                                    ForEach(messages) { message in messageRow(message, access: access, unasked: unasked.contains(message.id)) }
                                    if let pending = model.pendingVoiceMessage {
                                        PendingVoiceRow(pending: pending, readout: readout)
                                    }
                                    Color.clear
                                        .frame(height: 1)
                                        .onScrollVisibilityChange(threshold: 0.01) { visible in
                                            bottomMarkerVisible = visible
                                            if visible && isJumpingToBottom { isJumpingToBottom = false }
                                        }
                                        // Keep the bottom target identity outside its visibility observer.
                                        // The room below the last line is part of the end, or scrolling here would stop short of it.
                                        .padding(.bottom, 24)
                                        .id(bottomID)
                                        .accessibilityHidden(true)
                                        .layoutValue(key: TranscriptEnd.self, value: true)
                                }
                                .frame(maxWidth: CoveyLayout.contentWidth)
                                .frame(maxWidth: .infinity)
                                .padding(.horizontal, CoveyLayout.pageInset)
                                .padding(.top, 20)
                            }
                        }
                        .padding(.leading, CGFloat(contentClearance.leading))
                        .padding(.trailing, CGFloat(contentClearance.trailing))
                        .frame(width: messageLayoutWidth ?? container.size.width, alignment: .topLeading)
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { scrollController.contentDidMeasureWidth($0) }
                        .frame(minWidth: 0, maxWidth: .infinity, minHeight: readingHeight, alignment: .topLeading)
                        .background(ChatScrollProbe(controller: scrollController).frame(width: 0, height: 0))
                        .overlayPreferenceValue(ChatParagraphAnchors.self) { anchors in
                            GeometryReader { geometry in
                                ChatParagraphGeometryProbe(controller: scrollController,
                                    rectangles: anchors.mapValues { geometry[$0] },
                                    contentHeight: geometry.size.height, fullLayout: !defersOffscreenParagraphs)
                                    .allowsHitTesting(false).accessibilityHidden(true)
                            }
                        }
                        .overlayPreferenceValue(SentBubbleAnchor.self) { sent in
                            if let sent {
                                GeometryReader { geometry in
                                    SendFlightProbe(controller: flight, message: sent.id, bubble: geometry[sent.bounds])
                                        .allowsHitTesting(false).accessibilityHidden(true)
                                }
                            }
                        }
                    }
                    .accessibilityIdentifier("chat-message-scroll")
                    // Insets reserve readable space, while messages still pass behind both glass surfaces.
                    .contentMargins(.bottom, transcriptBottom, for: .scrollContent)
                    .contentMargins(.bottom, transcriptBottom, for: .scrollIndicators)
                    .overlay(alignment: .top) {
                        // Keeps the title readable over text scrolling behind it.
                        if !messages.isEmpty {
                            LinearGradient(stops: [.init(color: CoveyColor.chatCanvas.opacity(0.92), location: 0), .init(color: CoveyColor.chatCanvas.opacity(0.8), location: 0.72),
                                                   .init(color: CoveyColor.chatCanvas.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                                .frame(height: headerHeight)
                                .frame(maxHeight: .infinity, alignment: .top)
                                .ignoresSafeArea(edges: .top)
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                    .coveySafeAreaBar(edge: .top, fade: CoveyColor.chatCanvas) {
                        header
                            .padding(.top, topSystemInset)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
                    }
                    .coveySoftTopEdge()
                    .scrollDismissesKeyboard(.interactively)
                    .defaultScrollAnchor(messages.isEmpty ? .top : .bottom, for: .initialOffset)
                    .defaultScrollAnchor(.top, for: .alignment)
                    .defaultScrollAnchor(.top, for: .sizeChanges)
                    .onScrollGeometryChange(for: Bool.self) { geometry in
                        // The container is what the insets leave free. The room kept below a new question is part of the content.
                        geometry.contentSize.height - geometry.contentOffset.y - geometry.contentInsets.top - geometry.containerSize.height < JumpToLatest.threshold
                    } action: { _, nearBottom in
                        geometryNearBottom = nearBottom
                    }
                    // A reply is let out a little after it arrives, so its last lines grow after the last change of the message.
                    // The scroll view is moved directly: nothing of this page has to be worked out again for a new line.
                    .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height + $0.contentInsets.bottom } action: { before, after in
                        // A sent message moves the page itself, on its own curve.
                        if after != before, canFollowBottom, !animateNextMessagePosition, model.isGenerating || scrollController.followsWriting || model.pendingVoiceMessage != nil { scrollController.followLatest(end: after) }
                    }
                    .onScrollPhaseChange { _, phase in
                        isUserScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                        if phase == .tracking || phase == .interacting { pauseFollowing() }
                    }
                    .onChange(of: scrollController.interactionGeneration) { _, _ in pauseFollowing() }
                    .task(id: model.conversation?.id) {
                        guard positionedConversation != model.conversation?.id else { return }
                        positionedConversation = model.conversation?.id
                        scrollController.cancelMessageJump()
                        animateNextMessagePosition = false
                        expandedReasoning.removeAll()
                        isJumpingToBottom = false
                        followsBottom = true
                        isUserScrolling = false
                        let interaction = scrollController.interactionGeneration
                        await Task.yield()
                        guard !Task.isCancelled, followsBottom, !messages.isEmpty,
                              model.sidebarDestination?.conversation != model.conversation?.id,
                              !isUserScrolling, !scrollController.isUserInteracting,
                              interaction == scrollController.interactionGeneration else { return }
                        proxy.scrollTo(bottomID, anchor: .bottom)
                    }
                    .task(id: visibleSearchDestination?.id) {
                        guard let target = visibleSearchDestination else { return }
                        // Closing the phone drawer changes the scroll view's viewport.
                        // Apply this jump after its final layout rather than during the slide.
                        await Task.yield()
                        guard !Task.isCancelled, target == visibleSearchDestination else { return }
                        scrollController.stopMomentum()
                        pauseFollowing()
                        proxy.scrollTo(target.message, anchor: .center)
                        model.consumedSidebarDestination(target.id)
                    }
                    .task(id: scrollRequest) {
                        guard canFollowBottom else { return }
                        let interaction = scrollController.interactionGeneration
                        // Coalesce streaming updates and let the new text lay out before following once.
                        do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
                        guard !Task.isCancelled, canFollowBottom,
                              interaction == scrollController.interactionGeneration else { return }
                        if animateNextMessagePosition {
                            animateNextMessagePosition = false
                            if !scrollController.moveToLatestMessage(animated: !reduceMotion, sentAt: { flight.motionStart }) {
                                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.4)) { proxy.scrollTo(bottomID, anchor: .bottom) }
                            }
                        } else if !scrollController.isRidingKeyboard { proxy.scrollTo(bottomID, anchor: .bottom) }
                    }
                    .erasedChatView()
                    .onChange(of: model.pendingVoiceMessage?.id) { _, id in
                        // The page follows as soon as the bubble has made it longer, see the scroll geometry above.
                        guard id != nil else { return }
                        scrollController.stopMomentum()
                        isUserScrolling = false; followsBottom = true; scrollRequest += 1
                    }
                    .onChange(of: scrollController.isAnimatingMessageJump) { _, active in
                        if !active && canFollowBottom { scrollRequest += 1 }
                    }
                    .onChange(of: messages.last) { before, after in
                        // While a reply is written, its growing height is followed directly (above); a new piece of text needs nothing here.
                        if let before, let after, before.id == after.id, before.status == .streaming, after.status == .streaming { return }
                        if canFollowBottom { scrollRequest += 1 }
                    }
                    .onChange(of: layoutTransitionActive) { _, active in
                        if active { scrollRequest += 1; scrollController.stopMomentum() }
                    }
                    .onChange(of: container.size) { _, _ in
                        if canFollowBottom { scrollRequest += 1 }
                    }
                    .onChange(of: composerHeight) { _, _ in
                        if canFollowBottom { scrollRequest += 1 }
                    }
                    .onChange(of: foldPlacement != nil, initial: true) { _, onFold in
                        composerOnFold = onFold
                        onComposerBottomInsetChange(composerRestingInset)
                    }
                    .onChange(of: transcriptBottom) { _, _ in
                        // Folding into or out of a laptop posture moves the bottom of the transcript.
                        if canFollowBottom { scrollRequest += 1 }
                    }
                    .onChange(of: messages.last?.activityTrace?.items.count) { _, _ in
                        if canFollowBottom { scrollRequest += 1 }
                    }
                    .onChange(of: messages.last(where: { $0.role == .user })?.id) { previous, current in
                        // Voice release also sends a message, without going through the editor's send action.
                        if previous != current, current != nil, !scrollController.isUserInteracting {
                            followsBottom = true
                            if let last = messages.last(where: { $0.role == .user }), Date().timeIntervalSince(last.createdAt) < 2 {
                                // The way to a typed message has begun with the tap, from where the page stood then.
                                if !scrollController.isAnimatingSentMessage { scrollController.stopMomentum() }
                                isUserScrolling = false
                                animateNextMessagePosition = true
                                newestTurn = last.id
                                // A typed message flies in from the composer; one sent any other way fades in where it stands.
                                flight.markSent()
                                // `send` lets go of the keyboard for a typed one.
                                // A voice message already stands there, where it was recognized.
                                if flight.message != last.id { if last.voice == nil { enteringMessage = last.id }; setComposerFocus(false) }
                            }
                            scrollRequest += 1
                        }
                    }
                    .overlay(alignment: .bottom) {
                        ZStack(alignment: .top) {
                            let covered = restingBottomInset != nil && !keyboardVisible && !messages.isEmpty
                            // Text behind the tab bar would run into its icons.
                            LinearGradient(stops: [.init(color: CoveyColor.paper.opacity(0), location: 0),
                                                   .init(color: (covered ? CoveyColor.chatCanvas : CoveyColor.paper).opacity(covered ? 0.96 : 0.32), location: 0.5),
                                                   .init(color: (covered ? CoveyColor.chatCanvas : CoveyColor.paper).opacity(covered ? 1 : 0.64), location: 1)], startPoint: .top, endPoint: .bottom)
                                .opacity(foldPlacement == nil ? 1 : 0)
                            // The lower half is the composer's page: scrolled text ends at the fold.
                            CoveyColor.chatCanvas.opacity(foldPlacement == nil ? 0 : 1)
                        }
                        .frame(height: transcriptBottom)
                        .background(alignment: .bottom) {
                            // Down to the edge of the screen, below the tab bar as well.
                            if restingBottomInset != nil && !keyboardVisible && !messages.isEmpty {
                                CoveyColor.chatCanvas.frame(height: 80).offset(y: 80)
                            }
                        }
                        .allowsHitTesting(false).accessibilityHidden(true)
                    }

                }
                .overlay {
                    // Below the composer: the text comes up from behind its edge.
                    SendFlightStage(controller: flight).allowsHitTesting(false).accessibilityHidden(true)
                }
                .overlay(alignment: .bottom) {
                    Group {
                        if conversationClosed { closedComposer(canvasHeight: container.size.height) } else { composer(canvasHeight: container.size.height) }
                    }
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
                        .padding(.bottom, foldPlacement.map {
                            max(0, container.size.height - CGFloat($0.composerTop) - composerHeight)
                        } ?? 0)
                }
                .overlay(alignment: .bottom) {
                    // A sibling of the scroll view stays tappable while its pan is decelerating.
                    JumpToLatestButton(shown: offersJumpToLatest, value: isUserScrolling ? L10n.text("滚动中") : L10n.text("已暂停")) {
                        scrollController.stopMomentum()
                        isUserScrolling = false
                        isJumpingToBottom = true
                        followsBottom = true
                        if !scrollController.moveToLatestMessage(animated: !reduceMotion) {
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.4)) { proxy.scrollTo(bottomID, anchor: .bottom) }
                        }
                    }
                    .padding(.leading, CGFloat(contentClearance.leading))
                    .padding(.trailing, CGFloat(contentClearance.trailing))
                    .padding(.bottom, transcriptBottom - Self.composerMargin + JumpToLatest.gap - (JumpToLatest.hitArea - JumpToLatest.size) / 2)
                }
            }
        }
        .overlay {
            // Animated on its own: around the page, the animation held back the new height of the conversation.
            ZStack { if talk.isCapturing { VoiceRecordingOverlay(controller: talk).transition(.opacity) } }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: talk.isCapturing)
        }
        .preference(key: VoiceRecordingKey.self, value: talk.isCapturing)
        .coordinateSpace(name: "chat-composer-canvas")
        .background(CoveyColor.chatCanvas)
        .sideRailControls(rail) { headerActions }
        .conversationActions($pendingAction)
        .task(id: editorFocused && !keyboardVisible) {
            guard editorFocused, !keyboardVisible else { return typesWithoutKeyboard = false }
            // Longer than a keyboard takes to announce itself.
            do { try await Task.sleep(for: .seconds(0.8)) } catch { return }
            withAnimation(composerMotion) { typesWithoutKeyboard = true }
        }
    }

    private var keyboardAwareChat: some View {
        chatCanvas
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification), perform: updateKeyboard)
        .onReceive(NotificationCenter.default.publisher(for: .coveyDismissInlineSelection)) { notification in
            guard let window = notification.object as? UIWindow, window === scrollController.scrollView?.window else { return }
            selectingMessageID = nil
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification), perform: updateKeyboard)
        .onChange(of: [composerExpanded, keyboardVisible]) { before, now in
            // The keyboard takes the page along itself, and so does a sent message.
            guard before[0] != now[0], before[1] == now[1] else { return }
            guard !reduceMotion, canFollowBottom, !keyboardVisible, !messageIsArriving else { return }
            scrollController.rideKeyboard(duration: 0.3, curve: UIView.AnimationCurve.easeOut.rawValue)
        }
        .onChange(of: composerExpanded) { _, expanded in
            if !expanded { showsThinking = false }
        }
        .onChange(of: model.isSpecialEdition) { _, _ in showsThinking = false }
    }

    private func updateKeyboard(_ notification: Notification) {
        guard notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false,
              let window = scrollController.scrollView?.window,
              let screen = window.windowScene?.screen else { return }
        if let eventScreen = notification.object as? UIScreen, eventScreen !== screen { return }

        let hiding = notification.name == UIResponder.keyboardWillHideNotification
        let coverage: CGRect?
        if hiding {
            coverage = nil
        } else {
            guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            let covered = window.bounds.intersection(window.convert(frame, from: screen.coordinateSpace))
            coverage = covered.isEmpty ? nil : covered
        }

        let closesThinking = coverage == nil && showsThinking && (keyboardVisible || hiding)
        guard coverage != keyboardWindowFrame || closesThinking else { return }
        // The tap that closes the keyboard still touches the page. A sent message takes the page along itself.
        if !reduceMotion, followsBottom, !messageIsArriving, !layoutTransitionActive, !voiceOverEnabled, !messages.isEmpty {
            let info = notification.userInfo
            scrollController.rideKeyboard(duration: (info?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0,
                                          curve: (info?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.intValue ?? UIView.AnimationCurve.easeInOut.rawValue)
        }
        guard (coverage != nil) != keyboardVisible || closesThinking else {
            keyboardWindowFrame = coverage
            return
        }

        var transaction = Transaction(animation: keyboardAnimation(from: notification))
        // Keep the composer and its bottom spacing on the keyboard timing,
        // even when the thinking picker or dictation changes in the same update.
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            keyboardWindowFrame = coverage
            if closesThinking { showsThinking = false }
        }
    }

    private func keyboardAnimation(from notification: Notification) -> Animation? {
        guard !reduceMotion,
              let duration = (notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue,
              duration.isFinite, duration > 0 else { return nil }
        let curve = (notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.intValue
        return KeyboardMotion.animation(duration: duration, curve: curve ?? UIView.AnimationCurve.easeInOut.rawValue, in: scrollController.scrollView?.window)
    }

    private var chatLifecycle: some View {
        keyboardAwareChat
        .onAppear { configureVoiceRecorder() }
        .onChange(of: model.speechInputProvider) { _, _ in voice.cancel(model: model, leaveMode: true); configureVoiceRecorder(replace: true) }
        .onChange(of: model.speechLocale) { _, _ in voice.cancel(model: model, leaveMode: true); configureVoiceRecorder(replace: true) }
        .onDisappear { flight.finish(); scrollController.cancelMessageJump(); cancelEditing(); voice.cancel(model: model, leaveMode: true); stopTalking(); awaitedVoice = nil; readout.invalidate(); MarkdownRenderCache.clear(); CoveyHaptics.suspendVoice() }
        .onChange(of: model.voiceRequestID) { _, id in voice.synchronize(requestID: id); talk.synchronize(requestID: id); if id != nil { readout.stop() } }
        .onChange(of: model.composerFocusRequest) { _, _ in typesInVoiceChat = true; setComposerFocus(true) }
        .onChange(of: model.voiceChatEnabled) { _, _ in stopTalking(); typesInVoiceChat = false }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification).receive(on: RunLoop.main)) { change in
            if change.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { readout.stopNote() }
        }
        .onReceive(QuickEntryRouter.shared.deliveries) { entry in Task { await begin(entry) } }
        .onChange(of: model.conversation?.id) { _, _ in
            cancelEditing(); readout.stop()
            selectingMessageID = nil
            if !messages.contains(where: { $0.id == awaitedVoice }) { awaitedVoice = nil; awaitRunningReply() }
            // The first message of a new conversation creates it: that is the same page, and its message is in the air.
            if let flying = flight.message, messages.contains(where: { $0.id == flying }) { return }
            flight.finish(); newestTurn = nil
            conversationVisible = reduceMotion
            historyTransition = UUID()
        }
        .task(id: historyTransition) {
            guard !conversationVisible else { return }
            // Present the new cached conversation immediately, then fade it in on
            // the following display frame, rather than coalescing both states.
            do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
            withAnimation(.easeOut(duration: 0.16)) { conversationVisible = true }
        }
        .task(id: enteringMessage) {
            guard enteringMessage != nil else { return }
            await Task.yield()
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { enteringMessage = nil }
        }
        .onChange(of: model.identityGeneration) { _, _ in
            readout.invalidate()
            MarkdownRenderCache.clear()
        }
        .onChange(of: model.aiDataAuthorizationRevision) { _, _ in
            readout.invalidate()
        }
        .onChange(of: model.generationID) { _, id in if id != nil { readout.stop(); awaitedVoice = scenePhase == .background ? nil : model.generatingMessageID } }
        .onReceive(model.voiceNotes.spoken) { playNewReply($0.message, asked: $0.asked) }
        .onChange(of: model.readoutVoice) { _, _ in readout.invalidate() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            readout.stop(); awaitedVoice = nil
            flight.finish()
            showsThinking = false
            voice.cancel(model: model); stopTalking()
            CoveyHaptics.suspendVoice()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in CoveyHaptics.prepareVoice(); awaitRunningReply() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: RunLoop.main)) { _ in
            readout.stop()
            if voice.isCapturing || talk.isCapturing { voice.cancel(model: model); stopTalking(); model.showError(L10n.text("录音被中断"), L10n.text("其他 App 正在使用音频，请重新录制。")) }
        }
        .onChange(of: model.sheet) { _, destination in
            if destination != nil { setComposerFocus(false); voice.cancel(model: model); stopTalking() }
        }
        .onChange(of: sidebarInteractionActive) { _, active in
            if active { setComposerFocus(false); voice.cancel(model: model); stopTalking() }
        }
    }

    /// Back on the page while its answer is still being written: it is waited for again.
    private func awaitRunningReply() {
        if let id = model.generatingMessageID, messages.contains(where: { $0.id == id }) { awaitedVoice = id }
    }

    /// Plays a voice reply that has just become ready, when the person is here and not speaking. It is the kept sound:
    /// nothing is read again, so nothing more is counted.
    private func playNewReply(_ id: UUID, asked: Bool) {
        guard asked || id == awaitedVoice else { return }
        if id == awaitedVoice { awaitedVoice = nil }
        readout.whenQuiet {
            guard model.playsNewVoiceReplies, scenePhase == .active, interactionAllowed, !sidebarInteractionActive, model.sheet == nil,
                  !model.isVoiceBusy, !model.isGenerating, let note = messages.first(where: { $0.id == id })?.voice, note.state == .ready else { return }
            // After a failure the bubble is still there to be tapped.
            readout.toggleNote(id) { try await model.voiceData(note) } failed: { _ in }
        }
    }

    private func messageRow(_ message: ChatMessage, access: AppModel.MessageAccess, unasked: Bool) -> some View {
        let reasoning = reasoningBinding(for: message.id)
        return MessageRow(
            model: model,
            message: message,
            access: access,
            reflowLayout: defersOffscreenParagraphs ? scrollController.reflowLayout : nil,
            readout: readout,
            reasoningExpanded: reasoning.wrappedValue,
            setReasoningExpanded: { reasoning.wrappedValue = $0 },
            selectingText: selectingMessageID == message.id,
            setSelectingText: { active in
                if active { pauseFollowing(); selectingMessageID = message.id }
                else if selectingMessageID == message.id { selectingMessageID = nil }
            },
            isStopping: model.isStopping && message.id == model.generatingMessageID,
            canRetry: access.regenerates && !unasked && message.role == .assistant && message.status != .streaming,
            hidesBubble: flight.message == message.id,
            showsVoiceText: model.showsVoiceTextByDefault,
            edit: { beginEditing(message) },
            share: { if let conversation = model.conversation { request(.share(conversation.id, conversation.title)) } }
        ) {
            readout.stop()
            if message.id == messages.last?.id { followsBottom = true; scrollRequest += 1 }
            else { pauseFollowing() }
            expandedReasoning.remove(message.id)
            model.regenerateReply(message.id)
        }
        .equatable()
        .transition(reduceMotion ? AnyTransition.opacity : .asymmetric(insertion: .identity, removal: AnyTransition(SandDissolve())))
        .opacity(enteringMessage == message.id ? 0 : 1)
        .offset(y: enteringMessage == message.id && !reduceMotion ? 10 : 0)
        .opacity(conversationVisible ? 1 : 0)
        .opacity(editingMessage == nil || editingMessage?.id == message.id ? 1 : 0.22)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: editingMessage?.id)
        .layoutValue(key: TurnStart.self, value: message.id == newestTurn)
        .id(message.id)
    }

    private var header: some View {
        VStack(spacing: 0) {
            primaryHeader
            if let notice = model.promotionNotice {
                PromotionNoticeBar(notice: notice, subscribe: {
                    setComposerFocus(false); model.sheet = .subscription
                }, dismiss: {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { model.dismissPromotionNotice() }
                })
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.leading, CGFloat(contentClearance.leading))
                .padding(.trailing, CGFloat(contentClearance.trailing))
                .transition(.opacity)
            }
        }
    }

    private var primaryHeader: some View {
        HStack(spacing: 12) {
            if let onBack {
                Button { setComposerFocus(false); voice.cancel(model: model); onBack() } label: { CoveyGlyph(name: .back) }
                    .buttonStyle(ChromeButtonStyle())
                    .accessibilityLabel(L10n.text("返回"))
                    .accessibilityIdentifier("chat-back")
            } else if showsHistoryToggle {
                SidebarHeaderButton(usesOverlay: usesOverlayHistory, title: historyToggleLabel,
                                    identifier: "chat-history-toggle") {
                    if usesOverlayHistory { setComposerFocus(false) }
                    voice.cancel(model: model)
                    if let onToggleHistory { onToggleHistory() }
                    else { model.sheet = .history }
                }
                .keyboardShortcut("s", modifiers: [.control, .command])
                .disabled(model.isBootstrapping || model.isStopping || isStartingConversation)
            }
            Spacer(minLength: 0)
            if rail == nil { headerActions }
        }
        .frame(height: CoveyLayout.controlSize(rail))
        .overlay {
            if let title = model.isTemporaryChat ? L10n.text("临时对话") : messages.isEmpty ? nil : model.conversation?.title {
                Text(title)
                    .font(.body.weight(.medium))
                    .foregroundStyle(CoveyColor.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    // Like a system bar title: capped in the 44-point bar, full size in the Large Content Viewer.
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .accessibilityShowsLargeContentViewer()
                    // Clear of the widest control group on either side, so the title stays centered.
                    .padding(.horizontal, 100)
            }
        }
        .padding(.leading, CoveyLayout.headerInset + CGFloat(headerClearance?.leading ?? 0))
        .padding(.trailing, CoveyLayout.headerInset + CGFloat(headerClearance?.trailing ?? windowLayout.headerTrailingInset))
        .padding(.top, rail == nil ? CoveyLayout.headerTopInset(systemInset: topSystemInset) : AppSideRail.margin)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity)
        .environment(\.layoutDirection, .leftToRight)
    }

    /// An empty chat can be made temporary; an open one keeps everything that can be done to it behind one button.
    /// A temporary one can only end.
    @ViewBuilder private var headerActions: some View {
        if model.isTemporaryChat || (messages.isEmpty && onBack == nil) {
            Button(action: toggleTemporaryChat) { CoveyGlyph(name: model.isTemporaryChat ? .close : .temporary, size: model.isTemporaryChat ? 20 : 24) }
                .buttonStyle(ChromeButtonStyle())
                .disabled(!model.canUseAccount || model.isBootstrapping || model.isStopping || isStartingConversation || model.isImportingAttachments)
                .accessibilityLabel(!model.isTemporaryChat ? L10n.text("开始临时对话") : messages.isEmpty ? L10n.text("退出临时对话") : L10n.text("结束临时对话"))
                .accessibilityIdentifier("chat-temporary")
        } else if !messages.isEmpty, let conversation = model.conversation {
            let size = CoveyLayout.controlSize(rail)
            let pinned = model.pinnedConversations.contains { $0.id == conversation.id }
            Menu {
                Button(L10n.text("新对话"), systemImage: "square.and.pencil", action: startNewConversation)
                    .keyboardShortcut("n", modifiers: .command)
                    .disabled(model.isBootstrapping || model.isStopping || isStartingConversation)
                    .accessibilityIdentifier("chat-new-conversation")
                Divider()
                Button(L10n.text("分享"), systemImage: "square.and.arrow.up") { request(.share(conversation.id, conversation.title)) }
                    .disabled(!model.canUseAccount)
                    .accessibilityIdentifier("chat-share")
                Button(L10n.text("重命名"), systemImage: "pencil") { request(.rename(conversation.id, conversation.title)) }
                    .accessibilityIdentifier("chat-rename")
                Button(pinned ? L10n.text("取消置顶") : L10n.runtime("pin.action"), systemImage: pinned ? "pin.slash" : "pin") {
                    let owner = model.owner
                    Task { if model.owner == owner { await model.setSidebarPin(!pinned, id: conversation.id) } }
                }
                .accessibilityIdentifier("chat-pin")
                Divider()
                Button(L10n.text("删除"), systemImage: "trash", role: .destructive) { request(.delete(conversation.id, conversation.title)) }
                    .accessibilityIdentifier("chat-delete")
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(CoveyColor.ink)
                    .frame(width: size, height: size)
                    .contentShape(Circle())
            }
            .menuOrder(.fixed)
            .buttonStyle(ChromeButtonStyle())
            .accessibilityLabel(L10n.text("更多操作"))
            .accessibilityIdentifier("chat-actions")
        }
    }

    private func toggleTemporaryChat() {
        if messages.isEmpty { Task { await model.setTemporaryChat(!model.isTemporaryChat) } }
        else { startNewConversation() }
    }

    private func request(_ action: ConversationAction) {
        setComposerFocus(false)
        pendingAction = action
    }

    private var messages: [ChatMessage] { model.conversation?.messages ?? [] }

    private func composer(canvasHeight: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                if editingMessage != nil {
                    HStack {
                        Text(L10n.text("修改输入")).font(.subheadline.weight(.medium))
                        Spacer()
                        Button {
                            cancelEditing()
                        } label: {
                            Image(systemName: "xmark").font(.system(size: 13, weight: .semibold))
                                .frame(width: 28, height: 28)
                                .background(CoveyColor.mist, in: Circle())
                                .frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(submittingEdit)
                        .accessibilityLabel(L10n.text("取消修改"))
                    }
                    .foregroundStyle(CoveyColor.stone)
                    .padding(.leading, 14).padding(.trailing, 4)
                    .background(CoveyColor.mist.opacity(0.6), in: UnevenRoundedRectangle(topLeadingRadius: 18, topTrailingRadius: 18))
                    .padding(6)
                    .accessibilityIdentifier("user-message-edit-header")
                }
                if !composerAttachments.isEmpty || (editingMessage == nil && model.scanProgress != nil) {
                    MobileAttachmentStrip(attachments: composerAttachments, removable: editingMessage == nil)
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                }
                let showsPrimaryAction = model.isGeneratingInOpenConversation || model.openImageTask != nil || hasDraftContent || editingMessage != nil
                ComposerControlsLayout(expansion: composerExpanded ? 1 : 0, showsPrimaryAction: showsPrimaryAction, hintWidth: hintWidth) {
                    MobileUploadButton(cameraRequest: cameraRequest)
                    .disabled(editingMessage != nil)
                    .modifier(GivesWayToDictation(hidden: dictationVisible))
                    .layoutValue(key: ComposerSlot.self, value: .leading)

                    composerEditor
                        .modifier(GivesWayToDictation(hidden: dictationVisible || holdsToTalk))
                        .layoutValue(key: ComposerSlot.self, value: .editor)

                    // Always in place, so it rises with the composer instead of arriving where the composer will be.
                    let showsModel = composerExpanded && !dictationVisible && !holdsToTalk && editingMessage == nil
                    ZStack(alignment: .leading) {
                        if model.selectedModel != nil { modelButton }
                    }
                    // The hint slides out of this row first; both at once would read as one garbled line.
                    .modifier(LateReveal(progress: showsModel ? 1 : 0))
                    .allowsHitTesting(showsModel)
                    .accessibilityHidden(!showsModel)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .layoutValue(key: ComposerSlot.self, value: .thinking)

                    // Without a send button the microphone is at the end, one place right of where the stop button comes in.
                    Group { if model.voiceChatEnabled && editingMessage == nil { talkButton } else { dictationButton } }
                        .frame(width: 44, height: 44)
                        .modifier(GivesWayToDictation(hidden: dictationVisible || holdsToTalk, slides: showsPrimaryAction || holdsToTalk ? 0 : 45))
                        .layoutValue(key: ComposerSlot.self, value: .dictation)

                    if showsPrimaryAction {
                        // One place for send and stop: the one that takes over moves with the composer instead of
                        // waiting where the composer will be.
                        ZStack { composerAction }
                            .geometryGroup()
                            .modifier(GivesWayToDictation(hidden: dictationVisible))
                            .layoutValue(key: ComposerSlot.self, value: .action)
                    }
                }
                .overlay {
                    ZStack {
                        if dictationVisible { dictationControls.transition(DictationTransition()) }
                        else if holdsToTalk { talkControls(besideAction: showsPrimaryAction).transition(.opacity) }
                    }
                    .animation(GivesWayToDictation.motion(reduceMotion), value: dictationVisible)
                    .animation(GivesWayToDictation.motion(reduceMotion), value: holdsToTalk)
                }
                .background(KeyboardDismissExclusion())
                .background {
                    // The hint is narrower than the field, so the empty space around it focuses too.
                    Color.clear.contentShape(Rectangle())
                        .onTapGesture { if !dictationVisible && !holdsToTalk { setComposerFocus(true) } }
                        .accessibilityHidden(true)
                }
                .animation(composerMotion, value: dictationVisible)
            }
            .modifier(ComposerSurface(expanded: composerExpanded))
            .onGeometryChange(for: CGFloat.self) { geometry in
                max(0, canvasHeight - geometry.frame(in: .named("chat-composer-canvas")).maxY)
            } action: { inset in
                // On a laptop fold the composer sits mid-screen; docked history keeps its footer at the bottom.
                if !composerOnFold { composerRestingInset = inset; onComposerBottomInsetChange(inset) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-composer-surface")

            if let notice = composerNotice {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let message = notice.message {
                        Text(message)
                            .font(.caption)
                            .foregroundStyle(CoveyColor.stone)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else { Spacer(minLength: 0) }
                    if let title = notice.actionTitle, let action = notice.action, !model.isSpecialEdition || action != .models {
                        Button(title) { perform(action) }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(CoveyColor.accentText)
                            .fixedSize(horizontal: true, vertical: false)
                            .frame(minWidth: 44, minHeight: 44)
                            .disabled(model.isGenerating || model.isRefreshingModels)
                    }
                }
                .padding(.horizontal, 4)
            }
        }
        .frame(maxWidth: CoveyLayout.composerWidth)
        .padding(.horizontal, composerExpanded ? CoveyLayout.expandedComposerInset : CoveyLayout.composerInset)
        .padding(.top, Self.composerMargin)
        .padding(.bottom, keyboardVisible ? 12 : restingBottomInset ?? CoveyLayout.composerBottomInset)
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { composerSpan = $0 }
        .padding(.leading, CGFloat(contentClearance.leading))
        .padding(.trailing, CGFloat(contentClearance.trailing))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-input-composer")
        .onChange(of: model.mediaValidationError ?? composerNotice?.failure, initial: true) { _, reason in
            if let reason { model.showSentences(reason) }
        }
        .animation(composerMotion, value: expandsWithoutKeyboard)
        .modifier(StopImageQuestion(task: $stoppingImage))
        .sheet(isPresented: $showsModels, onDismiss: {
            if plansAfterModels { plansAfterModels = false; model.sheet = .subscription }
            else if editingBeforeModels { setComposerFocus(true) }
        }) {
            ComposerModelSheet(onPlans: { plansAfterModels = true; showsModels = false }).environmentObject(model)
        }
    }

    /// The service closed this conversation. An answer under way may still be stopped.
    private var conversationClosed: Bool { model.conversation?.policyClosed == true && !model.isGeneratingInOpenConversation }

    /// Takes the composer's place: the conversation can be read, and the next one is a tap away.
    private func closedComposer(canvasHeight: CGFloat) -> some View {
        let layout = dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(model.conversation?.policyReason == "abuse" ? L10n.text("由于多次辱骂 AI，此对话已结束。") : L10n.text("当前对话已关闭，请开启新对话。"))
                .font(.subheadline)
                .foregroundStyle(CoveyColor.stone)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { startNewConversation() } label: {
                Text(L10n.text("新对话"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(CoveyColor.ink)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 34)
                    .background(CoveyColor.mist, in: Capsule())
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(ComposerButtonStyle())
            .disabled(isStartingConversation)
            .accessibilityIdentifier("closed-conversation-new")
        }
        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, dynamicTypeSize.isAccessibilitySize ? 12 : 4)
        .modifier(ComposerSurface())
        .onGeometryChange(for: CGFloat.self) { geometry in
            max(0, canvasHeight - geometry.frame(in: .named("chat-composer-canvas")).maxY)
        } action: { inset in
            if !composerOnFold { composerRestingInset = inset; onComposerBottomInsetChange(inset) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-closed-notice")
        .frame(maxWidth: CoveyLayout.composerWidth)
        .padding(.horizontal, CoveyLayout.composerInset)
        .padding(.top, Self.composerMargin)
        .padding(.bottom, keyboardVisible ? 12 : restingBottomInset ?? CoveyLayout.composerBottomInset)
        .frame(maxWidth: .infinity)
        .padding(.leading, CGFloat(contentClearance.leading))
        .padding(.trailing, CGFloat(contentClearance.trailing))
        .onAppear { voice.cancel(model: model, leaveMode: true); stopTalking(); cancelEditing(); setComposerFocus(false) }
    }

    private var keyboardVisible: Bool { keyboardWindowFrame != nil }
    /// The page is on its way to a message that was just sent.
    private var messageIsArriving: Bool { flight.message != nil || animateNextMessagePosition || scrollController.isAnimatingSentMessage }

    private var composerExpanded: Bool { keyboardVisible || expandsWithoutKeyboard }

    private var expandsWithoutKeyboard: Bool {
        !dictationVisible && (showsThinking || editingMessage != nil || longDraftRests || (editorFocused && (typesWithoutKeyboard || GCKeyboard.coalesced != nil)))
    }

    /// Text of more than one line keeps its room without the keyboard. Spoken text comes in that way.
    private var longDraftRests: Bool {
        guard !keyboardVisible else { return false }
        return ComposerControlsLayout.wraps(composerText.wrappedValue, width: min(CoveyLayout.composerWidth, composerSpan - 2 * CoveyLayout.composerInset))
    }

    private var composerMotion: Animation? {
        reduceMotion ? nil : .spring(duration: 0.38, bounce: 0.06)
    }

    private var dictationVisible: Bool { voice.phase != .idle }

    private var composerEditor: some View {
        ChatTextInput(text: composerText,
                      placeholder: composerHint,
                      focus: composerFocus,
                      isEnabled: !submittingEdit && interactionAllowed && model.canUseAccount && !model.isBootstrapping && !isStartingConversation && !model.isVoiceBusy,
                      maximumLines: composerExpanded ? (dynamicTypeSize.isAccessibilitySize ? 2 : 5) : 1,
                      send: send, allowsVoiceHold: false,
                      focusChanged: { editorFocused = $0 }, flight: flight)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Model and thinking level in one label; it opens the slider, or the model list for models without levels.
    private var modelButton: some View {
        let steps = model.composerThinkingSteps
        let level = steps.dropFirst(model.composerThinkingIndex).first?.title
        return Button {
            if steps.isEmpty { openModels() } else { showsThinking.toggle() }
        } label: {
            HStack(spacing: 4) {
                Text(composerModelName).fontWeight(.medium).foregroundStyle(CoveyColor.ink).truncationMode(.middle)
                if let level { Text(level).foregroundStyle(CoveyColor.inputHint).fixedSize() }
            }
            .font(.subheadline)
            .lineLimit(1)
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .frame(minWidth: 44, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(model.isGenerating || model.isVoiceBusy || !interactionAllowed)
        .accessibilityLabel(steps.isEmpty ? L10n.text("选择模型") : L10n.text("思考强度"))
        .accessibilityValue([composerModelName, level].compactMap { $0 }.joined(separator: "，"))
        .accessibilityIdentifier("composer-thinking")
        .background {
            ThinkingPresentation(presented: showsThinking, modelName: composerModelName, keyboardBounds: keyboardWindowFrame, steps: steps,
                                 selected: model.composerThinkingIndex, choose: { index in
                let steps = model.composerThinkingSteps
                guard steps.indices.contains(index) else { return }
                Task { await model.chooseComposerThinking(steps[index]) }
            }, chooseModel: { showsThinking = false; openModels() }, dismiss: { showsThinking = false })
            .allowsHitTesting(false)
        }
    }

    /// The list replaces the keyboard, which comes back when the list closes.
    private func openModels() {
        editingBeforeModels = keyboardVisible
        setComposerFocus(false)
        showsModels = true
    }

    private var composerModelName: String {
        model.composerModelOptions.first { $0.id == model.composerModelSelectionID }?.name ?? model.selectedModel?.name ?? L10n.text("选择模型")
    }

    private var dictationButton: some View {
        Button(action: startDictation) {
            CoveyGlyph(name: .microphone)
                .foregroundStyle(.primary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(editingMessage != nil || !interactionAllowed || !model.canBeginVoiceInput)
        .accessibilityLabel(L10n.text("语音转文字"))
        .accessibilityIdentifier("composer-dictation")
    }

    /// The composer of a chat held by voice, unless something is being written.
    private var holdsToTalk: Bool {
        model.voiceChatEnabled && !typesInVoiceChat && editingMessage == nil && !dictationVisible && model.draft.isEmpty
    }

    private func talkControls(besideAction: Bool) -> some View {
        HStack(spacing: 1) {
            // The plus button stays where it is, and so do send and stop.
            Spacer().frame(width: 44)
            VoiceMessageHold(controller: talk) {
                showsThinking = false
                readout.stop()
                setComposerFocus(false)
            }
            .disabled(!interactionAllowed || isStartingConversation)
            Button {
                withAnimation(composerMotion) { typesInVoiceChat = true }
                setComposerFocus(true)
            } label: {
                Image(systemName: "keyboard").font(.system(size: 18)).foregroundStyle(CoveyColor.ink)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(talk.isCapturing)
            .accessibilityLabel(L10n.text("切换键盘输入"))
            .accessibilityIdentifier("composer-type")
            if besideAction { Spacer().frame(width: 44) }
        }
        .padding(.horizontal, 1)
    }

    /// Back from the keyboard to holding and talking. What was typed stays in the field and has to be sent or removed first.
    private var talkButton: some View {
        Button {
            setComposerFocus(false)
            withAnimation(composerMotion) { typesInVoiceChat = false }
        } label: {
            Image(systemName: "waveform").font(.system(size: 18)).foregroundStyle(CoveyColor.ink)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!model.draft.isEmpty)
        .accessibilityLabel(L10n.text("按住说话"))
        .accessibilityIdentifier("composer-talk")
    }

    /// Ends a recording. One that was already let go is on its way and stays.
    private func stopTalking() { if talk.isCapturing { talk.cancel(model: model) } }

    private func startDictation() {
        voice.begin(model: model, fromEditor: true, sendWhenReady: false) {
            showsThinking = false
            readout.stop()
            setComposerFocus(false)
        }
    }

    private var dictationControls: some View {
        HStack(spacing: 1) {
            Button { voice.cancel(model: model) } label: {
                composerGlyph("xmark", emphasized: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.text("取消"))
            .accessibilityIdentifier("composer-cancel-dictation")

            DictationMeter(meter: voice.meter, listening: voice.isCapturing)
                .frame(maxWidth: .infinity)
                .padding(.leading, 8).padding(.trailing, 6)

            if voice.isCapturing {
                Button { voice.release(model: model, sendWhenReady: false) } label: {
                    composerGlyph("stop.fill", emphasized: false)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.text("完成听写"))
                .accessibilityIdentifier("composer-finish-dictation")
            } else {
                ComposerSpinner().frame(width: 44, height: 44)
                    .accessibilityLabel(L10n.text("正在处理…"))
            }
            Button { voice.release(model: model, sendWhenReady: true) } label: {
                composerGlyph("arrow.up")
            }
            .buttonStyle(.plain)
            .disabled(!voice.isCapturing)
            .accessibilityLabel(L10n.text("发送消息"))
            .accessibilityIdentifier("composer-send-dictation")
        }
        .padding(.horizontal, 1)
    }

    @ViewBuilder
    private var composerAction: some View {
        if let image = model.openImageTask?.task, !model.isGeneratingInOpenConversation {
            Button {
                if image.refundsOnCancel { model.stopImage(image.id) } else { stoppingImage = image }
            } label: {
                if image.isCancelling { ProgressView().controlSize(.small).frame(width: 44, height: 44) }
                else { composerGlyph("stop.fill", emphasized: false) }
            }
            .buttonStyle(.plain)
            .disabled(!image.canCancel)
            .accessibilityLabel(image.isCancelling ? L10n.text("正在停止…") : L10n.text("停止生成"))
            .accessibilityIdentifier("image-stop")
        } else if model.isGeneratingInOpenConversation {
            Button {
                if let image = model.runningImageTask, image.canCancel, !image.refundsOnCancel { stoppingImage = image }
                else { Task { await model.stopReply() } }
            } label: {
                if model.isStopping {
                    ProgressView().controlSize(.small).frame(width: 44, height: 44)
                } else {
                    composerGlyph("stop.fill", emphasized: false)
                }
            }
            .buttonStyle(.plain)
            .disabled(model.isStopping)
            .accessibilityLabel(model.isStopping ? L10n.text("正在停止回答") : L10n.text("停止生成"))
        } else {
            Button(action: send) { composerGlyph("arrow.up", emphasized: canSubmit) }
                .buttonStyle(.plain)
                .disabled(!canSubmit)
                .keyboardShortcut(.return, modifiers: .command)
                .accessibilityLabel(L10n.text("发送消息"))
                .accessibilityIdentifier(editingMessage == nil ? "chat-send" : "user-message-edit-send")
        }
    }

    private func composerGlyph(_ name: String, emphasized: Bool = true) -> some View {
        ZStack {
            Circle().fill(emphasized ? CoveyColor.engaged : CoveyColor.selection)
            switch name {
            case "stop.fill": RoundedRectangle(cornerRadius: 1.5).frame(width: 11.33, height: 11.33)
            case "xmark": DictationCross()
            default: CoveyGlyph(name: .arrowUp)
            }
        }
        .foregroundStyle(emphasized ? .white : CoveyColor.ink)
        .frame(width: 32, height: 32)
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }

    private var canSubmit: Bool {
        if let editingMessage {
            return !submittingEdit && model.canEditUserMessage(editingMessage.id) && hasDraftContent
        }
        return model.canSend
    }

    private var hasDraftContent: Bool {
        !composerText.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !composerAttachments.isEmpty
    }


    private var canRegenerate: Bool {
        guard model.canRetry, let selected = model.selectedModel, selected.allowed else { return false }
        if let effort = model.reasoningEffort, !selected.efforts.contains(effort) { return false }
        if selected.source == .official {
            return model.account != nil && model.sessionVerified && model.account?.banned != true
        }
        return true
    }

    private var composerNotice: ComposerNotice? {
        guard !model.isBootstrapping else { return nil }
        if model.regionClosed { return ComposerNotice(message: L10n.text("Covey 暂不向中国大陆提供服务")) }
        if model.ageHeld { return ComposerNotice(message: L10n.text("验证年龄后才能继续使用"), actionTitle: L10n.text("验证年龄"), action: .verifyAge) }
        guard let selected = model.selectedModel else {
            guard model.conversation != nil else { return nil }
            return ComposerNotice(
                message: nil,
                actionTitle: L10n.text("选择模型"), action: .models,
                failure: L10n.text("此对话的模型已不可用，请重新选择。")
            )
        }
        if !selected.allowed {
            return ComposerNotice(message: nil, actionTitle: L10n.text("选择模型"), action: .models,
                                  failure: L10n.text("当前套餐不包含此模型。请改选其他模型，或升级套餐。"))
        }
        if selected.source == .official {
            if model.account == nil {
                return ComposerNotice(message: L10n.text("使用官方模型需要登录 Covey。"), actionTitle: L10n.text("登录 Covey"), action: .login)
            }
            if model.account?.banned == true {
                return ComposerNotice(message: L10n.text("您的账户已被暂停"), actionTitle: L10n.text("选择其他模型"), action: .models)
            }
            if !model.sessionVerified {
                return ComposerNotice(
                    message: model.isRefreshingModels ? L10n.text("正在确认账号连接…") : nil,
                    actionTitle: model.isRefreshingModels ? nil : L10n.text("重试连接"), action: .refreshAccount
                )
            }
        }
        if selected.source == .official, let left = model.usedUpAllowance {
            if left.until != nil { return ComposerNotice(message: L10n.text("额度已用完，今天的免费 DeepSeek 也已用到上限。")) }
            return selected.model == left.model
                ? ComposerNotice(message: L10n.text("额度已用完，已切换为不思考的 DeepSeek，不再消耗额度。"))
                : ComposerNotice(message: L10n.text("额度已用完，可以改选 DeepSeek（不思考）继续聊天。"), actionTitle: L10n.text("选择模型"), action: .models)
        }
        if let effort = model.reasoningEffort, !selected.efforts.contains(effort) {
            return ComposerNotice(message: nil, actionTitle: L10n.text("选择模型"), action: .models,
                                  failure: L10n.text("当前模型不支持已保存的思考强度，请重新选择模型。"))
        }
        return nil
    }

    private func configureVoiceRecorder(replace: Bool = false) {
        if model.speechInputProvider == .onDevice {
            let locale = model.speechLocale
            voice.configure(MobileRecorderFactory(make: { OnDeviceSpeech.recorder(locale: locale) }), replace: replace)
        } else { voice.configure(recorderFactory, replace: replace) }
        // Always a file: it is what the bubble plays, and what a failed recognition is repeated with.
        talk.configure(recorderFactory)
    }

    private func setComposerFocus(_ focused: Bool) { composerFocus = ChatTextFocus(focused: focused) }

    /// A widget or a control was tapped. It starts a new chat, unless something is being written:
    /// then the chat stays as it is and the photo or the spoken words join what is there.
    private func begin(_ entry: QuickEntry) async {
        guard model.canUseAccount, !model.isVoiceBusy, !submittingEdit, !isStartingConversation else { return }
        if editingMessage != nil {
            if entry == .ask { setComposerFocus(true) }
            else { model.showError(L10n.text("正在修改一条消息"), L10n.text("请先完成或取消修改，再添加照片或使用语音。")) }
            return
        }
        if entry != .ask, model.isGenerating {
            model.showError(L10n.text("正在回答上一个问题"), L10n.text("回答完成后就可以添加照片或使用语音。"))
            return
        }
        if !messages.isEmpty, !hasDraftContent, !model.isImportingAttachments {
            isStartingConversation = true
            readout.stop()
            await model.newConversation()
            isStartingConversation = false
            // The person chose to stay in the temporary chat.
            guard model.canUseAccount, model.conversation == nil else { return }
        }
        // Lets the page take in the new chat first; what belongs to the last one is put away with that change.
        do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
        if entry == .ask { typesInVoiceChat = true; return setComposerFocus(true) }
        // Right after start-up the models are still on their way. Their arrival would close a camera opened before it.
        for _ in 0..<100 where model.selectedModel == nil || (entry == .voice && !model.canBeginVoiceInput) {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            guard scenePhase != .background, model.canUseAccount, !model.isVoiceBusy else { return }
        }
        guard UIApplication.shared.applicationState != .background, model.sheet == nil, editingMessage == nil else { return }
        switch entry {
        case .ask: break
        case .camera: cameraRequest = UUID()
        case .voice:
            if model.canBeginVoiceInput { startDictation() }
            else { model.showError(L10n.text("语音输入还没有准备好"), L10n.text("请稍等片刻，再点输入框旁的麦克风。")) }
        }
    }

    private func startNewConversation() {
        guard !isStartingConversation else { return }
        voice.cancel(model: model, leaveMode: true); stopTalking()
        readout.stop()
        isStartingConversation = true
        Task {
            await model.newConversation()
            isStartingConversation = false
            await Task.yield()
            setComposerFocus(model.canUseAccount && !holdsToTalk)
        }
    }

    private func send() {
        guard canSubmit else { return }
        CoveyHaptics.play(.sent)
        if let message = editingMessage {
            submittingEdit = true
            let text = editedText
            editTask = Task { @MainActor in
                defer { submittingEdit = false }
                do {
                    try await model.editUserMessage(message.id, text: text)
                    if editingMessage?.id == message.id { cancelEditing() }
                } catch {
                    if !(error is CancellationError) { model.show(error) }
                }
            }
            return
        }
        scrollController.stopMomentum()
        isUserScrolling = false; followsBottom = true; animateNextMessagePosition = true
        scrollRequest += 1
        // With less motion, a screen reader or a right-to-left script the message appears in its place as before.
        let origin = reduceMotion || isAssisted || voiceOverEnabled || L10n.isRTL || layoutTransitionActive ? nil : flight.sourceOrigin()
        let before = messages.last?.id
        model.sendDraft()
        guard messages.last?.id != before else { return }
        if let origin, let sent = messages.last(where: { $0.role == .user }), !sent.text.isEmpty {
            flight.begin(message: sent.id, text: sent.text, from: origin,
                         look: SendFlightLook(dynamicTypeSize: dynamicTypeSize, colorScheme: colorScheme, legibilityWeight: legibilityWeight),
                         keyboard: keyboardWindowFrame?.height ?? 0, scroll: scrollController)
            scrollController.moveToLatestMessage(animated: true, sentAt: { flight.motionStart })
        }
        // Let go of the keyboard here and not in the update that follows: dismissed in the middle of a view update,
        // it leaves without the composer, which then jumps to the bottom behind it. The new page is laid out first,
        // so that the composer's way down does not begin with a pause; both still show in the same frame.
        flight.editor?.window?.layoutIfNeeded()
        flight.editor?.resignFirstResponder()
        // Out at once: whatever else this tap still has to do must not come between the composer and the keyboard.
        CATransaction.flush()
    }

    private func beginEditing(_ message: ChatMessage) {
        guard model.canEditUserMessage(message.id) else { return }
        voice.cancel(model: model, leaveMode: true); readout.stop(); pauseFollowing()
        editedText = message.text; editingMessage = message; model.isEditingMessage = true
        setComposerFocus(true)
    }

    private func cancelEditing() {
        editTask?.cancel(); editTask = nil
        editingMessage = nil; editedText = ""; submittingEdit = false
        if model.isEditingMessage { model.isEditingMessage = false }
    }

    private func perform(_ action: ComposerNotice.Action) {
        setComposerFocus(false)
        switch action {
        case .models: openModels()
        case .login: model.sheet = .login
        case .refreshAccount: Task { await model.refreshAccount(reportConnectionFailure: true) }
        case .verifyAge: model.openAgeReminder()
        }
    }

    private func pauseFollowing() {
        scrollController.cancelMessageJump()
        animateNextMessagePosition = false
        // Reading intent is sticky: visibility and idle callbacks must never resume auto-follow.
        followsBottom = false
        isJumpingToBottom = false
    }

    private func reasoningBinding(for id: UUID) -> Binding<Bool> {
        Binding {
            expandedReasoning.contains(id)
        } set: { expanded in
            if expanded != expandedReasoning.contains(id) {
                followsBottom = false
                isJumpingToBottom = false
                scrollController.stopMomentum()
            }
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.28)) {
                if expanded { expandedReasoning.insert(id) }
                else { expandedReasoning.remove(id) }
            }
        }
    }

    private func effortTitle(_ value: String) -> String {
        switch value {
        case "minimal": L10n.text("最低")
        case "low": L10n.text("低")
        case "medium": L10n.text("中")
        case "high": L10n.text("高")
        case "xhigh": L10n.text("更高")
        case "max": L10n.text("最高")
        default: value
        }
    }
}

/// Shown under the header in the last 48 hours of free promotional access.
private struct PromotionNoticeBar: View {
    let notice: PromotionNotice
    let subscribe: () -> Void
    let dismiss: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 600)) { context in
            HStack(spacing: 12) {
                Image(systemName: "gift")
                    .font(.body.weight(.medium))
                    .foregroundStyle(CoveyColor.accentText)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(notice.message(now: context.date))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(CoveyColor.ink)
                    Text(L10n.text("结束后恢复原有套餐，订阅可继续使用。"))
                        .font(.caption)
                        .foregroundStyle(CoveyColor.stone)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button(L10n.text("订阅"), action: subscribe)
                    .font(.subheadline.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
                    .accessibilityIdentifier("promotion-notice-subscribe")
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(CoveyColor.stone)
                        .frame(width: 32, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.text("关闭"))
                .accessibilityIdentifier("promotion-notice-dismiss")
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)
            .padding(.vertical, 6)
            .frame(maxWidth: CoveyLayout.composerWidth)
            .background(CoveyColor.userBubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("promotion-notice")
        }
    }
}

private struct ComposerNotice {
    enum Action { case models, login, refreshAccount, verifyAge }
    var message: String?
    var actionTitle: String?
    var action: Action?
    /// Why nothing can be sent; shown once as an alert.
    var failure: String?
}

/// Drawn again only when something it shows has changed. The model is held without observing it: during a reply it
/// changes many times a second, and a long conversation would be rebuilt each time.
private struct MessageRow: View, Equatable {
    let model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var message: ChatMessage
    var access: AppModel.MessageAccess
    var reflowLayout: ChatReflowLayout? = nil
    let readout: ChatReadoutController
    var reasoningExpanded: Bool
    var setReasoningExpanded: (Bool) -> Void
    var selectingText: Bool
    var setSelectingText: (Bool) -> Void
    var isStopping: Bool
    var canRetry: Bool
    /// Its bubble is still on the way from the composer.
    var hidesBubble: Bool
    /// What voice messages do about their words unless one was changed by itself.
    var showsVoiceText: Bool
    private let languageID = L10n.language.rawValue
    var edit: () -> Void
    /// Asks to share the whole conversation.
    var share: () -> Void
    var retry: () -> Void
    @State private var copied = false
    @State private var feedbackPresented = false
    @State private var reporting = false
    @State private var sharePresented = false
    @State private var sourcesPresented = false
    @State private var selectedSources: [ChatCitation]?
    @State private var feedbackBusy = false
    @State private var selectedText: NSAttributedString?
    @State private var opening = ReplyOpening()

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.message == b.message && a.access == b.access && a.reflowLayout == b.reflowLayout
            && a.reasoningExpanded == b.reasoningExpanded && a.selectingText == b.selectingText
            && a.isStopping == b.isStopping && a.canRetry == b.canRetry && a.hidesBubble == b.hidesBubble && a.showsVoiceText == b.showsVoiceText && a.languageID == b.languageID
            && a.model === b.model && a.readout === b.readout
    }

    init(model: AppModel, message: ChatMessage, access: AppModel.MessageAccess, reflowLayout: ChatReflowLayout?, readout: ChatReadoutController,
         reasoningExpanded: Bool, setReasoningExpanded: @escaping (Bool) -> Void, selectingText: Bool, setSelectingText: @escaping (Bool) -> Void,
         isStopping: Bool, canRetry: Bool, hidesBubble: Bool, showsVoiceText: Bool, edit: @escaping () -> Void, share: @escaping () -> Void, retry: @escaping () -> Void) {
        self.model = model; self.message = message; self.access = access; self.reflowLayout = reflowLayout; self.readout = readout
        self.reasoningExpanded = reasoningExpanded; self.setReasoningExpanded = setReasoningExpanded
        self.selectingText = selectingText; self.setSelectingText = setSelectingText
        self.isStopping = isStopping; self.canRetry = canRetry; self.hidesBubble = hidesBubble; self.showsVoiceText = showsVoiceText; self.edit = edit; self.share = share; self.retry = retry
    }

    private var selection: Binding<Bool> { Binding(get: { selectingText }, set: { setSelectingText($0) }) }

    private var ownBubble: RoundedRectangle { UserBubble.shape }

    var body: some View {
        Group {
            if message.role == .user {
                VStack(alignment: .trailing, spacing: 8) {
                    if message.isVoiceMessage { voiceBubble }
                    if !message.text.isEmpty, showsWords {
                        HStack(alignment: .top, spacing: 0) {
                            Spacer(minLength: 44)
                            Group {
                                if selectingText, let selectedText {
                                    InlineMessageTextSelection(text: selectedText, isSelecting: selection)
                                } else {
                                    UserBubble.text(message.text)
                                        .textSelection(.disabled)
                                }
                            }
                                .padding(.horizontal, UserBubble.inset.width)
                                .padding(.vertical, UserBubble.inset.height)
                                .background(CoveyColor.userBubble, in: ownBubble)
                                .opacity(hidesBubble ? 0 : 1)
                                .anchorPreference(key: SentBubbleAnchor.self, value: .bounds) { hidesBubble ? SentBubble(id: message.id, bounds: $0) : nil }
                                .contentShape([.interaction, .contextMenuPreview], ownBubble)
                                .accessibilityLabel(L10n.text("你：\(message.text)"))
                                .modifier(MessageLongPressMenu(isEnabled: !selectingText, timestamp: message.createdAt, actions: { ownMessageMenuItems }))
                        }
                    }
                    if let attached = message.attachments, !attached.isEmpty {
                        MobileAttachmentStrip(attachments: attached)
                            .frame(maxWidth: 400, alignment: .trailing)
                            // What was attached arrives with the bubble.
                            .opacity(hidesBubble ? 0 : 1)
                            .animation(hidesBubble || reduceMotion ? nil : .easeOut(duration: 0.2), value: hidesBubble)
                    }
                }.frame(maxWidth: .infinity, alignment: .trailing)
            } else {
                assistant
            }
        }
        .onChange(of: message.text) { _, _ in copied = false }
        .onChange(of: access.canUseAccount) { _, allowed in
            if !allowed { feedbackPresented = false; sourcesPresented = false; setSelectingText(false) }
        }
        .fullScreenCover(isPresented: $feedbackPresented) {
            ReplyFeedbackView(messageID: message.id, initial: message.feedback, reporting: reporting)
                .environmentObject(model)
        }
        .sheet(isPresented: $sharePresented) { ActivityShareView(items: [message.text]) }
        .fullScreenCover(isPresented: $sourcesPresented) {
            ReplySourcesView(citations: selectedSources ?? sources)
        }
        .onChange(of: message.replyVersionID) { _, _ in setSelectingText(false); selectedText = nil }
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .milliseconds(1600)) }
            catch { return }
            copied = false
        }
    }

    private func beginTextSelection() {
        readout.stop()
        selectedText = message.role == .user
            ? NSAttributedString(string: message.text, attributes: [.font: UIFont.preferredFont(forTextStyle: .body), .foregroundColor: UIColor.label])
            : MarkdownContent.selectionText(message.text)
        setSelectingText(true)
    }

    private func menuAction(_ title: LocalizedPhrase, _ symbol: String, enabled: Bool = true, action: @escaping () -> Void) -> MessageMenuAction {
        MessageMenuAction(title: L10n.text(title), symbol: symbol, enabled: enabled, action: action)
    }

    /// A voice message shows its words when asked to, here or in the settings, or when the sound leaves something out.
    private var showsWords: Bool { !message.isVoiceMessage || (wordsWanted && message.status != .streaming) }
    private var wordsWanted: Bool { message.voice?.showsText ?? showsVoiceText }

    private var voiceBubble: some View {
        VoiceNoteBubble(model: model, notes: model.voiceNotes, readout: readout, message: message)
            .modifier(MessageLongPressMenu(isEnabled: !selectingText, timestamp: message.createdAt, actions: {
                let shown = wordsWanted
                let words = menuAction(shown ? "收起文字" : "转文字", "text.bubble") { setSelectingText(false); model.setVoiceText(!shown, message: message.id) }
                // The bubble itself reads aloud, and hidden words cannot be selected.
                return [words] + (message.role == .user ? ownMessageMenuItems : replyMenuItems).filter { $0.symbol != "speaker.wave.2" && (shown || $0.symbol != "text.cursor") }
            }))
            .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
    }

    private var ownMessageMenuItems: [MessageMenuAction] {
        let items = [
            menuAction("复制", "doc.on.doc") {
                UIPasteboard.general.string = message.text; model.banner = L10n.text("已复制")
            },
            menuAction("编辑", "square.and.pencil", enabled: access.edits) {
                readout.stop(); edit()
            },
            menuAction("选择文本", "text.cursor", action: beginTextSelection),
            menuAction("添加到记忆", "brain.head.profile") { model.remember(message.text) },
            menuAction("分享提示", "square.and.arrow.up") { sharePresented = true },
            deleteMenuItem,
        ]
        // A temporary chat neither reads memory nor adds to it.
        return model.isTemporaryChat ? items.filter { $0.symbol != "brain.head.profile" } : items
    }

    /// Deletes this message with the sand-away removal; the row's transition plays the effect.
    private var deleteMenuItem: MessageMenuAction {
        MessageMenuAction(title: L10n.text("删除"), symbol: "trash", enabled: access.deletes && message.status != .streaming, role: .destructive) {
            CoveyHaptics.play(.deleted)
            if readout.messageID == message.id { readout.stop() }
            withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .easeInOut(duration: 0.7)) {
                _ = model.deleteMessage(message.id)
            }
        }
    }

    private var replyMenuItems: [MessageMenuAction] {
        var items = [
            menuAction("复制", "doc.on.doc") { UIPasteboard.general.string = message.text; copied = true },
            menuAction("选择文本", "text.cursor", action: beginTextSelection),
            menuAction("分享", "square.and.arrow.up") { sharePresented = true },
            menuAction("重新生成", "arrow.clockwise", enabled: canRetry && !feedbackBusy, action: retry)
        ]
        if message.status == .complete {
            items.append(menuAction("举报内容", "exclamationmark.bubble") { reporting = true; feedbackPresented = true })
            // A rating is filed with the text of the reply.
            if !model.isTemporaryChat {
                items.append(menuAction("有帮助", "hand.thumbsup", enabled: !feedbackBusy && !access.isGenerating, action: submitHelpful))
                items.append(menuAction("没帮助", "hand.thumbsdown", enabled: !feedbackBusy && !access.isGenerating) { reporting = false; feedbackPresented = true })
            }
            if message.finishReason != "content_filter" {
                items.append(menuAction("朗读回答", "speaker.wave.2", enabled: !access.isVoiceBusy && !access.isGenerating) { readout.toggle(message, model: model) })
            }
        }
        items.append(deleteMenuItem)
        return items
    }

    private var webActivityActive: Bool {
        message.searchProgress?.isActive == true || message.activityTrace?.items.contains(where: { $0.kind != .reasoning && $0.active }) == true
    }

    private var thinkingActive: Bool {
        message.status == .streaming && !message.reasoning.isEmpty && message.text.isEmpty && message.activityTrace?.finishedAt == nil
    }

    private var isImageAnswer: Bool { message.isPictureOnly }

    private var assistant: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let tools = message.syncTools, !tools.isEmpty {
                Label(L10n.text("在 Mac 上使用了：\(tools)"), systemImage: "wrench.and.screwdriver")
                    .font(.footnote).foregroundStyle(CoveyColor.stone)
            }
            if !message.reasoning.isEmpty {
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) { setReasoningExpanded(!reasoningExpanded) }
                } label: {
                    HStack(spacing: 5) {
                        if thinkingActive {
                            TimelineView(.periodic(from: .now, by: 1)) { context in thinkingTitle(at: context.date) }
                                .modifier(ReplyShimmer(active: true))
                        } else { thinkingTitle(at: .now) }
                        Image(systemName: "chevron.forward").font(.caption.weight(.medium))
                            .rotationEffect(.degrees(reasoningExpanded ? 90 : 0))
                    }.font(.subheadline).foregroundStyle(CoveyColor.stone).frame(minHeight: 36)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("reasoning-disclosure")
                .accessibilityLabel(L10n.text("思考过程"))
                if reasoningExpanded {
                    activityRows.transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -5)))
                }
            } else if message.activityTrace?.items.isEmpty == false || message.searchProgress != nil || !sources.isEmpty {
                activityRows
            }

            if let search = message.imageSearch {
                ReplyImagesView(search: search, streaming: message.status == .streaming).equatable()
            }

            if message.isVoiceMessage, message.status == .complete { voiceBubble }
            if !message.text.isEmpty, !isImageAnswer, showsWords {
                Group {
                    if selectingText, let selectedText {
                        InlineMessageTextSelection(text: selectedText, isSelecting: selection)
                    } else {
                        MarkdownContent(text: message.text, anchorScope: message.id, reflowLayout: reflowLayout, streaming: message.status == .streaming,
                                        opening: opening).equatable()
                            .contentShape(Rectangle())
                            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 12))
                            .modifier(MessageLongPressMenu(timestamp: message.createdAt, actions: { replyMenuItems }))
                    }
                }
            }
            if let imageID = message.imageID { GeneratedChatImageView(id: imageID) }
            // A picture stopped inside a chat reply leaves nothing behind.
            ForEach((message.imageTasks ?? []).filter { isImageAnswer || $0.phase != .cancelled }) { task in
                ImageAnswerView(message: message.id, task: task, regenerates: isImageAnswer)
            }

            if !sources.isEmpty {
                Button { showSources(sources) } label: {
                    HStack(spacing: 8) {
                        HStack(spacing: -7) {
                            ForEach(Array(sources.prefix(3).enumerated()), id: \.offset) { _, source in ReplySourceIcon(citation: source) }
                        }
                        Text(L10n.text("\(sources.count) 个网页")).font(.footnote)
                    }
                    .foregroundStyle(CoveyColor.stone).padding(.horizontal, 12).frame(minHeight: 44)
                    .overlay { Capsule().stroke(CoveyColor.line, lineWidth: 0.7) }
                }
                .buttonStyle(.plain).accessibilityLabel(L10n.text("参考来源"))
            }

            if message.status == .complete, let changes = message.memoryChanges { ReplyMemoryNote(model: model, changes: changes) }

            if reachedLengthLimit, showsWords {
                Text(L10n.text("回答达到长度限制，内容可能不完整。"))
                    .font(.footnote)
                    .foregroundStyle(CoveyColor.stone)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if message.status == .streaming {
                // Unlike on Desktop, the dots stay below the text until the reply is finished: the person asked to keep them.
                if !thinkingActive, !webActivityActive, message.imageSearch?.phase != .searching, message.imageTasks?.contains(where: { $0.phase.isActive }) != true {
                    ReplyWaitingDots().accessibilityLabel(isStopping ? L10n.text("正在停止…") : L10n.text("生成中…"))
                        .modifier(ReplySignArrival(since: message.createdAt))
                }
            } else if isImageAnswer || !showsWords {
                replyVersions.buttonStyle(.plain).foregroundStyle(CoveyColor.stone)
            } else {
                messageActions
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.text("Covey 的回答"))
        .onAppear { if message.status == .streaming, message.text.isEmpty { opening.expect() } }
        .onChange(of: message.text.isEmpty) { _, empty in if empty, message.status == .streaming { opening.expect() } }
    }

    private func thinkingTitle(at date: Date) -> Text {
        if let trace = message.activityTrace {
            let seconds = trace.elapsed(at: date)
            return Text(thinkingActive ? L10n.text("思考中（用时 \(seconds) 秒）") : L10n.text("已思考（用时 \(seconds) 秒）"))
                .monospacedDigit()
        }
        return Text(thinkingActive ? L10n.text("思考中") : L10n.text("已思考"))
    }

    @ViewBuilder private var activityRows: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let trace = message.activityTrace, !trace.items.isEmpty {
                ForEach(trace.items) { item in
                    activityRow(item)
                }
            } else {
                // Legacy records have no event chronology or reliable durations.
                if !message.reasoning.isEmpty {
                    activityRow(ReplyActivity(id: message.id, kind: .reasoning, text: message.reasoning))
                }
                if let progress = message.searchProgress {
                    activityRow(ReplyActivity(kind: progress.phase == .reading ? .browse : .search,
                        text: progress.query ?? "", count: progress.sourceCount, citations: sources, active: message.status == .streaming && progress.isActive))
                } else if !sources.isEmpty {
                    activityRow(ReplyActivity(kind: .search, count: sources.count, citations: sources))
                }
            }
        }.font(.subheadline).foregroundStyle(CoveyColor.stone)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reply-activity-timeline")
    }

    @ViewBuilder private func activityRow(_ item: ReplyActivity) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: item.kind == .reasoning ? "circle.fill" : item.kind == .search ? "magnifyingglass" : "doc.text")
                .font(.system(size: item.kind == .reasoning ? 5 : 15))
                .frame(width: 18, height: 26).accessibilityHidden(true)
            if item.kind == .reasoning {
                MarkdownContent(text: item.text, subdued: true, anchorScope: item.id, reflowLayout: reflowLayout,
                                streaming: item.active && message.status == .streaming).equatable()
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    Button { showSources(item.citations) } label: {
                        HStack(spacing: 8) {
                            activityLabel(item)
                            if !item.citations.isEmpty {
                                HStack(spacing: -6) {
                                    ForEach(Array(item.citations.prefix(4).enumerated()), id: \.offset) { _, source in ReplySourceIcon(citation: source) }
                                }
                            }
                            if item.active { ProgressView().controlSize(.mini) }
                            if item.failed { Image(systemName: "exclamationmark.circle").font(.caption) }
                        }.frame(minHeight: 32, alignment: .leading)
                    }.buttonStyle(.plain).disabled(item.citations.isEmpty)
                        .accessibilityIdentifier(item.active ? "search-progress" : "completed-web-activity")
                    if item.active, !item.text.isEmpty { Text(item.text).font(.caption).lineLimit(2) }
                }
            }
        }
        .padding(.bottom, 12)
        .background(alignment: .topLeading) {
            GeometryReader { geometry in
                Rectangle().fill(CoveyColor.line).frame(width: 1, height: max(0, geometry.size.height - 28))
                    .offset(x: 8.5, y: 27)
            }.allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    private func activityLabel(_ item: ReplyActivity) -> Text {
        if item.active { return Text(item.kind == .browse ? L10n.text("正在读取网页…") : L10n.text("正在搜索网页…")) }
        if let count = item.count {
            return Text(item.kind == .browse ? L10n.text("已浏览 \(count) 个页面") : L10n.text("搜索到 \(count) 个网页"))
        }
        return Text(item.kind == .browse ? L10n.text("浏览网页") : L10n.text("联网搜索"))
    }

    private func showSources(_ subset: [ChatCitation]) {
        guard !subset.isEmpty else { return }
        selectedSources = subset; sourcesPresented = true
    }

    private var sources: [ChatCitation] {
        var seen = Set<String>()
        return (message.citations ?? []).filter { $0.safeURL != nil && seen.insert($0.url).inserted }
    }

    private var messageActions: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) {
                replyActionButtons
                replyVersions
                continueButton
            }
            .fixedSize(horizontal: true, vertical: false)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 0) { replyActionButtons }
                replyVersions
                continueButton
            }
        }
        .padding(.leading, ReplyActionLabel.inset).padding(.top, ReplyActionLabel.rise)
        .frame(maxWidth: .infinity, alignment: .leading)
        .buttonStyle(.plain)
        .foregroundStyle(CoveyColor.stone)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reply-action-toolbar")
    }

    @ViewBuilder
    private var replyVersions: some View {
        if message.replyVersionCount > 1 {
            HStack(spacing: 0) {
                Button { selectVersion(message.replyVersionIndex - 1) } label: {
                    Image(systemName: "chevron.backward").frame(width: 44, height: 44)
                }
                .disabled(access.isGenerating || message.replyVersionIndex == 0)
                .accessibilityLabel(L10n.text("上一个回答"))
                Text("\(message.replyVersionIndex + 1) / \(message.replyVersionCount)")
                    .font(.footnote.monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .accessibilityIdentifier("reply-version-position")
                Button { selectVersion(message.replyVersionIndex + 1) } label: {
                    Image(systemName: "chevron.forward").frame(width: 44, height: 44)
                }
                .disabled(access.isGenerating || message.replyVersionIndex + 1 == message.replyVersionCount)
                .accessibilityLabel(L10n.text("下一个回答"))
            }
            .padding(.trailing, 6)
        }
    }

    @ViewBuilder
    private var replyActionButtons: some View {
        if !message.text.isEmpty {
            Button {
                UIPasteboard.general.string = message.text; copied = true
            } label: { ReplyActionLabel(name: copied ? .copied : .copy, selected: copied) }
            .accessibilityLabel(copied ? L10n.text("已复制回答") : L10n.text("复制回答"))
            .modifier(MessageLongPressMenu(actions: { [menuAction("选择文本", "text.cursor", action: beginTextSelection)] }))
        }
        if message.status == .complete && !message.text.isEmpty && !model.isTemporaryChat {
            Button { submitHelpful() } label: { ReplyActionLabel(name: .up, selected: message.feedback?.rating == 1) }
                .accessibilityLabel(L10n.text("有帮助"))
                .accessibilityAddTraits(message.feedback?.rating == 1 ? .isSelected : [])
                .disabled(feedbackBusy || access.isGenerating)
            Button { reporting = false; feedbackPresented = true } label: { ReplyActionLabel(name: .down, selected: message.feedback?.rating == -1) }
                .accessibilityLabel(L10n.text("没帮助"))
                .accessibilityAddTraits(message.feedback?.rating == -1 ? .isSelected : [])
                .disabled(feedbackBusy || access.isGenerating)
        }
        if message.status == .complete && message.finishReason != "content_filter" && !message.text.isEmpty && !message.isVoiceMessage {
            ChatReadoutButton(controller: readout, message: message)
        }
        // As in the menu at the top; a temporary chat has nothing to share.
        if !model.isTemporaryChat {
            Button(action: share) { ReplyActionLabel(name: .share) }
                .disabled(!access.canUseAccount)
                .accessibilityLabel(L10n.text("分享"))
                .accessibilityIdentifier("reply-share")
        }
        Menu {
            Section(message.createdAt.formatted(.dateTime.weekday(.abbreviated).hour().minute().locale(L10n.locale))) {
                ForEach(moreMenuItems) { item in
                    Button(item.title, systemImage: item.symbol, role: item.role, action: item.action).disabled(!item.enabled)
                }
            }
        } label: { ReplyActionLabel(name: .more) }
        .menuOrder(.fixed)
        .accessibilityLabel(L10n.text("更多选项"))
        .accessibilityIdentifier("reply-more")
    }

    /// What has no icon of its own in the row.
    private var moreMenuItems: [MessageMenuAction] {
        var items: [MessageMenuAction] = []
        if !message.text.isEmpty { items.append(menuAction("选择文本", "text.cursor", action: beginTextSelection)) }
        items.append(menuAction("重新生成", "arrow.clockwise", enabled: canRetry && !feedbackBusy, action: retry))
        if message.status == .complete { items.append(menuAction("举报内容", "exclamationmark.bubble") { reporting = true; feedbackPresented = true }) }
        items.append(deleteMenuItem)
        return items
    }

    @ViewBuilder
    private var continueButton: some View {
        // What is there stays; the model writes on from its last word.
        if message.status == .stopped, canRetry, !feedbackBusy, model.canContinueReply(message.id) {
            Button { readout.stop(); model.continueReply(message.id) } label: {
                Text(L10n.text("继续生成")).font(.caption.weight(.medium)).foregroundStyle(CoveyColor.accentText)
                    .padding(.horizontal, 8).frame(minHeight: 32).contentShape(Rectangle())
            }
        }
    }

    private func selectVersion(_ index: Int) {
        readout.stop()
        Task { await model.selectReplyVersion(messageID: message.id, index: index) }
    }

    private func submitHelpful() {
        guard !feedbackBusy else { return }
        feedbackBusy = true
        let rating = message.feedback?.rating == 1 ? 0 : 1
        Task { @MainActor in
            defer { feedbackBusy = false }
            do {
                try await model.submitReplyFeedback(messageID: message.id, rating: rating)
                model.banner = L10n.text("反馈已提交")
            } catch {
                if !(error is CancellationError), (error as? URLError)?.code != .cancelled { model.show(error) }
            }
        }
    }

    private var reachedLengthLimit: Bool {
        message.status == .complete && ["length", "max_tokens", "max_output_tokens"].contains(message.finishReason ?? "")
    }
}

private struct MarkdownContent: View, Equatable {
    var text: String
    var subdued = false
    var anchorScope: UUID? = nil
    var reflowLayout: ChatReflowLayout? = nil
    /// The text is still being written. What arrives then comes in piece by piece, see `ReplyFade`.
    var streaming = false
    /// Set by a reply that was on screen before it had any text.
    var opening: ReplyOpening? = nil
    private let renderLanguageID = L10n.locale.identifier
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var pacer = ReplyInkPacer()

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.text == b.text && a.subdued == b.subdued && a.anchorScope == b.anchorScope && a.reflowLayout == b.reflowLayout
            && a.streaming == b.streaming && a.renderLanguageID == b.renderLanguageID
    }

    var body: some View {
        let document = MarkdownRenderCache.document(for: streaming ? MarkdownDraft.complete(text) : text)
        let blocks = document.blocks
        // With VoiceOver or reduced motion the text is shown as it arrives.
        let ink = pacer.sync(source: text, text: document, streaming: streaming, enabled: !reduceMotion && !UIAccessibility.isVoiceOverRunning,
                             opening: { opening?.take() ?? false })
        // The blocks coming in are drawn on their own, frame by frame. The ones before them are compared as a whole and left alone.
        VStack(alignment: .leading, spacing: 0) {
            MarkdownRows(blocks: blocks, count: ink.writing ? ink.done : blocks.count, subdued: subdued,
                         anchorScope: anchorScope, reflowLayout: reflowLayout).equatable()
            if let range = ink.blocks {
                // No reading anchor while it is written: the anchors of the whole conversation would be gathered again
                // with every line. It gets one, like the others, as soon as writing moves on.
                ForEach(range, id: \.self) { index in
                    MarkdownWritingBlock(pieces: pacer.pieces, frames: pacer.frames, document: document, index: index, subdued: subdued)
                        .padding(.top, Self.spacing(before: index, in: blocks))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    static func selectionText(_ text: String) -> NSAttributedString {
        let result = NSMutableAttributedString(string: "")
        let blocks = MarkdownRenderCache.blocks(for: text)
        for (index, block) in blocks.enumerated() {
            var value: String, style: UIFont.TextStyle = .body, color: UIColor = .label
            var code = false
            switch block {
            case .paragraph(let content): value = content
            case .heading(let level, let content): value = content; style = level == 1 ? .title2 : level == 2 ? .title3 : .headline
            case .list(let marker, let content): value = marker + "  " + content
            case .quote(let content): value = content; color = .secondaryLabel
            case .code(_, let content): value = content; style = .subheadline; code = true
            case .table(let table): value = table.plainText
            case .formula(let formula): value = formula.source
            case .rule: value = "—"
            }
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = code ? 3 : 6
            paragraph.paragraphSpacing = index + 1 == blocks.count ? 0 : spacing(before: index + 1, in: blocks)
            let baseFont = UIFont.preferredFont(forTextStyle: style)
            // Selected and copied, a formula is its source.
            let inline = code ? AttributedString(value) : MathMarkup.markdown(value) { AttributedString($0.source) }
            for run in inline.runs {
                var font = baseFont
                let intent = run.inlinePresentationIntent ?? []
                if code || intent.contains(.code) { font = .monospacedSystemFont(ofSize: baseFont.pointSize, weight: .regular) }
                var traits = font.fontDescriptor.symbolicTraits
                if intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
                if intent.contains(.emphasized) { traits.insert(.traitItalic) }
                if let descriptor = font.fontDescriptor.withSymbolicTraits(traits) { font = UIFont(descriptor: descriptor, size: font.pointSize) }
                var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]
                if intent.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                if let link = run.link, ["https", "http"].contains(link.scheme?.lowercased() ?? "") {
                    attributes[.link] = link; attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
                }
                result.append(NSAttributedString(string: String(inline.characters[run.range]), attributes: attributes))
            }
            if index + 1 < blocks.count { result.append(NSAttributedString(string: "\n", attributes: [.font: baseFont, .paragraphStyle: paragraph])) }
        }
        return result
    }

    fileprivate static func spacing(before index: Int, in blocks: [MarkdownBlock]) -> CGFloat {
        guard index > 0 else { return 0 }
        switch (blocks[index - 1], blocks[index]) {
        case (.list, .list): return 6
        case (.quote, .quote): return 4
        case (.heading, _): return 8
        case (_, .heading): return 22
        default: return 14
        }
    }
}

/// A block that is still coming in. It is built again with each new piece; only the opacities in it change with every frame.
private struct MarkdownWritingBlock: View {
    @ObservedObject var pieces: ReplyInkPacer.Pieces
    let frames: ReplyInkPacer.Frames
    let document: MarkdownRenderCache.Document
    let index: Int
    let subdued: Bool

    var body: some View {
        if index < document.blocks.count {
            let start = document.start(of: index)
            MarkdownBlockView(block: document.blocks[index], subdued: subdued,
                              ink: ReplyInkPlace(frames: frames, start: start, count: document.start(of: index + 1) - start)).equatable()
        }
    }
}

/// The first `count` blocks of a text, all of them finished. While a reply is written these stay equal, so nothing in here is drawn again.
private struct MarkdownRows: View, Equatable {
    let blocks: [MarkdownBlock]
    let count: Int
    let subdued: Bool
    let anchorScope: UUID?
    let reflowLayout: ChatReflowLayout?
    private let renderLanguageID = L10n.locale.identifier

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.count == b.count && a.subdued == b.subdued && a.anchorScope == b.anchorScope && a.reflowLayout == b.reflowLayout
            && a.renderLanguageID == b.renderLanguageID && a.blocks.prefix(a.count).elementsEqual(b.blocks.prefix(b.count))
    }

    var body: some View {
        // A stack of its own: compared as a whole, the rows no longer belong to the stack around them and would be centered.
        VStack(alignment: .leading, spacing: 0) {
            ForEach(layoutRows(for: blocks.prefix(count))) { row in
                if let block = row.block {
                    MarkdownBlockView(block: block, subdued: subdued).equatable()
                        .padding(.top, MarkdownContent.spacing(before: row.id, in: blocks))
                        .anchorPreference(key: ChatParagraphAnchors.self, value: .bounds) { anchor in
                            guard let anchorScope else { return [:] }
                            let id = ChatParagraphID(messageID: anchorScope, reasoning: subdued, index: row.id)
                            if let reflowLayout, id != reflowLayout.readingAnchor { return [:] }
                            return [id: anchor]
                        }
                } else {
                    Color.clear.frame(height: row.height).accessibilityHidden(true)
                }
            }
        }
    }

    private struct LayoutRow: Identifiable {
        let id: Int
        let block: MarkdownBlock?
        let height: CGFloat
    }

    private func layoutRows(for blocks: ArraySlice<MarkdownBlock>) -> [LayoutRow] {
        guard let anchorScope, let reflowLayout else {
            return blocks.enumerated().map { LayoutRow(id: $0.offset, block: $0.element, height: 0) }
        }
        var rows: [LayoutRow] = []
        var deferredStart: Int?
        var deferredHeight: CGFloat = 0
        for (index, block) in blocks.enumerated() {
            let id = ChatParagraphID(messageID: anchorScope, reasoning: subdued, index: index)
            if let height = reflowLayout.deferredHeight(for: id) {
                if deferredStart == nil { deferredStart = index }
                deferredHeight += height
            } else {
                if let start = deferredStart {
                    rows.append(LayoutRow(id: start, block: nil, height: deferredHeight))
                    deferredStart = nil; deferredHeight = 0
                }
                rows.append(LayoutRow(id: index, block: block, height: 0))
            }
        }
        if let start = deferredStart {
            rows.append(LayoutRow(id: start, block: nil, height: deferredHeight))
        }
        #if DEBUG
        if CommandLine.arguments.contains("--sidebar-layout-metrics") {
            print("CHAT_REFLOW_ROWS paragraphs=\(blocks.count) layout_rows=\(rows.count)")
        }
        #endif
        return rows
    }
}

/// One paragraph, list item, table or code block. While a reply grows only its last block changes, so the others are left alone.
private struct MarkdownBlockView: View, Equatable {
    let block: MarkdownBlock
    let subdued: Bool
    /// Set on a block that is coming in.
    let ink: ReplyInkPlace?
    private let renderLanguageID = L10n.locale.identifier

    init(block: MarkdownBlock, subdued: Bool, ink: ReplyInkPlace? = nil) { self.block = block; self.subdued = subdued; self.ink = ink }

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.block == b.block && a.subdued == b.subdued && a.ink == b.ink && a.renderLanguageID == b.renderLanguageID
    }

    // The type and color are set here and not once around all blocks: from outside, each piece of a reply would set
    // them again and have every finished paragraph checked.
    var body: some View {
        content
            .font(subdued ? .subheadline : .body)
            .foregroundStyle(subdued ? CoveyColor.stone : CoveyColor.ink)
            .lineSpacing(subdued ? 4 : 6)
            .textSelection(.disabled)
            .environment(\.openURL, Self.openLink)
    }

    private static let openLink = OpenURLAction { url in
        guard let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme) else { return .discarded }
        return .systemAction
    }

    @ViewBuilder private var content: some View {
        switch block {
        case .paragraph(let value):
            written(value, ink: ink)
                .tint(CoveyColor.accentText)
        case .heading(let level, let value):
            written(value, ink: ink, style: level == 1 ? .title2 : level == 2 ? .title3 : .headline)
                .font(level == 1 ? .title2.weight(.semibold) : level == 2 ? .title3.weight(.semibold) : .headline)
                .accessibilityAddTraits(.isHeader)
        case .list(let marker, let value):
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: marker)
                    .monospacedDigit()
                    .foregroundStyle(CoveyColor.stone)
                    .frame(minWidth: 18, alignment: .trailing)
                    .replyRowFade(ink, marker: true)
                written(value, ink: ink, inRow: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .tint(CoveyColor.accentText)
            }
        case .quote(let value):
            HStack(alignment: .top, spacing: 12) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(CoveyColor.line)
                    .frame(width: 3)
                written(value, ink: ink, quiet: true)
                    .foregroundStyle(CoveyColor.stone)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .tint(CoveyColor.accentText)
            }
            .fixedSize(horizontal: false, vertical: true)
            .replyRowFade(ink)
        case .code(let language, let value):
            if let ink { CodeBlockView(language: language, code: String(value.prefix(ink.reveal)), ink: ink).replyRowFade(ink) }
            else { CodeBlockView(language: language, code: value) }
        case .table(let table):
            ScrollView(.horizontal) {
                TableLayout(columns: table.headers.count) {
                    ForEach(Array(tableRows(table).enumerated()), id: \.offset) { index, cells in
                        ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                            written(cell.text, ink: cell.ink, inTable: true).fontWeight(index == 0 ? .semibold : .regular)
                                .padding(.horizontal, 12).padding(.vertical, 10)
                                // Every cell fills its column and the height of its row.
                                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                                .background(index == 0 ? CoveyColor.chrome : CoveyColor.paper)
                                .overlay(alignment: .bottom) { Rectangle().fill(CoveyColor.line).frame(height: 0.5) }
                                .replyRowFade(cells.first?.ink)
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).stroke(CoveyColor.line, lineWidth: 0.5).replyRowFade(ink) }
            }.accessibilityIdentifier("markdown-table")
        case .formula(let formula):
            FormulaBlock(formula: formula, style: subdued ? .subheadline : .body, color: subdued ? CoveyColor.stone : CoveyColor.ink)
                .replyRowFade(ink)
        case .rule:
            Divider().replyRowFade(ink)
        }
    }

    /// A text of the block. While it comes in it stops at the characters shown so far, and the newest are fainter.
    /// It is cut after styling, so a half-written `**` never shows as two stars.
    @ViewBuilder private func written(_ value: String, ink: ReplyInkPlace?, inRow: Bool = false, quiet: Bool = false,
                                      style: UIFont.TextStyle? = nil, inTable: Bool = false) -> some View {
        let styled = MarkdownRenderCache.inline(value)
        if styled.hasFormulas {
            FormulaText(text: styled.value, style: style ?? (subdued ? .subheadline : .body), color: subdued || quiet ? CoveyColor.stone : CoveyColor.ink,
                        ink: ink, inRow: inRow, inTable: inTable)
        } else if let ink {
            let count = min(styled.count, ink.reveal)
            ReplyFadingText(text: Text(Self.colored(count < styled.count
                ? AttributedString(styled.value[..<styled.value.characters.index(styled.value.startIndex, offsetBy: count)]) : styled.value,
                subdued || quiet ? CoveyColor.stone : CoveyColor.ink)), place: ink, inRow: inRow)
        } else {
            Text(styled.value)
        }
    }

    /// Glyphs drawn one by one do not take the color set around the text, so the text carries it itself.
    private static func colored(_ text: AttributedString, _ color: Color) -> AttributedString {
        var text = text
        var base = AttributeContainer()
        base.foregroundColor = color
        text.mergeAttributes(base, mergePolicy: .keepCurrent)
        return text
    }

    /// A table is written cell by cell. Rows that have not begun are left out.
    private func tableRows(_ table: MarkdownTable) -> [[(text: String, ink: ReplyInkPlace?)]] {
        let all = [table.headers] + table.rows
        guard let ink else { return all.map { $0.map { ($0, nil) } } }
        var place = 0
        var rows: [[(text: String, ink: ReplyInkPlace?)]] = []
        for (index, cells) in all.enumerated() {
            if place >= ink.reveal, index > 0 { break }
            rows.append(cells.map { cell in
                let count = MarkdownRenderCache.inline(cell).count
                defer { place += count }
                return (cell, ink.part(from: place, count: count))
            })
        }
        return rows
    }
}

/// A table, cell after cell and row after row. Each column is as wide as its longest text, within limits, and each row as high
/// as its highest cell is at that width. A `Grid` in a scrolling view takes the height from the text on one single line instead,
/// and a cell that wraps then runs over the rows below.
private struct TableLayout: Layout {
    let columns: Int
    /// The padding of a cell is part of its width.
    var narrowest: CGFloat = 124
    var widest: CGFloat = 324

    private func measure(_ cells: Subviews) -> (widths: [CGFloat], heights: [CGFloat]) {
        var widths = Array(repeating: narrowest, count: columns)
        for (index, cell) in cells.enumerated() {
            let width = cell.sizeThatFits(.unspecified).width.rounded(.up)
            widths[index % columns] = max(widths[index % columns], min(width, widest))
        }
        var heights = Array(repeating: CGFloat(0), count: (cells.count + columns - 1) / columns)
        for (index, cell) in cells.enumerated() {
            let height = cell.sizeThatFits(ProposedViewSize(width: widths[index % columns], height: nil)).height
            heights[index / columns] = max(heights[index / columns], height)
        }
        return (widths, heights)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let (widths, heights) = measure(subviews)
        return CGSize(width: widths.reduce(0, +), height: heights.reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (widths, heights) = measure(subviews)
        var y = bounds.minY
        for (row, height) in heights.enumerated() {
            var x = bounds.minX
            for column in 0..<columns where row * columns + column < subviews.count {
                subviews[row * columns + column].place(at: CGPoint(x: x, y: y), anchor: .topLeading,
                                                       proposal: ProposedViewSize(width: widths[column], height: height))
                x += widths[column]
            }
            y += height
        }
    }
}

private struct CodeBlockView: View {
    var language: String
    var code: String
    /// Set while this block comes in: how strong its newest pieces are.
    var ink: ReplyInkPlace? = nil
    private let renderLanguageID = L10n.locale.identifier
    @State private var copied = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(verbatim: language.isEmpty ? L10n.text("代码") : language)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(CoveyColor.stone)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                } label: {
                    Label(copied ? L10n.text("已复制") : L10n.text("复制代码"), systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.footnote)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.plain)
                .foregroundStyle(copied ? CoveyColor.accentText : CoveyColor.stone)
                .accessibilityLabel(copied ? L10n.text("代码已复制") : L10n.text("复制代码"))
                ShareLink(item: code) { Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44).contentShape(Rectangle()) }
                    .buttonStyle(.plain).accessibilityLabel(L10n.text("分享代码"))
            }
            .padding(.horizontal, 14)
            .background(CoveyColor.chrome.opacity(0.35))
            Divider()
            ScrollView(.horizontal) {
                codeText
                    .font(.system(.subheadline, design: .monospaced))
                    .foregroundStyle(CoveyColor.ink)
                    .lineSpacing(3)
                    // Both ways: beside a table coming in, the block could be given one line less and end in "…".
                    .fixedSize()
                    .textSelection(.disabled)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(CoveyColor.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .onChange(of: code) { _, _ in if copied { copied = false } }
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)) }
            catch { return }
            copied = false
        }
    }
}

private extension CodeBlockView {
    @ViewBuilder var codeText: some View {
        if let ink {
            ReplyFadingText(text: Text(verbatim: code), place: ink, wraps: false)
        } else {
            Text(verbatim: code)
        }
    }
}

private enum MarkdownBlock: Equatable {
    case paragraph(String)
    case heading(Int, String)
    case list(String, String)
    case quote(String)
    case code(String, String)
    case table(MarkdownTable)
    case formula(MathMarkup.Formula)
    case rule

    @MainActor static func parse(_ text: String) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        var fence: Character?
        var fenceLength = 0
        var language = ""
        var code: [String] = []

        func flushParagraph() {
            guard !paragraph.isEmpty else { return }
            let text = paragraph.joined(separator: "\n")
            if let table = MarkdownTable.parse(text) { blocks.append(.table(table)) }
            else { blocks.append(.paragraph(text)) }
            paragraph.removeAll(keepingCapacity: true)
        }

        let mayHaveFormulas = MathMarkup.mayContain(text)
        var lines = text.components(separatedBy: "\n")[...]
        while var line = lines.popFirst() {
            var trimmed = line.trimmingCharacters(in: .whitespaces)
            if let marker = fence {
                let prefix = trimmed.prefix { $0 == marker }
                if prefix.count >= fenceLength && trimmed.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces).isEmpty {
                    blocks.append(.code(language, code.joined(separator: "\n")))
                    code.removeAll(keepingCapacity: true)
                    fence = nil
                } else {
                    code.append(line)
                }
                continue
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~"), let marker = trimmed.first {
                flushParagraph()
                fence = marker
                fenceLength = trimmed.prefix { $0 == marker }.count
                language = String(trimmed.dropFirst(fenceLength).trimmingCharacters(in: .whitespaces).prefix(40))
                continue
            }
            var formula: MathMarkup.Formula?
            if mayHaveFormulas, !trimmed.hasPrefix("|"), let found = MathMarkup.block(in: line, following: lines) {
                lines = lines.dropFirst(found.following)
                if !found.after.isEmpty { lines = [found.after] + lines }
                formula = found.formula; line = found.line; trimmed = line.trimmingCharacters(in: .whitespaces)
            }
            defer { if let formula { flushParagraph(); blocks.append(formula.block) } }
            if trimmed.isEmpty {
                flushParagraph()
                continue
            }
            let hashes = trimmed.prefix { $0 == "#" }.count
            if (1...6).contains(hashes), trimmed.dropFirst(hashes).first == " " {
                flushParagraph()
                blocks.append(.heading(hashes, String(trimmed.dropFirst(hashes + 1))))
            } else if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                flushParagraph()
                blocks.append(.rule)
            } else if trimmed.hasPrefix(">") {
                flushParagraph()
                blocks.append(.quote(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces)))
            } else if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ") {
                flushParagraph()
                blocks.append(.list("•", String(trimmed.dropFirst(2))))
            } else {
                let digits = trimmed.prefix { $0.isNumber }.count
                let remainder = trimmed.dropFirst(digits)
                if (1...9).contains(digits),
                   remainder.hasPrefix(". ") || remainder.hasPrefix(") ") {
                    flushParagraph()
                    blocks.append(.list(String(trimmed.prefix(digits + 1)), String(trimmed.dropFirst(digits + 2))))
                } else {
                    paragraph.append(line)
                }
            }
        }
        flushParagraph()
        if fence != nil { blocks.append(.code(language, code.joined(separator: "\n"))) }
        if blocks.isEmpty && !text.isEmpty { blocks.append(.paragraph(text)) }
        return blocks
    }
}

private extension MathMarkup.Formula {
    /// One that cannot be typeset is shown as it was written.
    @MainActor var block: MarkdownBlock { TypesetFormula.of(self) == nil ? .paragraph(source) : .formula(self) }
}

/// The end of a reply often stops in the middle of a mark. It is read as if the mark were finished, so that no star, bracket
/// or bar shows for a moment and then goes away. Only used while a reply is written; the finished text is read as it is.
enum MarkdownDraft {
    static func complete(_ text: String) -> String {
        guard let formula = MathMarkup.pending(text) else { return completeMarks(text) }
        return completeMarks(String(text[..<formula]))
    }

    private static func completeMarks(_ text: String) -> String {
        var start = text.utf8.lastIndex(of: 10).map { text.index(after: $0) } ?? text.startIndex
        let line = text[start...], trimmed = line.trimmingCharacters(in: .whitespaces)
        let ticks = trimmed.prefix { $0 == "`" || $0 == "~" }
        // A fence that is being typed, to open or to close a code block.
        if !ticks.isEmpty, ticks.count == trimmed.count, ticks.count < 3 { return withoutLastBreak(text[..<start]) }
        // The line break before a closing fence is not part of the code. Shown, it would be an empty line that goes away again.
        if insideFence(text[..<start]) { return ticks.count >= 3 ? text : withoutLastBreak(text[...]) }
        if ticks.count >= 3 { return text }
        // A mark at the start of a line with nothing after it yet: "-", "##", "1.", ">", also with bold or code just opened: "- **".
        if !trimmed.isEmpty, trimmed.count <= 10 {
            var bare = Substring(trimmed)
            while let last = bare.last, "*_~` ".contains(last) { bare.removeLast() }
            let number = bare.prefix { $0.isNumber }, rest = bare.dropFirst(number.count)
            if bare.isEmpty || ["-", "+", ">"].contains(String(bare)) || bare.allSatisfy({ $0 == "#" })
                || (1...3).contains(number.count) && ["", ".", ")"].contains(String(rest)) { return String(text[..<start]) }
        }
        if trimmed.hasPrefix("|") {
            // Without its second line a table cannot be told from text, and a row counts once it is complete.
            let above = text[..<start].split(separator: "\n", omittingEmptySubsequences: false).dropLast().suffix(2)
            let begun = above.last?.trimmingCharacters(in: .whitespaces).hasPrefix("|") == true
            if !begun { return String(text[..<start]) }
            if above.count < 2 || above.first?.trimmingCharacters(in: .whitespaces).hasPrefix("|") != true,
               trimmed.allSatisfy({ "|-: ".contains($0) }), !trimmed.hasSuffix("|") || trimmed.count < 5 {
                start = text[..<start].dropLast().utf8.lastIndex(of: 10).map { text.index(after: $0) } ?? text.startIndex
                return String(text[..<start])
            }
            if !trimmed.hasSuffix("|") || trimmed.count < 2 { return String(text[..<start]) }
            return text
        }
        if trimmed.isEmpty, let above = text[..<start].split(separator: "\n", omittingEmptySubsequences: false).dropLast().last,
           above.trimmingCharacters(in: .whitespaces).hasPrefix("|"), line.isEmpty, text.hasSuffix("|\n"), !text.hasSuffix("\n\n") {
            let head = text[..<start].dropLast(), before = head.utf8.lastIndex(of: 10).map { text.index(after: $0) } ?? text.startIndex
            let previous = text[..<before].split(separator: "\n", omittingEmptySubsequences: false).dropLast().last
            // The heading row alone.
            if previous?.trimmingCharacters(in: .whitespaces).hasPrefix("|") != true { return String(text[..<before]) }
        }
        // Stars and brackets in a formula are not marks.
        let shielded = MathMarkup.shield(String(line))
        return String(text[..<start]) + MathMarkup.restore(closed(shielded.text), shielded.formulas)
    }

    private static func withoutLastBreak(_ text: Substring) -> String { String(text.last == "\n" ? text.dropLast() : text) }

    private static func insideFence(_ text: Substring) -> Bool {
        guard text.contains("```") || text.contains("~~~") else { return false }
        var fence: Character?, length = 0
        for line in text.split(separator: "\n") {
            let line = line.drop { $0 == " " || $0 == "\t" }
            guard let first = line.first, first == "`" || first == "~" else { continue }
            let count = line.prefix { $0 == first }.count
            if let open = fence {
                if first == open, count >= length, line.dropFirst(count).allSatisfy(\.isWhitespace) { fence = nil }
            } else if count >= 3 { fence = first; length = count }
        }
        return fence != nil
    }

    /// Closes bold, code and strikethrough, and shows a link as its title until its address is complete.
    private static func closed(_ line: String) -> String {
        var line = line
        if let bracket = line.lastIndex(of: "[") {
            let rest = line[line.index(after: bracket)...]
            if let end = rest.firstIndex(of: "]") {
                let after = rest[rest.index(after: end)...]
                if after.hasPrefix("("), !after.contains(")") { line = line[..<bracket] + String(rest[..<end]) }
            } else { line = line[..<bracket] + String(rest) }
        }
        if line.filter({ $0 == "`" }).count % 2 == 1 {
            return line.hasSuffix("`") ? String(line.dropLast()) : line + "`"
        }
        // A star that may be the first of two.
        let list = line.drop { $0 == " " }.hasPrefix("* ")
        for mark in ["**", "~~"] {
            let parts = line.components(separatedBy: mark)
            if parts.count % 2 == 0 {
                if parts.last?.trimmingCharacters(in: .whitespaces).isEmpty == true {
                    line = parts.dropLast().joined(separator: mark)
                } else {
                    // "**bold*": the second closing star is on its way.
                    if line.hasSuffix(mark.prefix(1)) { line.removeLast() }
                    var tail = ""
                    while line.last == " " { tail.append(line.removeLast()) }
                    line += mark + tail
                }
            } else if line.hasSuffix(mark.prefix(1)), !line.hasSuffix(mark), !(list && line.count < 3) { line.removeLast() }
        }
        return line
    }
}

@MainActor
private enum MarkdownRenderCache {
    /// The blocks of a text. Their lengths are only counted for a reply that is being written.
    @MainActor final class Document: NSObject, ReplyInkText {
        let blocks: [MarkdownBlock]
        init(_ blocks: [MarkdownBlock]) { self.blocks = blocks }

        /// Where each block ends, in characters as they are shown. Every block counts as at least one.
        private lazy var ends: [Int] = {
            var total = 0
            return blocks.map { block in
                switch block {
                case .paragraph(let value), .heading(_, let value), .list(_, let value), .quote(let value):
                    total += max(1, MarkdownRenderCache.inline(value).count)
                case .code(_, let value): total += max(1, value.count)
                case .table(let table):
                    total += max(1, ([table.headers] + table.rows).joined().reduce(0) { $0 + MarkdownRenderCache.inline($1).count })
                case .formula, .rule: total += 1
                }
                return total
            }
        }()

        var length: Int { ends.last ?? 0 }

        func start(of index: Int) -> Int { index > 0 && index <= ends.count ? ends[index - 1] : 0 }

        func wordEnd(_ shown: Int) -> Int {
            guard let place = locate(shown) else { return shown }
            let text: String
            switch blocks[place.index] {
            case .paragraph(let value), .heading(_, let value), .list(_, let value), .quote(let value):
                text = String(MarkdownRenderCache.inline(value).value.characters)
            case .code(_, let value): text = value
            case .table, .formula, .rule: return shown
            }
            func joins(_ character: Character) -> Bool { character.isASCII && (character.isLetter || character.isNumber) }
            let index = text.index(text.startIndex, offsetBy: place.reveal, limitedBy: text.endIndex) ?? text.endIndex
            guard index > text.startIndex, index < text.endIndex, joins(text[text.index(before: index)]) else { return shown }
            return shown + text[index...].prefix(24).prefix(while: joins).count
        }

        /// The block that holds the last of `shown` characters, and how many of its own characters that leaves it.
        func locate(_ shown: Int) -> (index: Int, reveal: Int)? {
            guard shown > 0, !ends.isEmpty else { return nil }
            var low = 0, high = ends.count - 1
            while low < high {
                let middle = (low + high) / 2
                if ends[middle] >= shown { high = middle } else { low = middle + 1 }
            }
            return (low, min(shown, ends[low]) - (low > 0 ? ends[low - 1] : 0))
        }
    }
    final class Inline: NSObject {
        let value: AttributedString
        let count: Int
        let hasFormulas: Bool
        init(_ value: AttributedString) {
            self.value = value; count = value.characters.count
            hasFormulas = value.runs.contains { $0[MathFormulaAttribute.self] != nil }
        }
    }
    private static let parsed: NSCache<NSString, Document> = {
        let cache = NSCache<NSString, Document>(); cache.countLimit = 32; cache.totalCostLimit = 2 * 1024 * 1024; return cache
    }()
    private static let styled: NSCache<NSString, Inline> = {
        let cache = NSCache<NSString, Inline>(); cache.countLimit = 1024; cache.totalCostLimit = 4 * 1024 * 1024; return cache
    }()
    static func document(for text: String) -> Document {
        let key = text as NSString
        if let cached = parsed.object(forKey: key) { return cached }
        let value = Document(MarkdownBlock.parse(text))
        parsed.setObject(value, forKey: key, cost: text.utf8.count)
        return value
    }
    static func blocks(for text: String) -> [MarkdownBlock] { document(for: text).blocks }
    /// Inline Markdown with the app's code and link styles.
    static func inline(_ text: String) -> Inline {
        let key = text as NSString
        if let cached = styled.object(forKey: key) { return cached }
        var result = MathMarkup.markdown(text) { formula in
            guard TypesetFormula.of(formula) != nil else { return AttributedString(formula.source) }
            var place = AttributedString("\u{FFFC}")
            place[MathFormulaAttribute.self] = formula
            return place
        }
        for run in result.runs {
            if run.inlinePresentationIntent?.contains(.code) == true {
                result[run.range].font = Font.system(.callout, design: .monospaced)
                result[run.range].backgroundColor = CoveyColor.card
            }
            if run.link != nil {
                result[run.range].foregroundColor = CoveyColor.accentText
                result[run.range].underlineStyle = Text.LineStyle(pattern: .solid, color: CoveyColor.accentText)
            }
        }
        let value = Inline(result); styled.setObject(value, forKey: key, cost: text.utf8.count * 2)
        return value
    }
    static func clear() { parsed.removeAllObjects(); styled.removeAllObjects(); TypesetFormula.clear() }
}

/// The page around the chat is rebuilt with every frame of the drawer. The chat is drawn again only when one of these
/// changes, or something it observes itself.
extension ChatView: Equatable {
    nonisolated static func == (a: Self, b: Self) -> Bool {
        // Assistive technologies learn where a control has moved to only from an update, so with one running none is skipped.
        !a.isAssisted && !b.isAssisted && (a.onToggleHistory == nil) == (b.onToggleHistory == nil) && (a.onBack == nil) == (b.onBack == nil)
            && a.usesOverlayHistory == b.usesOverlayHistory && a.showsHistoryToggle == b.showsHistoryToggle
            && a.historyToggleLabel == b.historyToggleLabel && a.sidebarInteractionActive == b.sidebarInteractionActive
            && a.interactionAllowed == b.interactionAllowed && a.headerClearance == b.headerClearance
            && a.contentClearance == b.contentClearance && a.topSystemInset == b.topSystemInset
            && a.messageLayoutWidth == b.messageLayoutWidth && a.layoutTransitionActive == b.layoutTransitionActive
            && a.restingBottomInset == b.restingBottomInset && a.layout == b.layout && a.scrollController === b.scrollController
    }
}

private extension View {
    func erasedChatView() -> AnyView { AnyView(self) }
}
