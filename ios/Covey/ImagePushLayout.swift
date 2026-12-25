import SwiftUI

enum ImagePush {
    static func motion(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.2) : .interpolatingSpring(mass: 1, stiffness: 420, damping: 41)
    }
}

/// As wide as the view, and open at the top and bottom, where pages run on under the system's bars.
private struct ColumnShape: Shape {
    func path(in rect: CGRect) -> Path { Path(rect.insetBy(dx: 0, dy: -400)) }
}

/// The image page with the conversation it opens sliding over it, as a pushed page does. The chat stays the same view
/// throughout, on every tab, so nothing in it is built twice. Measured on the reference: about 0.45 seconds, no bounce,
/// the page behind moving a third of the way and darkening.
struct ImagePushLayout<Page: View, Chat: View>: View {
    var showsChat: Bool
    var width: CGFloat
    /// Set while there is a page to go back to; a drag from the leading edge then leads there as well.
    var back: (() -> Void)?
    @ViewBuilder var page: () -> Page
    @ViewBuilder var chat: () -> Chat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var direction
    @State private var drag: CGFloat = 0

    var body: some View {
        let away = reduceMotion ? 0 : showsChat ? drag : width
        // With less motion nothing slides: the page stays where it is and the chat fades in over it.
        let covered = reduceMotion ? 0 : width > 0 ? 1 - min(1, away / width) : 1
        ZStack(alignment: .topLeading) {
            page()
                .geometryGroup()
                .overlay { Color.black.opacity(0.12 * covered).ignoresSafeArea().allowsHitTesting(false) }
                .offset(x: -width * 0.3 * covered)
                // Stays in its own column; beside a sidebar it would show through at the edge.
                .clipShape(ColumnShape())
                .allowsHitTesting(!showsChat)
                .accessibilityHidden(showsChat)
            chat()
                .background { if back != nil { CoveyColor.chatCanvas.padding(.bottom, -80) } }
                // Moves as one piece; otherwise the text field and glass buttons trail behind.
                .geometryGroup()
                .offset(x: away)
                .opacity(showsChat || !reduceMotion ? 1 : 0)
                .allowsHitTesting(showsChat)
                .accessibilityHidden(!showsChat)
            if showsChat, let back {
                Color.clear.frame(width: 18).frame(maxHeight: .infinity).contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 8, coordinateSpace: .global)
                        .onChanged { drag = max(0, $0.translation.width * (direction == .rightToLeft ? -1 : 1)) }
                        .onEnded { value in
                            let ends = value.predictedEndTranslation.width * (direction == .rightToLeft ? -1 : 1)
                            if ends > width / 2 { back() }
                            withAnimation(ImagePush.motion(reduceMotion: reduceMotion)) { drag = 0 }
                        })
                    .accessibilityHidden(true)
            }
        }
    }
}
