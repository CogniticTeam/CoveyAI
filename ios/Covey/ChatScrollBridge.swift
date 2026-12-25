import SwiftUI
import UIKit

@MainActor
final class ChatScrollController: NSObject, ObservableObject {
    @Published private(set) var interactionGeneration = 0
    @Published private(set) var isAnimatingMessageJump = false
    private var jumpLink: CADisplayLink?
    /// A message was just sent: the page moves up on the recorded curve, from where it stood at the tap.
    private var sentJump: (from: CGFloat, began: () -> CFTimeInterval)?
    /// The button was tapped: the page goes to its end from here, on the curve of that button.
    private var tappedJump: (from: CGFloat, began: CFTimeInterval)?
    /// The keyboard is coming or going and the page goes with it.
    private var keyboardRide: (from: CGFloat, gauge: UIView, ends: CFTimeInterval, offset: CGFloat)?
    private var rideLink: CADisplayLink?
    /// Where the page stood before the changes of this very moment, and when they began and last went on.
    private var recent: (before: CGFloat, last: CGFloat, began: CFTimeInterval, at: CFTimeInterval) = (0, 0, 0, 0)
    private var queuedRestoration: UUID?
    private var sizeObservation: NSKeyValueObservation?
    private var offsetObservation: NSKeyValueObservation?
    private var restoringPosition = false
    private(set) var reflowLayout: ChatReflowLayout?
    private var finishingAfterLayout = false
    private var fullLayout = true
    private var measuredContentHeight: CGFloat = 0
    private var measuredContentWidth: CGFloat = 0
    private var finishingWidth: CGFloat?
    private var paragraphs: [ChatParagraphID: CGRect] = [:]
    private weak var geometryProbe: UIView?
    private var reflow: (id: UUID, anchor: ChatParagraphID?, viewportY: CGFloat, atBottom: Bool)?
    /// Set while a window resize (fold, unfold, rotation, Split View) restores the reading position.
    private var windowReflow = false
    private var restingObservation: NSKeyValueObservation?
    /// The paragraph at the top of the viewport while the width was stable, and its distance from the top.
    private var restingAnchor: (anchor: ChatParagraphID, viewportY: CGFloat, atBottom: Bool)?
    private var restingWidth: CGFloat = 0

    func updateParagraphs(_ rectangles: [ChatParagraphID: CGRect], probe: UIView, contentHeight: CGFloat, fullLayout: Bool) {
        paragraphs = rectangles
        geometryProbe = probe
        measuredContentHeight = contentHeight
        self.fullLayout = fullLayout
        restoreReadingPosition()
    }

    func beginWidthReflow() {
        windowReflow = false
        finishingAfterLayout = false
        finishingWidth = nil
        guard reflow == nil, let scroll = scrollView else { return }
        stopMomentum()
        let top = scroll.contentOffset.y + scroll.adjustedContentInset.top
        let bottom = scroll.contentOffset.y + scroll.bounds.height - scroll.adjustedContentInset.bottom
        var anchor: ChatParagraphID?
        var closest = CGFloat.greatestFiniteMagnitude
        let origin = geometryOrigin(in: scroll)
        for (id, localFrame) in paragraphs {
            let frame = localFrame.offsetBy(dx: origin.x, dy: origin.y)
            guard frame.maxY > top, frame.minY < bottom else { continue }
            let distance = abs(frame.minY - top)
            if distance < closest { closest = distance; anchor = id }
        }
        let y = anchor.flatMap { paragraphs[$0] }.map { $0.minY + origin.y - scroll.contentOffset.y } ?? 0
        reflow = (UUID(), anchor, y, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.contentOffset.y - scroll.bounds.height < 72)
        let bufferedTop = top - 160, bufferedBottom = bottom + 160
        let visible = Set(paragraphs.compactMap { id, frame in
            frame.maxY + origin.y > bufferedTop && frame.minY + origin.y < bufferedBottom ? id : nil
        })
        reflowLayout = ChatReflowLayout(id: UUID(), frames: paragraphs, visible: visible, readingAnchor: anchor)
        sizeObservation = scroll.observe(\.contentSize, options: [.new]) { [weak self] _, _ in self?.restoreReadingPosition() }
        offsetObservation = scroll.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in self?.restoreReadingPosition() }
    }

    func contentDidMeasureWidth(_ width: CGFloat) {
        let previousWidth = measuredContentWidth
        measuredContentWidth = width
        if previousWidth > 0, abs(previousWidth - width) >= 0.5, reflow == nil {
            scrollWidthDidChange(to: scrollView?.bounds.width ?? width)
        }
        #if DEBUG
        if CommandLine.arguments.contains("--sidebar-layout-metrics") {
            print("CHAT_TRANSCRIPT_WIDTH width=\(width) reflow_active=\(reflow != nil) awaiting_final_width=\(finishingWidth != nil)")
        }
        #endif
        guard let pending = reflow, queuedRestoration != pending.id else { return }
        queuedRestoration = pending.id
        DispatchQueue.main.async { [weak self] in
            guard let self, self.reflow?.id == pending.id else { return }
            self.queuedRestoration = nil
            self.restoreReadingPosition()
        }
    }

    func geometryProbeDidLayout() { restoreReadingPosition() }

    private func geometryOrigin(in scroll: UIScrollView) -> CGPoint {
        guard let probe = geometryProbe, probe.window != nil else { return .zero }
        return probe.convert(probe.bounds.origin, to: scroll)
    }

    private func restoreReadingPosition() {
        guard !restoringPosition, let pending = reflow, let scroll = scrollView else { return }
        restoringPosition = true
        defer {
            restoringPosition = false
            if finishingAfterLayout, fullLayout,
               finishingWidth.map({ abs(measuredContentWidth - $0) < 1 }) ?? true,
               abs(scroll.contentSize.height - measuredContentHeight) < 1 {
                cancelWidthReflow()
            }
        }
        let minY = -scroll.adjustedContentInset.top
        let maxY = max(minY, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
        var y = scroll.contentOffset.y
        if let anchor = pending.anchor, let frame = paragraphs[anchor] {
            y = frame.minY + geometryOrigin(in: scroll).y - pending.viewportY
        } else if pending.atBottom { y = maxY }
        let target = min(maxY, max(minY, y))
        if abs(scroll.contentOffset.y - target) > 0.25 {
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: target), animated: false)
        }
    }

    func finishWidthReflow(at width: CGFloat) {
        guard reflow != nil else { cancelWidthReflow(); return }
        // The sidebar has stopped, but the new text width may not have reached layout yet.
        finishingWidth = width
        finishingAfterLayout = true
        restoreReadingPosition()
    }
    func cancelWidthReflow() {
        reflow = nil; queuedRestoration = nil; reflowLayout = nil; finishingAfterLayout = false; finishingWidth = nil
        sizeObservation = nil; offsetObservation = nil; windowReflow = false
    }

    /// Ends a sidebar reflow without disturbing a window resize that is restoring the reading position.
    func cancelSidebarReflow() {
        guard !windowReflow else { return }
        cancelWidthReflow()
    }

    private func recordRestingAnchor() {
        guard reflow == nil, let scroll = scrollView, scroll.bounds.width > 0 else { return }
        // Offsets clamped during a resize belong to the old width; keep the anchor recorded before it.
        guard restingWidth == 0 || abs(scroll.bounds.width - restingWidth) < 0.5 else { return }
        restingWidth = scroll.bounds.width
        let top = scroll.contentOffset.y + scroll.adjustedContentInset.top
        let bottom = scroll.contentOffset.y + scroll.bounds.height - scroll.adjustedContentInset.bottom
        let atBottom = scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.contentOffset.y - scroll.bounds.height < 72
        let origin = geometryOrigin(in: scroll)
        var anchor: ChatParagraphID?
        var closest = CGFloat.greatestFiniteMagnitude
        for (id, localFrame) in paragraphs {
            let frame = localFrame.offsetBy(dx: origin.x, dy: origin.y)
            guard frame.maxY > top, frame.minY < bottom else { continue }
            let distance = abs(frame.minY - top)
            if distance < closest { closest = distance; anchor = id }
        }
        guard let anchor, let frame = paragraphs[anchor] else { restingAnchor = nil; return }
        restingAnchor = (anchor, frame.minY + origin.y - scroll.contentOffset.y, atBottom)
    }

    private func scrollWidthDidChange(to width: CGFloat) {
        defer { restingWidth = width }
        #if DEBUG
        if CommandLine.arguments.contains("--sidebar-layout-metrics") {
            print("CHAT_WINDOW_REFLOW width=\(width) resting=\(restingAnchor.map { "\($0.anchor) y=\($0.viewportY) bottom=\($0.atBottom)" } ?? "nil") interacting=\(isUserInteracting) paragraphs=\(paragraphs.count)")
        }
        #endif
        // A sidebar slide has its own reflow; a person at the bottom keeps following the newest text.
        guard reflow == nil, let resting = restingAnchor, !resting.atBottom, let scroll = scrollView,
              !scroll.isTracking, !scroll.isDragging else { return }
        // Leftover momentum from before the fold would carry the reader away from the anchor.
        if scroll.isDecelerating { stopMomentum() }
        let id = UUID()
        reflow = (id, resting.anchor, resting.viewportY, false)
        windowReflow = true
        finishingWidth = nil
        finishingAfterLayout = false
        sizeObservation = scroll.observe(\.contentSize, options: [.new]) { [weak self] _, _ in self?.restoreReadingPosition() }
        offsetObservation = scroll.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in self?.restoreReadingPosition() }
        restoreReadingPosition()
        // The new text width settles within a few layout passes; never hold the offset longer than that.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let self, self.windowReflow, self.reflow?.id == id else { return }
            self.restoreReadingPosition()
            self.cancelWidthReflow()
            self.recordRestingAnchor()
        }
    }

    weak var scrollView: UIScrollView? {
        didSet {
            guard scrollView !== oldValue else { return }
            cancelMessageJump()
            endRide()
            cancelWidthReflow()
            oldValue?.panGestureRecognizer.removeTarget(self, action: #selector(userPanBegan))
            scrollView?.panGestureRecognizer.addTarget(self, action: #selector(userPanBegan))
            restingAnchor = nil
            restingWidth = scrollView?.bounds.width ?? 0
            restingObservation = scrollView?.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in
                self?.holdRide()
                self?.noteOffset()
                self?.recordRestingAnchor()
            }
        }
    }

    var maximumFrameRate: Int {
        min(120, max(1, scrollView?.window?.windowScene?.screen.maximumFramesPerSecond ?? 60))
    }

    var isUserInteracting: Bool {
        guard let scrollView else { return false }
        return scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating
    }

    @objc private func userPanBegan(_ recognizer: UIPanGestureRecognizer) {
        if recognizer.state == .began { cancelMessageJump(); endRide(); cancelWidthReflow(); interactionGeneration += 1 }
    }

    // Animate offsets directly instead of animating the long Markdown hierarchy.
    // The target is measured each frame, so streaming text and keyboard dismissal
    // do not leave a stale destination or interrupt the movement with a snap.
    @discardableResult
    func moveToLatestMessage(animated: Bool, sentAt: (() -> CFTimeInterval)? = nil) -> Bool {
        guard let scroll = scrollView else { return false }
        if isAnimatingMessageJump {
            // A send takes over a jump that is already under way, from where that one has got to.
            if let sentAt, sentJump == nil { sentJump = (scroll.contentOffset.y, sentAt); tappedJump = nil }
            return true
        }
        let target = latestOffset(in: scroll)
        // A sent message is not laid out yet; its jump waits for it.
        guard animated, sentAt != nil || abs(target - scroll.contentOffset.y) > 1 else {
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: target), animated: false)
            return true
        }
        cancelWidthReflow()
        endRide()
        sentJump = sentAt.map { (scroll.contentOffset.y, $0) }
        if sentAt == nil { tappedJump = (scroll.contentOffset.y, CACurrentMediaTime()) }
        isAnimatingMessageJump = true
        let targetProxy = MessageJumpFrameTarget(controller: self)
        let link = CADisplayLink(target: targetProxy, selector: #selector(MessageJumpFrameTarget.tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: Float(min(60, maximumFrameRate)), maximum: Float(maximumFrameRate), preferred: Float(maximumFrameRate))
        jumpLink = link
        link.add(to: .main, forMode: .common)
        return true
    }

    var isRidingKeyboard: Bool { keyboardRide != nil }

    /// Keeps the end of the conversation on the composer while the keyboard moves it. The scroll view is given its new
    /// room all at once and the composer grows a little longer than that; going to the end at each of these steps
    /// shows as jumps. Here the page covers the way at the keyboard's own pace, to wherever the end is by then.
    func rideKeyboard(duration: TimeInterval, curve: Int) {
        guard let scroll = scrollView, let window = scroll.window, !isAnimatingMessageJump, !scroll.isDragging, !scroll.isDecelerating, duration > 0 else { return }
        // The scroll view may have lost its room, and its place, a moment before the keyboard says that it goes.
        let now = CACurrentMediaTime(), justMoved = now - recent.at < 0.012 && now - recent.began < 0.04
        let from = keyboardRide?.offset ?? (justMoved ? recent.before : scroll.contentOffset.y)
        endRide()
        // The keyboard's curve is not public as a formula: a view that makes the same move tells how far along it is.
        let gauge = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        gauge.isHidden = true
        gauge.layer.position = .zero
        window.addSubview(gauge)
        UIView.animate(withDuration: duration, delay: 0, options: [UIView.AnimationOptions(rawValue: UInt(curve) << 16), .allowUserInteraction]) {
            gauge.layer.position = CGPoint(x: 0, y: 1000)
        }
        keyboardRide = (from, gauge, CACurrentMediaTime() + duration + 0.12, from)
        let link = CADisplayLink(target: KeyboardRideFrameTarget(controller: self), selector: #selector(KeyboardRideFrameTarget.tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: Float(min(60, maximumFrameRate)), maximum: Float(maximumFrameRate), preferred: Float(maximumFrameRate))
        link.add(to: .main, forMode: .common)
        rideLink = link
        holdRide()
    }

    fileprivate func advanceRide(_ link: CADisplayLink) {
        guard let ride = keyboardRide, let scroll = scrollView, scroll.window != nil, !scroll.isDragging else { return endRide() }
        let over = link.timestamp >= ride.ends
        // Nothing to read off yet means that the keyboard has not started, not that it is there.
        let progress = over ? 1 : min(1, max(0, (ride.gauge.layer.presentation()?.position.y ?? 0) / 1000))
        let target = latestOffset(in: scroll)
        keyboardRide?.offset = ride.from + (target - ride.from) * progress
        holdRide()
        if over { endRide() }
    }

    /// The scroll view pulls its offset back when it loses room; until the ride is over the offset is the ride's.
    private func holdRide() {
        guard let ride = keyboardRide, let scroll = scrollView, abs(scroll.contentOffset.y - ride.offset) > 0.25 else { return }
        scroll.contentOffset = CGPoint(x: scroll.contentOffset.x, y: ride.offset)
    }

    private func noteOffset() {
        guard let y = scrollView?.contentOffset.y else { return }
        let now = CACurrentMediaTime()
        if now - recent.at > 0.012 { recent.before = recent.last; recent.began = now }
        recent.last = y; recent.at = now
    }

    func endRide() {
        rideLink?.invalidate(); rideLink = nil
        keyboardRide?.gauge.removeFromSuperview()
        keyboardRide = nil
    }

    /// A reply is let out a little after it arrives; for this long after the last piece its lines may still grow.
    private var lastFollow = 0.0
    var followsWriting: Bool { CACurrentMediaTime() - lastFollow < 1 }

    /// Keeps the newest line in view while a reply is written, without a new layout of the page.
    /// `end` is where the page's own layout puts the end, with the room below it; the scroll view may not have the new height yet.
    func followLatest(end: CGFloat) {
        guard let scroll = scrollView, !isAnimatingMessageJump, keyboardRide == nil, !scroll.isTracking, !scroll.isDragging else { return }
        lastFollow = CACurrentMediaTime()
        let target = max(-scroll.adjustedContentInset.top, end - scroll.bounds.height)
        if abs(target - scroll.contentOffset.y) > 0.5 { scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: target), animated: false) }
    }

    fileprivate func advanceMessageJump(_ link: CADisplayLink) {
        guard let scroll = scrollView, scroll.window != nil, !scroll.isTracking, !scroll.isDragging else { cancelMessageJump(); return }
        let target = latestOffset(in: scroll)
        let minY = -scroll.adjustedContentInset.top
        if let sent = sentJump {
            let left = CGFloat(SendFlightTuning.scroll.left(at: link.targetTimestamp - sent.began()))
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: max(minY, target - left * (target - sent.from))), animated: false)
            if left <= 0 { cancelMessageJump() }
            return
        }
        guard let tapped = tappedJump else { cancelMessageJump(); return }
        let left = CGFloat(JumpToLatest.left(at: link.targetTimestamp - tapped.began)) * (target - tapped.from)
        let arrived = abs(left) < 0.25
        scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: max(minY, arrived ? target : target - left)), animated: false)
        if arrived { cancelMessageJump() }
    }

    func cancelMessageJump() {
        jumpLink?.invalidate(); jumpLink = nil
        sentJump = nil; tappedJump = nil
        if isAnimatingMessageJump { isAnimatingMessageJump = false }
    }

    var isAnimatingSentMessage: Bool { isAnimatingMessageJump && sentJump != nil }

    /// How far the page still has to move up to show the end of the conversation; nothing while a finger holds it.
    var travelToLatest: CGFloat {
        guard let scroll = scrollView, !scroll.isTracking, !scroll.isDragging else { return 0 }
        return latestOffset(in: scroll) - scroll.contentOffset.y
    }

    private func latestOffset(in scroll: UIScrollView) -> CGFloat {
        max(-scroll.adjustedContentInset.top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
    }

    func stopMomentum() {
        cancelMessageJump()
        guard let scrollView else { return }
        let pan = scrollView.panGestureRecognizer
        let wasEnabled = pan.isEnabled
        if scrollView.isTracking || scrollView.isDragging { pan.isEnabled = false }
        scrollView.setContentOffset(scrollView.contentOffset, animated: false)
        if wasEnabled { pan.isEnabled = true }
    }
}

@MainActor
private final class MessageJumpFrameTarget: NSObject {
    weak var controller: ChatScrollController?
    init(controller: ChatScrollController) { self.controller = controller }
    @objc func tick(_ link: CADisplayLink) {
        guard let controller else { link.invalidate(); return }
        controller.advanceMessageJump(link)
    }
}

@MainActor
private final class KeyboardRideFrameTarget: NSObject {
    weak var controller: ChatScrollController?
    init(controller: ChatScrollController) { self.controller = controller }
    @objc func tick(_ link: CADisplayLink) {
        guard let controller else { link.invalidate(); return }
        controller.advanceRide(link)
    }
}

struct ChatScrollProbe: UIViewRepresentable {
    let controller: ChatScrollController

    func makeUIView(context: Context) -> ProbeView { ProbeView(controller: controller) }
    func updateUIView(_ view: ProbeView, context: Context) { view.resolveScrollView() }

    final class ProbeView: UIView {
        weak var controller: ChatScrollController?
        init(controller: ChatScrollController) {
            self.controller = controller
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func didMoveToWindow() { super.didMoveToWindow(); resolveScrollView() }
        override func didMoveToSuperview() { super.didMoveToSuperview(); resolveScrollView() }
        func resolveScrollView() {
            var parent = superview
            while let candidate = parent {
                if let scroll = candidate as? UIScrollView { controller?.scrollView = scroll; return }
                parent = candidate.superview
            }
        }
    }
}

struct ChatReflowLayout: Equatable {
    let id: UUID
    let frames: [ChatParagraphID: CGRect]
    let visible: Set<ChatParagraphID>
    let readingAnchor: ChatParagraphID?
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    var hasDeferredParagraphs: Bool { visible.count < frames.count }
    func deferredHeight(for id: ChatParagraphID) -> CGFloat? {
        visible.contains(id) ? nil : frames[id]?.height
    }
}

struct ChatParagraphID: Hashable {
    let messageID: UUID
    let reasoning: Bool
    let index: Int
}

struct ChatParagraphAnchors: PreferenceKey {
    static let defaultValue: [ChatParagraphID: Anchor<CGRect>] = [:]
    static func reduce(value: inout [ChatParagraphID: Anchor<CGRect>], nextValue: () -> [ChatParagraphID: Anchor<CGRect>]) {
        value.merge(nextValue(), uniquingKeysWith: { _, next in next })
    }
}

struct ChatParagraphGeometryProbe: UIViewRepresentable {
    let controller: ChatScrollController
    let rectangles: [ChatParagraphID: CGRect]
    let contentHeight: CGFloat
    let fullLayout: Bool
    func makeUIView(context: Context) -> ProbeView {
        let view = ProbeView(); view.controller = controller
        view.isUserInteractionEnabled = false; view.isAccessibilityElement = false
        controller.updateParagraphs(rectangles, probe: view, contentHeight: contentHeight, fullLayout: fullLayout)
        return view
    }
    func updateUIView(_ view: ProbeView, context: Context) {
        view.controller = controller
        controller.updateParagraphs(rectangles, probe: view, contentHeight: contentHeight, fullLayout: fullLayout)
    }
    final class ProbeView: UIView {
        weak var controller: ChatScrollController?
        override func layoutSubviews() { super.layoutSubviews(); controller?.geometryProbeDidLayout() }
        override func didMoveToWindow() { super.didMoveToWindow(); controller?.geometryProbeDidLayout() }
    }
}
