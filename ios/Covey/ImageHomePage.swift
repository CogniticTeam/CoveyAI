import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A picture chosen for the next request. The file is this page's own copy.
struct ImageDraftPicture: Identifiable, Equatable {
    let id = UUID()
    let file: URL
    let thumbnail: UIImage
    static func == (a: Self, b: Self) -> Bool { a.id == b.id }
}

/// Start of a picture: ready-made requests, and a field to describe one.
struct ImageHomePage: View {
    var topInset: CGFloat
    var bottomInset: CGFloat
    var overhang: CGFloat = 0
    var headerClearance = AppHeaderClearance()
    var showsHistoryToggle = true
    /// Off while a conversation covers the page, or another tab is on show.
    var isShowing = true
    /// The drawer is being pulled out by a finger.
    var sidebarInteractionActive = false
    var onToggleHistory: () -> Void
    /// The job has started and its conversation is open.
    var onStarted: () -> Void

    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sideRail) private var rail
    @Environment(\.mobileRecorderFactory) private var recorderFactory
    @StateObject private var voice = MobileVoiceController()
    @State private var category: String?
    @State private var template: ImageTemplate?
    @State private var focus = ChatTextFocus(focused: false)
    @State private var keyboard = false
    @State private var restoresKeyboard = false
    @State private var pictures: [ImageDraftPicture] = []
    @State private var aspect: ImageAspect?
    @State private var resolution: String?
    @State private var picking: ImagePictureSource?
    @State private var submitting = false
    @State private var fieldWidth: CGFloat = 0
    @State private var hints = ComposerHints()
    @State private var showsHint = true
    @State private var editing = false
    @State private var asking = false
    @Environment(\.scenePhase) private var scenePhase

    private var models: [ImageModelInfo] { model.imageModels }
    private var option: ImageModelInfo? { model.selectedImageModel }
    /// Without the narrow spaces the pinyin keyboard puts between syllables until they are chosen.
    private var prompt: String { model.imageDraft.replacingOccurrences(of: "\u{2006}", with: "").trimmingCharacters(in: .whitespacesAndNewlines) }
    private var dictating: Bool { voice.phase != .idle }

    var body: some View {
        HomePageFrame(topInset: topInset, bottomInset: keyboard ? 12 : bottomInset, overhang: overhang, headerClearance: headerClearance,
                      showsHistoryToggle: showsHistoryToggle, onToggleHistory: { setFocus(false); onToggleHistory() }) {
            if !models.isEmpty { modelMenu }
        } content: {
            VStack(alignment: .leading, spacing: 26) {
                if model.imageServiceState == .closed || model.imageServiceState == .unreachable { serviceNotice }
                categories
                ImageTemplateGrid(templates: model.imageTemplates.templates.filter { category == nil || $0.category == category }, keyboard: keyboard, isShowing: isShowing, open: open)
                    .equatable()
                if model.imageTemplates.templates.contains(where: { ImageIdeas.isOwn($0.thumb) }) {
                    // Our own samples carry no mark, so the page says in words what they are.
                    Text(L10n.text("示例图片由 AI 生成")).font(.caption).foregroundStyle(CoveyColor.stone)
                        .frame(maxWidth: .infinity).padding(.top, -6)
                        .accessibilityIdentifier("image-ideas-note")
                }
            }
            .padding(.top, 7)
        } bottom: {
            composer
        }
        .overlay(alignment: .top) { title }
        .modifier(KeyboardCoverage(covered: $keyboard, isActive: isShowing))
        .modifier(ImagePicturePicker(source: $picking, limit: remainingPictures) { pictures += $0 })
        .sheet(item: $template, onDismiss: {
            if restoresKeyboard { restoresKeyboard = false; setFocus(true) }
        }) { item in
            ImageTemplatePanel(template: item, use: { use(item) }, send: { picture in
                await sendTemplate(item, picture)
            })
            .environmentObject(model)
        }
        .onAppear { configureVoice() }
        .changesHints($hints, shown: $showsHint, while: changesHints, fits: fits)
        .task(id: model.owner + L10n.language.localeIdentifier + String(isShowing)) { if isShowing { await model.refreshImageTemplates() } }
        .task(id: model.owner + String(isShowing)) { if isShowing, model.imageServiceState != .ready { await model.refreshImageCapabilities() } }
        // The page stays built behind the other tabs, so leaving it ends what only belongs to a page on show.
        .onChange(of: isShowing) { _, shown in if !shown { setFocus(false); voice.cancel(model: model, leaveMode: true) } }
        .onChange(of: model.speechInputProvider) { _, _ in voice.cancel(model: model, leaveMode: true); configureVoice() }
        .onChange(of: model.voiceRequestID) { _, id in voice.synchronize(requestID: id) }
        .onChange(of: sidebarInteractionActive) { _, active in if active, isShowing { setFocus(false) } }
        .onChange(of: model.owner) { _, _ in clearPictures(); template = nil }
        .onDisappear { voice.cancel(model: model, leaveMode: true) }
    }

    /// Stands above the ideas, which can be read without the service.
    private var serviceNotice: some View {
        HStack(spacing: 12) {
            Text(model.imageServiceState == .closed ? L10n.text("图片生成暂未开放") : L10n.text("无法连接到 Covey 服务"))
                .font(.subheadline).foregroundStyle(CoveyColor.stone)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                CoveyHaptics.tap()
                asking = true
                Task { await model.refreshImageCapabilities(); asking = false }
            } label: {
                Text(L10n.text("重试")).font(.subheadline.weight(.medium)).foregroundStyle(CoveyColor.ink)
                    .opacity(asking ? 0 : 1)
                    .overlay { if asking { ProgressView().controlSize(.small) } }
                    .padding(.horizontal, 16).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(asking)
            .accessibilityIdentifier("image-service-retry")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("image-service-notice")
    }

    private var title: some View {
        Text(L10n.text("图像")).font(.body.weight(.semibold)).foregroundStyle(CoveyColor.ink)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityAddTraits(.isHeader)
            .frame(height: CoveyLayout.controlSize(rail))
            .padding(.top, rail == nil ? topInset + CoveyLayout.headerTopInset(systemInset: topInset) : AppSideRail.margin)
            .allowsHitTesting(false)
    }

    private var categories: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                chip(L10n.text("全部"), nil)
                ForEach(model.imageTemplates.categories) { chip($0.title, $0.id) }
            }
        }
        .scrollClipDisabled()
    }

    private func chip(_ name: String, _ value: String?) -> some View {
        let selected = category == value
        return Button {
            CoveyHaptics.selection()
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { category = value }
        } label: {
            Text(name).font(.body.weight(.medium))
                .foregroundStyle(selected ? CoveyColor.ink : CoveyColor.inputHint)
                .padding(.horizontal, 16).frame(minHeight: 44)
                .background(selected ? CoveyColor.card : .clear, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("image-category-" + (value ?? "all"))
    }

    private var modelMenu: some View {
        Menu {
            Section(L10n.text("图像模型")) {
                ForEach(models) { item in
                    Button {
                        model.chooseImageModel(item.id)
                        if item.allowed { dropUnsupported() }
                    } label: {
                        Text(item.name)
                        if let tagline = item.tagline { Text(tagline) }
                        if !item.allowed { Image(systemName: "lock") } else if item.id == option?.id { Image(systemName: "checkmark") }
                    }
                }
            }
            if let aspects = option?.aspects, !aspects.isEmpty {
                Picker(selection: $aspect) {
                    Text(L10n.text("自动")).tag(ImageAspect?.none)
                    ForEach(aspects, id: \.self) { Text($0.label).tag(Optional($0)) }
                } label: { Label(L10n.text("宽高比"), systemImage: "aspectratio") }
                .pickerStyle(.menu)
            }
            if let sizes = option?.resolutions, sizes.count > 1 {
                Picker(selection: Binding(get: { resolution ?? sizes.first(where: \.isDefault)?.id }, set: { resolution = $0 })) {
                    ForEach(sizes) { size in Text(sizeLabel(size, among: sizes)).tag(Optional(size.id)) }
                } label: { Label(L10n.text("清晰度"), systemImage: "square.resize") }
                .pickerStyle(.menu)
            }
        } label: {
            if rail == nil {
                HStack(spacing: 5) {
                    Text(option?.shortName ?? "").font(.subheadline.weight(.medium))
                    Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(CoveyColor.stone)
                }
                .lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .padding(.horizontal, 16).frame(height: CoveyLayout.headerControlSize)
                .contentShape(Capsule())
                .glassEffect(.regular.interactive(), in: Capsule())
            } else {
                CoveyGlyph(name: .options)
                    .frame(width: CoveyLayout.controlSize(rail), height: CoveyLayout.controlSize(rail))
                    .contentShape(Circle())
                    .glassEffect(.regular.interactive(), in: Circle())
            }
        }
        .foregroundStyle(CoveyColor.ink)
        .simultaneousGesture(TapGesture().onEnded { CoveyHaptics.tap() })
        .accessibilityLabel(L10n.text("图像模型"))
        .accessibilityValue([option?.name, aspect?.label].compactMap { $0 }.joined(separator: "，"))
        .accessibilityIdentifier("image-model")
    }

    /// Says so when a size uses more of the allowance than the usual one.
    private func sizeLabel(_ size: ImageModelInfo.Resolution, among sizes: [ImageModelInfo.Resolution]) -> String {
        guard let usual = sizes.first(where: \.isDefault)?.usage?.multiple, usual > 0, let own = size.usage?.multiple, own > usual else { return size.id }
        return L10n.text("\(size.id)（用量 \((own / usual).formatted(.number.precision(.fractionLength(0...1)).locale(L10n.locale))) 倍）")
    }

    // MARK: Field

    private var composer: some View {
        let hasText = !model.imageDraft.isEmpty
        let sends = !prompt.isEmpty
        return VStack(spacing: 0) {
            if !pictures.isEmpty { pictureStrip }
            ComposerControlsLayout(expansion: tall ? 1 : 0, showsPrimaryAction: sends || submitting, hintWidth: hasText || keyboard ? nil : hintWidth) {
                attachButton
                    .modifier(GivesWayToDictation(hidden: dictating))
                    .layoutValue(key: ComposerSlot.self, value: .leading)
                ChatTextInput(text: $model.imageDraft, placeholder: hint, showsPlaceholder: showsHint, focus: focus,
                              isEnabled: model.canUseAccount && !submitting && !model.isVoiceBusy,
                              maximumLines: keyboard ? 5 : 1, send: sendDraft, allowsVoiceHold: false, focusChanged: { editing = $0 })
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(GivesWayToDictation(hidden: dictating))
                    .layoutValue(key: ComposerSlot.self, value: .editor)
                Group {
                    Button {
                        voice.begin(model: model, fromEditor: true, sendWhenReady: false, target: .image) { setFocus(false) }
                    } label: {
                        CoveyGlyph(name: .microphone).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!model.canBeginVoiceInput || submitting)
                    .accessibilityLabel(L10n.text("语音转文字"))
                    .accessibilityIdentifier("image-dictation")
                }
                .frame(width: 44, height: 44)
                .modifier(GivesWayToDictation(hidden: dictating))
                .layoutValue(key: ComposerSlot.self, value: .dictation)
                if sends || submitting {
                    Button(action: sendDraft) {
                        ZStack {
                            Circle().fill(CoveyColor.action)
                            if submitting { ProgressView().controlSize(.small).tint(.white) } else { CoveyGlyph(name: .arrowUp) }
                        }
                        .foregroundStyle(.white).frame(width: 32, height: 32).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(submitting)
                    .accessibilityLabel(L10n.text("生成图片")).accessibilityIdentifier("image-send")
                    .modifier(HiddenWhile(hidden: dictating))
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.6).combined(with: .opacity))
                    .layoutValue(key: ComposerSlot.self, value: .action)
                }
            }
            .overlay {
                ZStack { if dictating { dictationControls.transition(DictationTransition()) } }
                    .animation(GivesWayToDictation.motion(reduceMotion), value: dictating)
            }
        }
        .animation(reduceMotion ? nil : .spring(duration: 0.28, bounce: 0.05), value: sends)
        .animation(reduceMotion ? nil : .spring(duration: 0.38, bounce: 0.06), value: dictating)
        .animation(reduceMotion ? nil : .spring(duration: 0.38, bounce: 0.06), value: pictures)
        .animation(reduceMotion ? nil : .spring(duration: 0.28, bounce: 0.05), value: tall)
        .modifier(ComposerSurface(expanded: tall))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { fieldWidth = $0; if !fits(hint) { hints.advance(fits: fits) } }
        .background(KeyboardDismissExclusion())
        .background { Color.clear.contentShape(Rectangle()).onTapGesture { if !dictating { setFocus(true) } }.accessibilityHidden(true) }
        .frame(maxWidth: CoveyLayout.composerWidth)
        .padding(.horizontal, keyboard ? CoveyLayout.expandedComposerInset : CoveyLayout.composerInset)
        .frame(maxWidth: .infinity)
        .background(alignment: .top) {
            // Cards fade out before the tab bar instead of running into its icons.
            LinearGradient(stops: [.init(color: CoveyColor.chatCanvas.opacity(0), location: 0), .init(color: CoveyColor.chatCanvas.opacity(0.82), location: 0.3),
                                   .init(color: CoveyColor.chatCanvas.opacity(0.95), location: 0.55),
                                   .init(color: CoveyColor.chatCanvas, location: 1)], startPoint: .top, endPoint: .bottom)
                .frame(height: 190).offset(y: -40)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("image-composer")
    }

    /// Text of more than one line stands above the controls, as in the chat.
    private var tall: Bool {
        guard keyboard, !dictating, fieldWidth > 0 else { return false }
        if model.imageDraft.contains(where: \.isNewline) { return true }
        return (model.imageDraft as NSString).size(withAttributes: [.font: UIFont.preferredFont(forTextStyle: .body)]).width > fieldWidth - 146
    }

    private var hint: String { hints.text }
    private var hintWidth: CGFloat { width(of: hint) }
    private func width(of line: String) -> CGFloat {
        ceil((line as NSString).size(withAttributes: [.font: UIFont.preferredFont(forTextStyle: .body)]).width) + 2
    }
    /// Between the paperclip and the microphone.
    private func fits(_ line: String) -> Bool { fieldWidth <= 0 || width(of: line) <= fieldWidth - 96 }
    /// Once someone starts on a picture, the line stays as it is.
    private var changesHints: Bool {
        isShowing && scenePhase == .active && !keyboard && !editing && model.imageDraft.isEmpty && pictures.isEmpty && !dictating && !submitting && template == nil
    }
    private var remainingPictures: Int { max(0, (option?.maxInputImages ?? 0) - pictures.count) }

    @ViewBuilder private var attachButton: some View {
        if (option?.maxInputImages ?? 0) > 0 {
            Menu {
                ForEach(ImagePictureSource.allCases) { source in
                    Button(source.title, systemImage: source.symbol) { CoveyHaptics.tap(); picking = source }
                }
                .disabled(remainingPictures == 0)
            } label: {
                CoveyGlyph(name: .attach).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(submitting)
            .accessibilityLabel(L10n.text("添加参考图片")).accessibilityIdentifier("image-attach")
        } else { Color.clear.frame(width: 44, height: 44) }
    }

    private var pictureStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(pictures) { picture in
                    Image(uiImage: picture.thumbnail).resizable().scaledToFill()
                        .frame(width: 60, height: 60).clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .accessibilityLabel(L10n.text("参考图片"))
                        .overlay(alignment: .topTrailing) {
                            Button { CoveyHaptics.tap(); remove(picture) } label: {
                                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                                    .frame(width: 20, height: 20).background(.black.opacity(0.6), in: Circle())
                                    .padding(4).frame(width: 44, height: 44, alignment: .topTrailing).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).accessibilityLabel(L10n.text("移除图片"))
                        }
                }
            }
            .padding(.horizontal, 12).padding(.top, 12)
        }
    }

    private var dictationControls: some View {
        HStack(spacing: 1) {
            roundButton(.close, L10n.text("取消"), "image-cancel-dictation") { voice.cancel(model: model) }
            DictationMeter(meter: voice.meter, listening: voice.isCapturing)
                .frame(maxWidth: .infinity).padding(.leading, 8).padding(.trailing, 6)
            if voice.isCapturing {
                roundButton(.check, L10n.text("完成听写"), "image-finish-dictation") { voice.release(model: model, sendWhenReady: false) }
            } else {
                ComposerSpinner().frame(width: 44, height: 44).accessibilityLabel(L10n.text("正在处理…"))
            }
        }
        .padding(.horizontal, 1)
    }

    private func roundButton(_ glyph: CoveyGlyph.Name, _ label: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            CoveyGlyph(name: glyph).frame(width: 32, height: 32).background(CoveyColor.selection, in: Circle())
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel(label).accessibilityIdentifier(id)
    }

    // MARK: Actions

    private func setFocus(_ focused: Bool) { focus = ChatTextFocus(focused: focused) }

    private func configureVoice() {
        if model.speechInputProvider == .onDevice {
            let locale = model.speechLocale
            voice.configure(MobileRecorderFactory(make: { NativeSpeechRecorder(locale: locale) }), replace: true)
        } else { voice.configure(recorderFactory, replace: true) }
    }

    private func open(_ item: ImageTemplate) {
        CoveyHaptics.tap()
        restoresKeyboard = keyboard
        setFocus(false)
        template = item
    }

    /// Puts the request in the field, where it can still be changed.
    private func use(_ item: ImageTemplate) {
        model.imageDraft = item.prompt
        if let wanted = item.aspect, option?.aspects.contains(wanted) == true { aspect = wanted }
        restoresKeyboard = true
        template = nil
    }

    private func sendDraft() {
        guard !prompt.isEmpty, !submitting else { return }
        CoveyHaptics.tap()
        let text = prompt, chosen = pictures
        Task {
            guard await send(prompt: text, aspect: aspect, pictures: chosen) else { return }
            // Text typed while the job was being accepted stays.
            if prompt == text { model.imageDraft = "" }
            pictures.removeAll { chosen.contains($0) }
        }
    }

    /// The panel closes first: a question about sharing data can only be asked on the page itself.
    private func sendTemplate(_ item: ImageTemplate, _ picture: ImageDraftPicture) async -> Bool {
        restoresKeyboard = false
        template = nil
        try? await Task.sleep(for: .milliseconds(400))
        if await send(prompt: item.prompt, aspect: item.aspect, pictures: [picture], changesPicture: true) { return true }
        // Nothing started, so the choice is kept where it can be sent again.
        if prompt.isEmpty { model.imageDraft = item.prompt }
        if remainingPictures > 0 { pictures.append(picture) }
        return false
    }

    @discardableResult
    private func send(prompt: String, aspect: ImageAspect?, pictures: [ImageDraftPicture], changesPicture: Bool = false) async -> Bool {
        guard !submitting else { return false }
        submitting = true
        defer { submitting = false }
        // Without a model nothing is sent: the attempt asks the service again, or says why it cannot be reached.
        let accepted = await model.submitImage(ImageSubmission(prompt: prompt, modelID: option?.id,
            aspect: aspect.flatMap { option?.aspects.contains($0) == true ? $0 : nil }, resolution: resolution,
            pictures: pictures.map(\.file), changesPicture: changesPicture), inNewConversation: true)
        if accepted {
            let typing = keyboard
            restoresKeyboard = false; setFocus(false); template = nil
            // As in the reference, the keyboard is nearly gone before the conversation slides in.
            if typing { try? await Task.sleep(for: .milliseconds(260)) }
            for picture in pictures { try? FileManager.default.removeItem(at: picture.file.deletingLastPathComponent()) }
            onStarted()
        }
        return accepted
    }

    private func dropUnsupported() {
        CoveyHaptics.selection()
        resolution = nil
        guard let option else { return }
        if let aspect, !option.aspects.contains(aspect) { self.aspect = nil }
        while pictures.count > option.maxInputImages { remove(pictures[pictures.count - 1]) }
    }

    private func remove(_ picture: ImageDraftPicture) {
        pictures.removeAll { $0.id == picture.id }
        try? FileManager.default.removeItem(at: picture.file.deletingLastPathComponent())
    }

    private func clearPictures() { for picture in pictures { remove(picture) } }
}

private struct HiddenWhile: ViewModifier {
    let hidden: Bool
    func body(content: Content) -> some View {
        content.opacity(hidden ? 0 : 1).allowsHitTesting(!hidden).accessibilityHidden(hidden)
    }
}

/// Tells whether the keyboard covers the page, moving at the keyboard's own pace.
private struct KeyboardCoverage: ViewModifier {
    @Binding var covered: Bool
    /// The keyboard of another page is of no concern to this one.
    let isActive: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { set(true, $0) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { set(false, $0) }
    }

    private func set(_ value: Bool, _ notification: Notification) {
        guard notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false, covered != value, isActive || !value else { return }
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        withAnimation(reduceMotion ? nil : KeyboardMotion.animation(for: notification, in: window)) { covered = value }
    }
}

// MARK: - Templates

/// A template's sample picture. A plain field stands in its place until it is here, then it fades in.
private struct ImageTemplateArtwork: View {
    let address: String?
    let pixels: Int
    /// A sample from the service carries a mark at its lower edge: the card keeps that edge, the wide panel shows the
    /// middle and writes the mark itself. Our own samples have none and show their middle.
    var alignment = Alignment.bottom
    /// Off while the page waits behind another one: nothing is fetched for a page nobody has opened.
    var loads = true
    @Binding var shown: Bool
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var picture: UIImage?

    var body: some View {
        CoveyColor.card
            // A sample still being read is a placeholder; a card without a sample stays plain.
            .overlay { if loads, address != nil, picture == nil { Skeleton(radius: 0, waits: true) } }
            .overlay {
                if let picture {
                    GeometryReader { geometry in
                        Image(uiImage: picture).resizable().scaledToFill()
                            .frame(width: geometry.size.width, height: geometry.size.height, alignment: alignment)
                    }
                    .transition(.opacity)
                }
            }
            .clipped()
            .task(id: loads || picture != nil ? address : nil) {
                guard loads || picture != nil else { return }
                guard let address else { picture = nil; shown = false; return }
                if let ready = ImageThumbnails.shared.cached(address, pixels: pixels) { picture = ready; shown = true; return }
                // The template works without its sample, so a failure needs no message; the next visit tries again.
                guard let loaded = try? await ImageThumbnails.shared.image(address, pixels: pixels, load: { try await model.templateSample(address) }) else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { picture = loaded; shown = true }
            }
            .accessibilityHidden(true)
    }
}

/// The cards alone, so typing on this page or a reply behind it does not draw them again.
private struct ImageTemplateGrid: View, Equatable {
    let templates: [ImageTemplate]
    /// Opening a card remembers whether the keyboard was up.
    let keyboard: Bool
    let isShowing: Bool
    let open: (ImageTemplate) -> Void
    @State private var visited = false

    nonisolated static func == (a: Self, b: Self) -> Bool { a.templates == b.templates && a.keyboard == b.keyboard && a.isShowing == b.isShowing }

    init(templates: [ImageTemplate], keyboard: Bool, isShowing: Bool, open: @escaping (ImageTemplate) -> Void) {
        self.templates = templates; self.keyboard = keyboard; self.isShowing = isShowing; self.open = open
    }

    var body: some View {
        HomeCardGrid {
            ForEach(templates) { item in
                Button { open(item) } label: { ImageTemplateCard(template: item, loads: isShowing || visited) }
                    .buttonStyle(HomeCardButtonStyle())
                    .accessibilityIdentifier("image-template-" + item.id)
            }
        }
        .onChange(of: isShowing, initial: true) { _, shown in if shown { visited = true } }
    }
}

struct ImageTemplateCard: View {
    let template: ImageTemplate
    var loads = true
    @State private var pictured = false
    private static let field = UIDevice.current.userInterfaceIdiom == .pad ? (960, 1_200) : (600, 750)

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous), own = ImageIdeas.isOwn(template.thumb)
        Color.clear.aspectRatio(0.8, contentMode: .fit)
            // Decoded no larger than the largest card needs: two columns on the widest iPhone, or beside an iPad's sidebar.
            .overlay { ImageTemplateArtwork(address: template.thumb, pixels: ImageIdeas.shipped.pixels(template.thumb, filling: Self.field.0, Self.field.1) ?? 800, alignment: own ? .center : .bottom, loads: loads, shown: $pictured) }
            .overlay(alignment: .bottomLeading) {
                Text(template.title).font(.footnote.weight(.semibold)).foregroundStyle(pictured ? .white : CoveyColor.ink).lineLimit(2)
                    .padding(.horizontal, 12).padding(.bottom, own ? 14 : 28).padding(.top, 48) // Above the mark in the corner of a sample that has one.
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // Dark enough for white text over a snowfield, in either appearance.
                    .background(LinearGradient(colors: [.clear, .black.opacity(pictured ? 0.5 : 0)], startPoint: .top, endPoint: .bottom))
            }
            .clipShape(shape)
            .contentShape(shape)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(template.title)
            .accessibilityHint(template.prompt)
            .accessibilityAddTraits(.isButton)
    }
}

struct ImageTemplatePanel: View {
    let template: ImageTemplate
    var use: () -> Void
    var send: @MainActor (ImageDraftPicture) async -> Bool
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 660
    @State private var sides = EdgeInsets()
    @State private var pictured = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var picking: ImagePictureSource?
    @State private var working: ImagePictureSource?

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ImageTemplateArtwork(address: template.image, pixels: ImageIdeas.shipped.pixels(template.image, filling: 1_600, 1_600) ?? 1_600, alignment: .center, shown: $pictured).frame(height: 316)
                    // Up to the panel's edges, also beside iPhone Duo's clock.
                    .padding(.leading, -sides.leading).padding(.trailing, -sides.trailing)
                    .overlay(alignment: .bottomTrailing) {
                        if pictured, !ImageIdeas.isOwn(template.image) {
                        // The panel shows less of the picture, so the mark is written again.
                        Text(L10n.text("AI 生成")).font(.caption2.weight(.medium)).dynamicTypeSize(...DynamicTypeSize.xLarge).foregroundStyle(.white)
                            .padding(.horizontal, 8).padding(.vertical, 4).background(.black.opacity(0.6), in: Capsule())
                            .padding(12)
                        }
                    }
                VStack(spacing: 12) {
                    Text(template.title).font(.title2.weight(.semibold)).foregroundStyle(CoveyColor.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(template.prompt).font(.subheadline).lineSpacing(3).foregroundStyle(CoveyColor.stone)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 3)
                }
                .multilineTextAlignment(.center)
                .padding(.top, 34).padding(.horizontal, 32)
                VStack(spacing: 16) {
                    if template.wantsPhoto {
                        button(.camera, L10n.text("拍照")).buttonStyle(MistButtonStyle())
                        button(.library, L10n.text("选择照片")).buttonStyle(InkButtonStyle())
                    } else {
                        Button(L10n.text("使用")) { CoveyHaptics.tap(); use() }.buttonStyle(InkButtonStyle())
                            .accessibilityIdentifier("image-template-use")
                    }
                }
                .padding(.top, 32).padding(.horizontal, 32)
            }
            .padding(.bottom, 32)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollClipDisabled()
        .onGeometryChange(for: EdgeInsets.self) { $0.safeAreaInsets } action: { sides = $0 }
        .ignoresSafeArea(.container, edges: .bottom)
        .overlay(alignment: .topTrailing) {
            Button { CoveyHaptics.tap(); dismiss() } label: { CoveyGlyph(name: .close) }
                .buttonStyle(ChromeButtonStyle()).padding(16)
                .accessibilityLabel(L10n.text("关闭")).accessibilityIdentifier("image-template-close")
        }
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.hidden)
        .presentationBackground(CoveyColor.surface)
        .interactiveDismissDisabled(working != nil)
        .modifier(ImagePicturePicker(source: $picking, limit: 1, ended: { working = nil }) { chosen in
            guard let first = chosen.first else { return }
            working = .library
            Task { _ = await send(first); working = nil }
        })
    }

    private func button(_ source: ImagePictureSource, _ title: String) -> some View {
        Button { CoveyHaptics.tap(); working = source; picking = source } label: {
            Text(title).opacity(working == source ? 0 : 1).overlay { if working == source { ProgressView() } }
        }
        .disabled(working != nil)
        .accessibilityIdentifier("image-template-" + source.rawValue)
    }
}

// MARK: - Pictures from the camera, the photo library and files

enum ImagePictureSource: String, CaseIterable, Identifiable {
    case camera, library, files
    var id: Self { self }
    var title: String {
        switch self {
        case .camera: L10n.text("拍照")
        case .library: L10n.text("相册")
        case .files: L10n.text("文件")
        }
    }
    var symbol: String {
        switch self {
        case .camera: "camera"
        case .library: "photo.on.rectangle"
        case .files: "folder"
        }
    }
}

struct ImagePicturePicker: ViewModifier {
    @Binding var source: ImagePictureSource?
    let limit: Int
    /// The picker is gone, with or without a picture.
    var ended: () -> Void = {}
    let chosen: ([ImageDraftPicture]) -> Void
    @EnvironmentObject private var model: AppModel
    @State private var showsCamera = false
    @State private var showsLibrary = false
    @State private var showsFiles = false
    @State private var items: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
            .onChange(of: source) { _, wanted in
                guard let wanted else { return }
                source = nil
                present(wanted)
            }
            .photosPicker(isPresented: $showsLibrary, selection: $items, maxSelectionCount: max(1, limit), matching: .images)
            .onChange(of: showsLibrary) { _, shown in if !shown, items.isEmpty { ended() } }
            .onChange(of: items) { _, picked in
                guard !picked.isEmpty else { return }
                items = []
                Task {
                    var files: [URL] = []
                    for item in picked {
                        do { if let file = try await item.loadTransferable(type: PickedMobileMedia.self) { files.append(file.url) } }
                        catch { model.show(error) }
                    }
                    await take(files)
                }
            }
            .fullScreenCover(isPresented: $showsCamera) {
                CameraCapture { result in
                    showsCamera = false
                    switch result {
                    case .success(let url?): Task { await take([url]) }
                    case .success(nil): ended()
                    case .failure(let error): ended(); model.show(error)
                    }
                }
                .ignoresSafeArea()
            }
            .fileImporter(isPresented: $showsFiles, allowedContentTypes: [.image], allowsMultipleSelection: limit > 1) { result in
                switch result {
                case .success(let urls): Task { await take(urls.prefix(limit).compactMap(Self.copy)) }
                case .failure(let error): ended(); if (error as NSError).code != NSUserCancelledError { model.show(error) }
                }
            } onCancellation: { ended() }
    }

    private func present(_ wanted: ImagePictureSource) {
        switch wanted {
        case .library: showsLibrary = true
        case .files: showsFiles = true
        case .camera:
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                ended(); model.showSentences(L10n.text("当前设备没有可用相机。")); return
            }
            Task {
                if await AVCaptureDevice.requestAccess(for: .video) { showsCamera = true }
                else { ended(); model.showError(L10n.text("无法使用相机"), L10n.text("请在系统设置中允许 Covey 使用相机后重试。")) }
            }
        }
    }

    private func take(_ files: [URL]) async {
        var result: [ImageDraftPicture] = []
        for file in files {
            do {
                let thumbnail = try await ImageThumbnails.shared.image("draft-" + file.path, pixels: 240) { try Data(contentsOf: file) }
                result.append(ImageDraftPicture(file: file, thumbnail: thumbnail))
            } catch {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                model.showError(L10n.text("无法打开这张图片"), L10n.text("图片可能已损坏，或格式不受支持。"))
            }
        }
        if result.isEmpty { ended() } else { chosen(result) }
    }

    private static func copy(_ url: URL) -> URL? {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let folder = FileManager.default.temporaryDirectory.appending(path: "tora-picked-" + UUID().uuidString, directoryHint: .isDirectory)
        let target = folder.appending(path: url.lastPathComponent)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try FileManager.default.copyItem(at: url, to: target)
            return target
        } catch { try? FileManager.default.removeItem(at: folder); return nil }
    }
}
