import SwiftUI
import UIKit

/// Observes touches on the canvas without laying an invisible view over buttons or text.
@MainActor
struct SidebarPanGesture: UIGestureRecognizerRepresentable {
    var layout: AppWindowLayout
    var isOpen: Bool
    /// The three main pages pull the drawer out. A page pushed over one of them keeps the swipe for going back.
    var opensOnThisPage: Bool
    var isEnabled: Bool
    var onChange: (Double) -> Void
    var onEnd: (Double, Double) -> Void
    var onCancel: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator(configuration: self, converter: converter)
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        pan.cancelsTouchesInView = true
        pan.delaysTouchesBegan = false
        pan.isEnabled = isEnabled
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        context.coordinator.configuration = self
        recognizer.isEnabled = isEnabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let x = context.coordinator.distance ?? Double(context.converter.localTranslation?.x ?? recognizer.translation(in: recognizer.view).x)
        switch recognizer.state {
        case .began, .changed:
            onChange(x)
        case .ended:
            let velocity = Double(context.converter.localVelocity?.x ?? recognizer.velocity(in: recognizer.view).x)
            // Limit projection to avoid a small diagonal flick flinging the whole panel.
            let projection = min(layout.historyWidth, max(-layout.historyWidth, velocity * 0.18))
            onEnd(x, x + projection)
        case .cancelled, .failed:
            onCancel()
        default: break
        }
    }

    static func acceptsTouch(_ touch: UITouch) -> Bool {
        if SidebarPanExclusion.contains(touch) { return false }
        var view = touch.view
        while let current = view {
            if current is VoiceHoldControl { return false }
            if current is UITextField || current is UISlider || current is UISwitch { return false }
            // While text is edited or its words are being selected. At rest a field is as good a place to start as any.
            if let text = current as? UITextView, text.isFirstResponder { return false }
            view = current.superview
        }
        return true
    }

    /// Code or a table wider than the page, which a sideways swipe scrolls.
    static func sidewaysScroller(under touch: UITouch) -> UIScrollView? {
        var view = touch.view
        while let current = view {
            if let scroll = current as? UIScrollView,
               scroll.contentSize.width > scroll.bounds.width + 1,
               scroll.contentSize.height <= scroll.bounds.height + 1 { return scroll }
            view = current.superview
        }
        return nil
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var configuration: SidebarPanGesture
        let converter: CoordinateSpaceConverter
        private weak var scroller: UIScrollView?
        private weak var touch: UITouch?
        /// Where the drawer counts from, in the window.
        private var origin: Double?

        /// How far the finger has come, read from the finger itself. When frames come late the recognizer's own
        /// translation restarts at zero or misses the last stretch, and a full swipe would count as a short one.
        var distance: Double? {
            guard let touch, let origin else { return nil }
            return Double(touch.location(in: nil).x) - origin
        }

        init(configuration: SidebarPanGesture, converter: CoordinateSpaceConverter) {
            self.configuration = configuration
            self.converter = converter
        }

        /// Wide content scrolls back to its start first; from there the same swipe pulls the drawer out.
        private var yieldsToScroller: Bool {
            guard let scroller else { return false }
            return configuration.isOpen || !configuration.opensOnThisPage
                || scroller.contentOffset.x > -scroller.adjustedContentInset.left + 1
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard configuration.isEnabled, !yieldsToScroller, let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let translation = converter.localTranslation ?? pan.translation(in: pan.view)
            let point = converter.localLocation
            let velocity = converter.localVelocity ?? pan.velocity(in: pan.view)
            // The first few points only told the direction; leaving them out keeps the drawer from jumping.
            origin = touch.map { Double($0.location(in: nil).x - translation.x) }
            return SidebarDragPolicy.canBegin(
                startX: Double(point.x - translation.x), startY: Double(point.y - translation.y),
                velocityX: Double(velocity.x), velocityY: Double(velocity.y),
                isOpen: configuration.isOpen, opensOnThisPage: configuration.opensOnThisPage, layout: configuration.layout
            )
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            self.touch = touch
            origin = nil
            scroller = SidebarPanGesture.sidewaysScroller(under: touch)
            return SidebarPanGesture.acceptsTouch(touch)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            // Both can recognize in the same moment when a frame came late, and scrolling would then win a swipe
            // that is plainly sideways. This one decides as soon as the finger has moved, so scrolling loses no time.
            guard configuration.isEnabled, configuration.isOpen || configuration.opensOnThisPage,
                  let scroll = other.view as? UIScrollView else { return false }
            return other === scroll.panGestureRecognizer
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            // Only the direction-approved pan owns horizontal navigation. Vertical pans fail before beginning.
            false
        }
    }
}

/// Marks a control that is slid sideways itself. SwiftUI draws it without a view a touch could name.
struct SidebarPanExclusion: UIViewRepresentable {
    private static let areas = NSHashTable<UIView>.weakObjects()

    @MainActor static func contains(_ touch: UITouch) -> Bool {
        areas.allObjects.contains { $0.window != nil && $0.window === touch.window && $0.bounds.contains(touch.location(in: $0)) }
    }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        Self.areas.add(view)
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {}
}

extension View {
    /// SwiftUI buttons still fire when a finger slides sideways across them and lifts inside, so a
    /// swipe over a full-width row would open it. This turns such a swipe into nothing.
    func sidewaysSwipesDoNotTap() -> some View { gesture(SidewaysSwipeGuard()) }
}

private struct SidewaysSwipeGuard: UIGestureRecognizerRepresentable {
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {}

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y) * 1.35
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            SidebarPanGesture.acceptsTouch(touch) && SidebarPanGesture.sidewaysScroller(under: touch) == nil
        }
        // Back swipes and scrolling carry on beside it; SwiftUI's own tap handling gives way.
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }
    }
}
