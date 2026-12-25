import SwiftUI

/// The way back to the end of the conversation. Size, place and motion are taken from a screen recording, frame by frame;
/// the arrow, its colour and the glass are Covey's own.
enum JumpToLatest {
    static let size: CGFloat = 36
    static let hitArea: CGFloat = 44
    /// Between the button and the composer below it.
    static let gap: CGFloat = 13.33
    /// It shows once the end is further away than this. The recording does not show the end itself;
    /// this follows from where the page slows down to.
    static let threshold: CGFloat = 34

    /// It comes out of the composer: smaller and lower, and see-through.
    static let hiddenScale: CGFloat = 0.6
    static let hiddenDrop: CGFloat = 9.6
    static let arrival = Animation.smooth(duration: 0.17)
    static let departure = Animation.smooth(duration: 0.23)

    /// What is left of the way in each frame after the tap; from there on each frame leaves the same part of it.
    private static let start = [1, 0.915, 0.789, 0.676, 0.583, 0.502, 0.433, 0.372]
    private static let pace = 0.86

    static func left(at time: Double) -> Double {
        let frame = max(0, time * 60), last = start.count - 1
        guard frame < Double(last) else { return start[last] * pow(pace, frame - Double(last)) }
        let index = Int(frame)
        return start[index] + (start[index + 1] - start[index]) * (frame - Double(index))
    }
}

struct JumpToLatestButton: View {
    let shown: Bool
    let value: String
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if shown {
                Button(action: action) {
                    Image(systemName: "arrow.down").font(.system(size: 15, weight: .semibold))
                }
                .buttonStyle(Look())
                .accessibilityLabel(L10n.text("回到最新消息"))
                .accessibilityValue(value)
                .accessibilityIdentifier("chat-jump-to-latest")
                .transition(.modifier(active: Hidden(amount: 1, still: reduceMotion), identity: Hidden(amount: 0, still: reduceMotion)))
            }
        }
        .frame(width: JumpToLatest.hitArea, height: JumpToLatest.hitArea)
        .animation(shown ? JumpToLatest.arrival : JumpToLatest.departure, value: shown)
    }

    private struct Look: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .foregroundStyle(CoveyColor.ink)
                .frame(width: JumpToLatest.size, height: JumpToLatest.size)
                .glassEffect(.regular, in: Circle())
                .frame(width: JumpToLatest.hitArea, height: JumpToLatest.hitArea)
                .contentShape(Rectangle())
                .opacity(configuration.isPressed ? 0.65 : 1)
        }
    }

    private struct Hidden: ViewModifier {
        let amount: CGFloat
        let still: Bool
        func body(content: Content) -> some View {
            content
                .scaleEffect(still ? 1 : 1 - (1 - JumpToLatest.hiddenScale) * amount)
                .offset(y: still ? 0 : JumpToLatest.hiddenDrop * amount)
                .opacity(1 - amount)
        }
    }
}
