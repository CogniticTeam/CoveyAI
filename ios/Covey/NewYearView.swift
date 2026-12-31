import SwiftUI

/// The New Year in the app: the time left under the welcome of a new chat on 31 December, and one quiet full-screen moment.
/// The same picture as on Desktop and the web (components/season). See Services/NewYear.swift.
@MainActor
final class NewYearClock: ObservableObject {
    static let shared = NewYearClock()

    @Published private(set) var phase = NewYear.Phase.waiting
    @Published private(set) var isOn = true
    private var offset: TimeInterval = 0
    private var askedAt: Date?
    private var fixed = false
    private static let offKey = "covey.newYear.2027.off"

    private init() {
        isOn = !UserDefaults.standard.bool(forKey: Self.offKey)
        #if DEBUG
        // "--new-year-now=<seconds since 1970>": that moment is now.
        if let value = CommandLine.arguments.first(where: { $0.hasPrefix("--new-year-now=") })?.split(separator: "=").last, let time = TimeInterval(value) {
            offset = time - Date().timeIntervalSince1970
            fixed = true
            isOn = true
        }
        #endif
    }

    var now: Date { Date().addingTimeInterval(offset) }
    /// What the views show: nothing while it is switched off.
    var shown: NewYear.Phase { isOn ? phase : .waiting }

    /// Runs while the app is on screen. A phone that slept through midnight starts it again and finds the right phase.
    func run(ask: @escaping () async -> (offset: TimeInterval, isOn: Bool)?) async {
        while !Task.isCancelled {
            // Long over by any clock: no request, for good.
            guard Date() < Date(timeIntervalSince1970: 1_799_539_200) || fixed else { return }
            if !fixed, askedAt.map({ Date().timeIntervalSince($0) > 600 || $0 > Date() }) ?? true {
                askedAt = Date()
                if let answer = await ask() {
                    offset = answer.offset
                    if isOn != answer.isOn { isOn = answer.isOn; UserDefaults.standard.set(!isOn, forKey: Self.offKey) }
                }
            }
            let next = NewYear.phase(at: now)
            if next != phase { phase = next }
            var wait: TimeInterval = 60
            switch next {
            case .over: return
            case .waiting: wait = min(60, NewYear.day(2026, 12, 31, in: .current).timeIntervalSince(now) + 0.01)
            case .countdown(let left): wait = NewYear.day(2027, 1, 1, in: .current).timeIntervalSince(now) - Double(left - 1) + 0.005
            case .greeting: break
            }
            do { try await Task.sleep(for: .seconds(max(0.01, wait))) } catch { return }
        }
    }

    // Once per account on this phone.
    private func key(_ owner: String) -> String { "covey.newYear.2027.seen|" + owner }
    func seen(_ owner: String) -> Bool { UserDefaults.standard.bool(forKey: key(owner)) }
    func markSeen(_ owner: String) { UserDefaults.standard.set(true, forKey: key(owner)) }
}

/// Under the welcome of an empty chat, on 31 December only.
struct NewYearCountdown: View {
    @ObservedObject private var clock = NewYearClock.shared

    var body: some View {
        if case .countdown(let left) = clock.shown {
            HStack(spacing: 8) {
                Text(L10n.text("距离 2027 年"))
                Text(verbatim: NewYear.text(left)).monospacedDigit().environment(\.layoutDirection, .leftToRight)
            }
            .font(.subheadline)
            .foregroundStyle(CoveyColor.stone)
            .padding(.top, 6)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.updatesFrequently)
            .accessibilityIdentifier("new-year-countdown")
        }
    }
}

/// 2026 turning into 2027, with the Covey mark as its zero. Its three cuts are the same wave, one step apart, so they can flow:
/// one step for every second; at midnight they leave the disc, run over the digits and take the 6 with them.
/// Digits: Instrument Sans SemiBold (OFL). Waves: design/covey-logo-4/src/flow.mjs.
private struct YearMark: View {
    /// When the last second began, or the year turned.
    let since: Date
    let turned: Bool
    let still: Bool

    private static let step = 22.0, steps = 9.0, angle = 28 * Double.pi / 180
    private static let two = path("M 3.65 91.78 V 79.22 Q 16.05 69.04 24.39 61.58 Q 32.72 54.12 37.68 48.36 Q 42.65 42.61 44.78 37.84 Q 46.91 33.08 46.91 28.38 Q 46.91 22.3 43.5 18.89 Q 40.09 15.49 34.05 15.49 Q 27.77 15.49 23.76 19.22 Q 19.74 22.95 18.81 29.64 H 2.84 Q 4.14 17.39 12.63 10.2 Q 21.12 3 34.78 3 Q 48.28 3 55.99 10.01 Q 63.69 17.03 63.69 29.43 Q 63.69 35.55 61.56 41.35 Q 59.43 47.15 54.55 53.39 Q 49.66 59.64 41.41 67.11 Q 33.16 74.59 20.88 84.12 L 17.11 79.3 H 65.31 V 91.78 Z")
    private static let six = path("M 39.24 93 Q 22.58 93 13.52 81.75 Q 4.46 70.5 4.46 49.7 Q 4.46 35.15 8.82 24.69 Q 13.18 14.23 21.24 8.61 Q 29.31 3 40.26 3 Q 52.5 3 60.32 9.65 Q 68.15 16.3 69.89 28.01 H 53.92 Q 53.15 21.93 49.44 18.71 Q 45.73 15.49 40.14 15.49 Q 30.61 15.49 25.84 23.68 Q 21.08 31.86 21.08 48.73 V 56.64 L 17.64 55.54 Q 18.89 49.74 22.42 45.49 Q 25.95 41.23 31.26 38.9 Q 36.57 36.57 43.01 36.57 Q 51.45 36.57 57.79 40.07 Q 64.14 43.58 67.68 49.89 Q 71.23 56.19 71.23 64.62 Q 71.23 73.18 67.26 79.58 Q 63.28 85.99 56.11 89.49 Q 48.93 93 39.24 93 Z M 38.47 80.51 Q 45.36 80.51 49.86 76.38 Q 54.36 72.24 54.36 64.66 Q 54.36 56.96 49.84 52.89 Q 45.32 48.81 38.23 48.81 Q 31.18 48.81 26.37 52.78 Q 21.57 56.76 21.57 64.14 Q 21.57 69.16 23.86 72.85 Q 26.15 76.54 29.98 78.53 Q 33.81 80.51 38.47 80.51 Z")
    private static let seven = path("M 18.73 91.78 Q 20.51 71.03 28.8 51.43 Q 37.09 31.82 51.08 13.99 L 51.28 16.7 H 2.92 V 4.22 H 65.68 V 15.57 Q 56.92 28.18 50.66 40.54 Q 44.39 52.91 40.7 65.53 Q 37.01 78.16 35.96 91.78 Z")
    private static let cuts = [-steps, 0].flatMap { round in [27.0, 49, 71].map { wave($0 + round * step) } }
    private static let before = wave(27 - step), leading = wave(71)
    static let turn = 3.0

    private static func at(_ x: Double, _ y: Double) -> CGPoint {
        CGPoint(x: 48 + (x - 48) * cos(angle) + (y - 48) * sin(angle), y: 48 - (x - 48) * sin(angle) + (y - 48) * cos(angle))
    }
    /// One cut, continued with the same wave on both sides of the disc.
    private static func wave(_ y: Double) -> Path {
        var path = Path()
        let rise = 12.0
        for part in -3...3 {
            let x = 124 * Double(part), base = y - rise * 2.4 * Double(part)
            if part == -3 { path.move(to: at(x - 14, base + rise)) }
            path.addCurve(to: at(x + 48, base - rise * 0.2), control1: at(x + 18, base + rise), control2: at(x + 28, base - rise))
            path.addCurve(to: at(x + 110, base - rise * 1.4), control1: at(x + 68, base + rise * 0.6), control2: at(x + 78, base - rise * 1.4))
        }
        return path
    }
    /// Only what the three outlines use: M, L, H, V, Q and Z with absolute numbers.
    private static func path(_ text: String) -> Path {
        var path = Path(), command: Character = "M", numbers: [Double] = []
        func draw() {
            let last = path.currentPoint ?? .zero
            switch command {
            case "M": path.move(to: CGPoint(x: numbers[0], y: numbers[1]))
            case "L": path.addLine(to: CGPoint(x: numbers[0], y: numbers[1]))
            case "H": path.addLine(to: CGPoint(x: numbers[0], y: last.y))
            case "V": path.addLine(to: CGPoint(x: last.x, y: numbers[0]))
            case "Q": path.addQuadCurve(to: CGPoint(x: numbers[2], y: numbers[3]), control: CGPoint(x: numbers[0], y: numbers[1]))
            default: path.closeSubpath()
            }
            numbers = []
        }
        for part in text.split(separator: " ") {
            if let value = Double(part) { numbers.append(value) } else { command = Character(String(part)); if command == "Z" { draw() }; continue }
            if numbers.count == ["Q": 4, "H": 1, "V": 1][command, default: 2] { draw() }
        }
        return path
    }

    var body: some View {
        TimelineView(.animation(paused: still)) { frame in
            Canvas { context, size in draw(in: &context, size: size, after: still ? .infinity : max(0, frame.date.timeIntervalSince(since))) }
        }
        .aspectRatio(308 / 96, contentMode: .fit)
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityHidden(true)
    }

    private func draw(in context: inout GraphicsContext, size: CGSize, after time: TimeInterval) {
        let t = min(1, time / (turned ? Self.turn : 0.62))
        let eased = t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
        let moved = (turned ? eased * Self.steps : t < 1 ? 1 - pow(1 - t, 3) : 0) * Self.step
        // The cuts reach over the digits only while they pass, and close again behind them.
        let radius = 45.5 + (turned && t < 1 ? 290 * pow(max(0, sin(.pi * min(1, t * 1.02))), 0.8) : 0)
        let shift = CGAffineTransform(translationX: moved * sin(Self.angle), y: moved * cos(Self.angle))
        context.scaleBy(x: size.width / 308, y: size.width / 308)
        context.translateBy(x: 68, y: 0)
        context.drawLayer { layer in
            let ink = GraphicsContext.Shading.color(CoveyColor.ink)
            layer.fill(Self.two.applying(.init(translationX: -70, y: 0)), with: ink)
            layer.fill(Path(ellipseIn: CGRect(x: 3, y: 3, width: 90, height: 90)), with: ink)
            layer.fill(Self.two.applying(.init(translationX: 99, y: 0)), with: ink)
            if turned {
                for (digit, x, far) in [(Self.six, 167.0, 1500.0), (Self.seven, 168.0, -900.0)] {
                    var side = Self.leading
                    side.addLine(to: Self.at(482, far)); side.addLine(to: Self.at(-386, far)); side.closeSubpath()
                    layer.drawLayer { part in
                        part.clip(to: side.applying(shift))
                        part.fill(digit.applying(.init(translationX: x, y: 0)), with: ink)
                    }
                }
            } else {
                layer.fill(Self.six.applying(.init(translationX: 167, y: 0)), with: ink)
            }
            layer.clip(to: Path(ellipseIn: CGRect(x: 48 - radius, y: 48 - radius, width: radius * 2, height: radius * 2)))
            layer.blendMode = .destinationOut
            for cut in Self.cuts + (turned ? [] : [Self.before]) { layer.stroke(cut.applying(shift), with: .color(.black), lineWidth: 6) }
        }
    }
}

private struct NewYearScene: View {
    /// Seconds still to go; nil once the year has turned.
    let left: Int?
    let name: String?
    let giftUntil: Date?
    let still: Bool
    let close: () -> Void
    @State private var since = Date()
    @State private var words = false

    private var gift: String? {
        guard let giftUntil, NewYear.phase(at: giftUntil) == .over else { return nil }
        return giftUntil.formatted(.dateTime.month(.wide).day().locale(L10n.locale))
    }
    private var greeting: String { name.map { L10n.text("\($0)，新年快乐") } ?? L10n.text("新年快乐") }

    var body: some View {
        ZStack {
            CoveyColor.paper.ignoresSafeArea()
            VStack(spacing: 36) {
                YearMark(since: since, turned: left == nil, still: still).frame(maxWidth: 460)
                VStack(spacing: 10) {
                    if let left {
                        Text(verbatim: "\(left)").font(.title.weight(.medium)).monospacedDigit().foregroundStyle(CoveyColor.stone).accessibilityHidden(true)
                    } else {
                        Text(greeting).font(.title2.weight(.semibold)).foregroundStyle(CoveyColor.ink).comesUp(words, 0)
                        Text(L10n.text("谢谢你和 Covey 一起走过 2026。")).font(.callout).foregroundStyle(CoveyColor.stone).comesUp(words, 0.25)
                        if let gift {
                            Text(L10n.text("一份新年心意：Pro 免费使用至 \(gift)")).font(.footnote).foregroundStyle(CoveyColor.stone).comesUp(words, 0.5)
                        }
                    }
                }
                .multilineTextAlignment(.center)
                .frame(maxWidth: 460, minHeight: 130, alignment: .top)
            }
            .padding(.horizontal, 32)
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: close)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
        .accessibilityAction(named: L10n.text("关闭"), close)
        .accessibilityIdentifier(left == nil ? "new-year-greeting" : "new-year-seconds")
        .onChange(of: left) { since = Date() }
        .task(id: left == nil) {
            guard left == nil else { return }
            if !still { try? await Task.sleep(for: .seconds(2.1)) }
            withAnimation(still ? nil : .easeOut(duration: 0.6)) { words = true }
            UIAccessibility.post(notification: .announcement, argument: greeting)
        }
    }
}

private extension View {
    func comesUp(_ shown: Bool, _ delay: Double) -> some View {
        opacity(shown ? 1 : 0).offset(y: shown ? 0 : 8).animation(.easeOut(duration: 0.6).delay(delay), value: shown)
    }
}

/// Opens by itself once per account, and only when nothing is being written, spoken, generated or answered.
private struct NewYearMoment: ViewModifier {
    @ObservedObject private var clock = NewYearClock.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var keyboardVisible = false
    @State private var isOpen = false
    /// Closed during the last seconds: the greeting still comes, the seconds do not.
    @State private var skipped = false
    let isCalm: Bool, owner: String, name: String?, giftUntil: Date?
    let isCovered: @MainActor () -> Bool

    private var left: Int? { if case .countdown(let left) = clock.shown { left } else { nil } }
    private var greets: Bool { clock.shown == .greeting }
    private var mayOpen: Bool {
        guard isCalm, !keyboardVisible, !isOpen else { return false }
        if greets { return !clock.seen(owner) }
        return left.map { (2...10).contains($0) } == true && !skipped
    }

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(isOpen)
            .overlay {
                if isOpen, greets || left != nil {
                    NewYearScene(left: left, name: name, giftUntil: giftUntil, still: reduceMotion, close: close).transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.35), value: isOpen)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardVisible = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in keyboardVisible = false }
            .task(id: mayOpen) {
                while mayOpen, !Task.isCancelled {
                    if greets { do { try await Task.sleep(for: .seconds(1.5)) } catch { return } }
                    if !isCovered(), !AppUpdateNotice.shared.isAsking { isOpen = true; return }
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                }
            }
            .task(id: isOpen && greets) {
                guard isOpen, greets else { return }
                do { try await Task.sleep(for: .seconds(2.5)) } catch { return }
                clock.markSeen(owner)
                do { try await Task.sleep(for: .seconds(8.5)) } catch { return }
                isOpen = false
            }
            .onChange(of: greets || left != nil) { _, present in if !present { isOpen = false } }
    }

    private func close() {
        if greets { clock.markSeen(owner) } else { skipped = true }
        isOpen = false
    }
}

extension View {
    func coveyNewYear(isCalm: Bool, owner: String, name: String?, giftUntil: Date?, isCovered: @escaping @MainActor () -> Bool) -> some View {
        modifier(NewYearMoment(isCalm: isCalm, owner: owner, name: name, giftUntil: giftUntil, isCovered: isCovered))
    }
}
