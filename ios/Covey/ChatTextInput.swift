import SwiftUI
import UIKit

/// Owns the native editor so Return and IME composition have explicit behavior.
struct ChatTextFocus {
    var id = UUID()
    let focused: Bool
}

/// The composer's caret and selection outlive its native editor, so a window resize, fold or rotation
/// that rebuilds the view keeps the place the person was editing. Matched to the exact draft text.
@MainActor
enum ComposerSelectionMemory {
    private(set) static var text: String?
    private(set) static var range: NSRange?

    static func remember(text: String, range: NSRange) {
        self.text = text
        self.range = range
    }

    static func restorableRange(for text: String) -> NSRange? {
        guard let range, self.text == text, NSMaxRange(range) <= (text as NSString).length else { return nil }
        return range
    }

    static func reset() { text = nil; range = nil }
}

/// Return sends; Shift-Return on a hardware keyboard inserts a line break instead.
final class ComposerTextView: UITextView {
    override var keyCommands: [UIKeyCommand]? {
        let lineBreak = UIKeyCommand(input: "\r", modifierFlags: .shift, action: #selector(insertComposerLineBreak))
        lineBreak.wantsPriorityOverSystemBehavior = true
        lineBreak.discoverabilityTitle = L10n.text("换行")
        return (super.keyCommands ?? []) + [lineBreak]
    }

    /// Text that was not typed here, such as spoken words, shows its end, where typing would go on.
    /// Until the person takes over, the end stays in view while the field grows.
    var showsEnd = false { didSet { if showsEnd { settledSize = .zero; setNeedsLayout() } } }
    private var settledSize = CGSize.zero

    override func layoutSubviews() {
        super.layoutSubviews()
        guard showsEnd, bounds.width > 0, bounds.size != settledSize else { return }
        settledSize = bounds.size
        let end = max(0, sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height - bounds.height)
        if abs(contentOffset.y - end) > 0.5 { contentOffset.y = end }
    }

    private(set) var insertingLineBreak = false

    @objc private func insertComposerLineBreak() {
        guard isEditable, markedTextRange == nil else { return }
        insertingLineBreak = true
        defer { insertingLineBreak = false }
        insertText("\n")
    }
}

struct ChatTextInput: UIViewRepresentable {
    @Binding var text: String
    var placeholder: String
    /// Off for a moment while one hint gives way to the next.
    var showsPlaceholder = true
    var focus: ChatTextFocus
    @Environment(\.isEnabled) private var inheritedEnabled
    var isEnabled: Bool
    var maximumLines: Int
    var send: () -> Void
    var isRecording = false
    var allowsVoiceHold = true
    var voiceRegions: ComposerVoiceRegions? = nil
    var focusChanged: (Bool) -> Void = { _ in }
    /// A sent message flies out of this field.
    var flight: SendFlightController? = nil
    private var canEdit: Bool { isEnabled && inheritedEnabled }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }
    func makeUIView(context: Context) -> UITextView {
        let view = ComposerTextView()
        voiceRegions?.editor = view
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.tintColor = UIColor(CoveyColor.engaged)
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.returnKeyType = .send
        view.enablesReturnKeyAutomatically = true
        view.delegate = context.coordinator
        let focusTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.activateEditor(_:)))
        focusTap.cancelsTouchesInView = false
        focusTap.delaysTouchesBegan = false
        focusTap.delaysTouchesEnded = false
        focusTap.delegate = context.coordinator
        view.addGestureRecognizer(focusTap)
        view.accessibilityLabel = L10n.text("消息")
        view.accessibilityIdentifier = "chat-message-field"
        view.accessibilityHint = allowsVoiceHold ? L10n.text("按回车键发送，长按语音输入，松手发送，上滑取消") : L10n.text("按回车键发送")
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        context.coordinator.installPlaceholder(in: view)
        flight?.editor = view
        flight?.holdHint = { [weak coordinator = context.coordinator] in coordinator?.holdHint() }
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {
        if let voiceRegions, voiceRegions.editor !== view { voiceRegions.editor = view }
        view.accessibilityLabel = L10n.text("消息")
        view.accessibilityHint = allowsVoiceHold ? L10n.text("按回车键发送，长按语音输入，松手发送，上滑取消") : L10n.text("按回车键发送")
        let direction: UISemanticContentAttribute = L10n.isRTL ? .forceRightToLeft : .forceLeftToRight
        if view.semanticContentAttribute != direction { view.semanticContentAttribute = direction }
        if view.textAlignment != .natural { view.textAlignment = .natural }
        let focusChanged = context.coordinator.lastFocusID != focus.id
        context.coordinator.lastFocusID = focus.id
        context.coordinator.parent = self
        // Pinyin still being composed is left alone, unless the field was emptied by sending: it would come back on commit.
        if view.markedTextRange == nil || text.isEmpty, view.text != text, !context.coordinator.superseded.contains(text) {
            view.text = text
            view.selectedRange = NSRange(location: (text as NSString).length, length: 0)
            (view as? ComposerTextView)?.showsEnd = !text.isEmpty && !view.isFirstResponder
            view.invalidateIntrinsicContentSize()
        }
        if !context.coordinator.restoredSelection {
            context.coordinator.restoredSelection = true
            if let range = ComposerSelectionMemory.restorableRange(for: view.text ?? "") {
                view.selectedRange = range
            }
        }
        if view.isEditable != canEdit { view.isEditable = canEdit }
        if view.isSelectable != canEdit { view.isSelectable = canEdit }
        if view.isAccessibilityElement != canEdit { view.isAccessibilityElement = canEdit }
        // The system's own Writing Tools stay available in the composer wherever iOS offers them.
        if #available(iOS 18.2, *) {
            let behavior: UIWritingToolsBehavior = UIWritingToolsCoordinator.isWritingToolsAvailable ? .complete : .none
            if view.writingToolsBehavior != behavior { view.writingToolsBehavior = behavior }
        }
        let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection)
        if view.font != font { view.font = font; view.invalidateIntrinsicContentSize() }
        context.coordinator.updatePlaceholder(in: view)
        if focusChanged && focus.focused && canEdit && !view.isFirstResponder {
            let request = focus.id
            DispatchQueue.main.async { [weak view, weak coordinator = context.coordinator] in
                guard let view, let coordinator, view.window != nil, coordinator.parent.focus.id == request, coordinator.parent.focus.focused, coordinator.parent.canEdit else { return }
                view.becomeFirstResponder()
            }
        } else if ((!focus.focused && focusChanged) || !canEdit) && view.isFirstResponder { view.resignFirstResponder() }
    }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0 else { return nil }
        let line = uiView.font?.lineHeight ?? 21
        let height = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: min(max(line, height), line * CGFloat(maximumLines)))
    }
    static func dismantleUIView(_ view: UITextView, coordinator: Coordinator) {
        view.delegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: ChatTextInput
        var lastFocusID: UUID?
        var restoredSelection = false
        fileprivate(set) var superseded: Set<String> = []
        private let placeholderLabel = UILabel()
        private var showsHint = true

        init(parent: ChatTextInput) { self.parent = parent }

        func installPlaceholder(in view: UITextView) {
            placeholderLabel.textColor = UIColor(CoveyColor.inputHint)
            placeholderLabel.lineBreakMode = .byTruncatingTail
            placeholderLabel.isUserInteractionEnabled = false
            placeholderLabel.isAccessibilityElement = false
            placeholderLabel.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(placeholderLabel)
            // The hint shares the native editor's viewport throughout the keyboard animation.
            let viewport = view.frameLayoutGuide
            NSLayoutConstraint.activate([
                placeholderLabel.leadingAnchor.constraint(equalTo: viewport.leadingAnchor),
                placeholderLabel.trailingAnchor.constraint(equalTo: viewport.trailingAnchor),
                placeholderLabel.topAnchor.constraint(equalTo: viewport.topAnchor),
                placeholderLabel.bottomAnchor.constraint(lessThanOrEqualTo: viewport.bottomAnchor)
            ])
            updatePlaceholder(in: view)
        }

        func updatePlaceholder(in view: UITextView) {
            if placeholderLabel.text != parent.placeholder { placeholderLabel.text = parent.placeholder }
            if placeholderLabel.font != view.font { placeholderLabel.font = view.font }
            placeholderLabel.textAlignment = view.effectiveUserInterfaceLayoutDirection == .rightToLeft ? .right : .left
            placeholderLabel.isHidden = !(view.text ?? "").isEmpty
            if showsHint != parent.showsPlaceholder {
                showsHint = parent.showsPlaceholder
                UIView.animate(withDuration: showsHint ? 0.35 : 0.25, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) { [placeholderLabel, showsHint] in
                    placeholderLabel.alpha = showsHint ? 1 : 0
                }
            }
        }

        /// The text has just left for the conversation; the hint takes its place a moment later.
        func holdHint() {
            guard showsHint else { return }
            placeholderLabel.alpha = 0
            UIView.animate(withDuration: SendFlightTuning.hintFade, delay: SendFlightTuning.hintDelay, options: [.curveEaseOut, .allowUserInteraction]) { [placeholderLabel] in
                placeholderLabel.alpha = 1
            }
        }

        @objc func activateEditor(_ gesture: UITapGestureRecognizer) {
            guard let view = gesture.view as? UITextView, view.isEditable, parent.canEdit, !parent.isRecording else { return }
            view.becomeFirstResponder()
        }
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            parent.canEdit && !parent.isRecording
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
        func textViewShouldBeginEditing(_ textView: UITextView) -> Bool { !parent.isRecording && parent.canEdit }
        func textViewDidBeginEditing(_ textView: UITextView) {
            (textView as? ComposerTextView)?.showsEnd = false
            editingScreen = textView.window?.windowScene?.screen
            reportFocus(true, view: textView)
        }
        func textViewDidEndEditing(_ textView: UITextView) {
            reportFocus(false, view: textView)
            restoreEditingAfterDisplayMove(textView)
        }

        private weak var editingScreen: UIScreen?

        /// Folding or unfolding an iPhone Duo moves the window to the other display, and the system ends
        /// the text session on the way. Only that case resumes editing; any dismissal on the same display stands.
        private func restoreEditingAfterDisplayMove(_ textView: UITextView) {
            guard let previous = editingScreen else { return }
            editingScreen = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self, weak textView] in
                guard let self, let textView, let window = textView.window, let screen = window.windowScene?.screen,
                      screen !== previous, !textView.isFirstResponder, self.parent.canEdit, !self.parent.isRecording,
                      UIApplication.shared.applicationState == .active,
                      window.rootViewController?.presentedViewController == nil else { return }
                textView.becomeFirstResponder()
            }
        }
        private func reportFocus(_ focused: Bool, view: UITextView) {
            // Programmatic dismissal can call the delegate during a SwiftUI update.
            DispatchQueue.main.async { [weak self, weak view] in
                guard let view, view.isFirstResponder == focused else { return }
                self?.parent.focusChanged(focused)
            }
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            guard restoredSelection, view.markedTextRange == nil else { return }
            ComposerSelectionMemory.remember(text: view.text ?? "", range: view.selectedRange)
        }
        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { (scrollView as? ComposerTextView)?.showsEnd = false }
        func textViewDidChange(_ view: UITextView) {
            (view as? ComposerTextView)?.showsEnd = false
            updatePlaceholder(in: view)
            // Publishing the edit can lay the composer out once more with the value from before it.
            // Writing that back would drop the character just typed.
            superseded.insert(parent.text)
            superseded.remove(view.text)
            parent.text = view.text
            DispatchQueue.main.async { [weak self] in self?.superseded.removeAll() }
            view.invalidateIntrinsicContentSize()
        }
        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard !parent.isRecording else { return false }
            if text == "\n", view.markedTextRange == nil, (view as? ComposerTextView)?.insertingLineBreak != true {
                parent.send(); return false
            }
            return true
        }
    }
}

extension View {
    /// Moves a field's hint on every few seconds while `active`: out, the next line, in. With less motion it is simply replaced.
    func changesHints(_ hints: Binding<ComposerHints>, shown: Binding<Bool>, while active: Bool, fits: @escaping (String) -> Bool) -> some View {
        modifier(ChangingHints(hints: hints, shown: shown, active: active, fits: fits))
    }
}

private struct ChangingHints: ViewModifier {
    @Binding var hints: ComposerHints
    @Binding var shown: Bool
    let active: Bool
    let fits: (String) -> Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.task(id: active) {
            guard active else { return }
            defer { shown = true }
            while !Task.isCancelled {
                guard (try? await Task.sleep(for: ComposerHints.pause)) != nil else { return }
                if !reduceMotion {
                    shown = false
                    guard (try? await Task.sleep(for: .milliseconds(270))) != nil else { return }
                }
                hints.advance(fits: fits)
                shown = true
            }
        }
    }
}
