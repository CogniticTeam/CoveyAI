import SwiftUI

/// From the launch screen to the first page. The launch screen shows the mark standing still; here its waves set off
/// while Covey starts, and as soon as the home page is ready the mark flies to its place there. The app is never held
/// back for it: the page underneath can be used from the moment the mark leaves.
struct OpeningView: View {
    enum Way: Equatable {
        case waiting
        case home
        /// To a page without the mark, such as the first-run questions.
        case elsewhere
    }

    /// As wide as on the launch screen, see LaunchMark in the asset catalog.
    static let markSize: CGFloat = 58

    let way: Way
    let finished: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject private var home = HomeMark.shared
    @State private var leaving = false
    @State private var target: CGRect?
    private let flow = MarkFlow.shared

    var body: some View {
        GeometryReader { geometry in
            let window = geometry.frame(in: .global)
            let place = leaving ? target.map { $0.offsetBy(dx: -window.minX, dy: -window.minY) } : nil
            FlowingMark(flow: flow)
                .frame(width: place?.width ?? Self.markSize, height: place?.height ?? Self.markSize)
                .position(x: place?.midX ?? geometry.size.width / 2, y: place?.midY ?? geometry.size.height / 2)
                .opacity(leaving && place == nil ? 0 : 1)
        }
        .background(CoveyColor.paper.opacity(leaving ? 0 : 1).animation(SignInMotion.cover, value: leaving))
        .ignoresSafeArea()
        .allowsHitTesting(!leaving)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Covey")
        .accessibilityIdentifier("startup-logo")
        .accessibilityHidden(leaving)
        .onAppear {
            flow.start()
            home.expect()
        }
        .task(id: way) { await leave() }
    }

    private func leave() async {
        guard way != .waiting, !leaving else { return }
        if way == .home, !reduceMotion {
            // The home page has only just been built; its mark says where it stands after the next layout.
            for _ in 0..<12 where home.frame == nil { try? await Task.sleep(for: .milliseconds(16)) }
            target = home.frame
        }
        flow.settle()
        home.approach()
        withAnimation(reduceMotion ? SignInMotion.cover : SignInMotion.travel) { leaving = true }
        try? await Task.sleep(for: .seconds(SignInMotion.exit - 0.08))
        home.land()
        finished()
    }
}
