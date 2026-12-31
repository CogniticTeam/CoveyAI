import SwiftUI

/// Line icons drawn for Covey on a shared 24-point grid with a 2-point round stroke, so the header,
/// composer, tab bar and drawer read as one set.
struct CoveyGlyph: View {
    enum Name { case menu, home, more, settings, microphone, plus, scan, search, compose, close, check, arrowUp, images, attach, options, back, temporary }

    let name: Name
    var filled = false
    var size: CGFloat = 24
    var weight: CGFloat = 2

    var body: some View {
        let scale = size / 24
        let style = StrokeStyle(lineWidth: weight / scale, lineCap: .round, lineJoin: .round)
        Canvas { context, _ in
            context.scaleBy(x: scale, y: scale)
            context.translateBy(x: 12, y: 12)
            draw(in: &context, style: style)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private func draw(in context: inout GraphicsContext, style: StrokeStyle) {
        switch name {
        case .menu:
            context.stroke(Self.lines([(-7.85, -3.85, 7.85, -3.85), (-7.85, 4.15, 1.85, 4.15)]), with: .foreground, style: style)
        case .home:
            let path = Self.house
            if filled { context.fill(path, with: .foreground) }
            context.stroke(path, with: .foreground, style: style)
        case .more:
            for (x, y) in [(-5.0, -5.0), (5.0, -5.0), (-5.0, 5.0), (5.0, 5.0)] {
                let radius = filled ? 4.15 : 4.15 - style.lineWidth / 2
                let dot = Path(ellipseIn: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
                if filled { context.fill(dot, with: .foreground) } else { context.stroke(dot, with: .foreground, style: style) }
            }
        case .settings:
            context.stroke(Self.gear, with: .foreground, style: style)
            context.stroke(Path(ellipseIn: CGRect(x: -3.25, y: -3.25, width: 6.5, height: 6.5)), with: .foreground, style: style)
        case .microphone:
            context.stroke(Self.microphone, with: .foreground, style: style)
        case .plus:
            context.stroke(Self.lines([(-8, 0, 8, 0), (0, -8, 0, 8)]), with: .foreground, style: style)
        case .scan:
            var corners = Path()
            for (x, y) in [(-1.0, -1.0), (1, -1), (1, 1), (-1, 1)] {
                corners.move(to: CGPoint(x: x * 8.2, y: y * 3.6))
                corners.addArc(tangent1End: CGPoint(x: x * 8.2, y: y * 8.2), tangent2End: CGPoint(x: x * 3.6, y: y * 8.2), radius: 2.9)
                corners.addLine(to: CGPoint(x: x * 3.6, y: y * 8.2))
            }
            context.stroke(corners, with: .foreground, style: style)
            context.stroke(Self.lines([(-4.6, 0, 4.6, 0)]), with: .foreground, style: style)
        case .temporary:
            // A round speech bubble, dashed all but its tail.
            let radius = 8.2, from = Angle.degrees(112), to = Angle.degrees(158)
            var tail = Path()
            tail.move(to: CGPoint(x: radius * cos(to.radians), y: radius * sin(to.radians)))
            tail.addArc(tangent1End: CGPoint(x: -8.6, y: 8.6), tangent2End: CGPoint(x: radius * cos(from.radians), y: radius * sin(from.radians)), radius: 1.4)
            tail.addLine(to: CGPoint(x: radius * cos(from.radians), y: radius * sin(from.radians)))
            context.stroke(tail, with: .foreground, style: style)
            var round = Path()
            round.addArc(center: .zero, radius: radius, startAngle: from, endAngle: to, clockwise: true)
            // Five dashes between the ends of the tail, each gap as wide as the next.
            let length = radius * 314 * .pi / 180, dash = 4.0, gap = (length - 5 * dash) / 6
            context.stroke(round, with: .foreground, style: StrokeStyle(lineWidth: style.lineWidth, lineCap: .round, dash: [dash, gap], dashPhase: dash))
        case .search:
            context.stroke(Path(ellipseIn: CGRect(x: -8.2, y: -7.65, width: 14.3, height: 14.3)), with: .foreground, style: style)
            context.stroke(Self.lines([(4.3, 4.9, 8.35, 9)]), with: .foreground, style: style)
        case .compose:
            context.stroke(Self.compose, with: .foreground, style: style)
        case .close:
            context.stroke(Self.lines([(-5.5, -5.5, 5.5, 5.5), (5.5, -5.5, -5.5, 5.5)]), with: .foreground, style: style)
        case .check:
            var path = Path()
            path.move(to: CGPoint(x: -5.2, y: 0.6)); path.addLine(to: CGPoint(x: -1.8, y: 4.6)); path.addLine(to: CGPoint(x: 5.2, y: -4.6))
            context.stroke(path, with: .foreground, style: style)
        case .images:
            // Two prints squared up like the rest of the set; the back one shows only past the front one's edge.
            let front = Self.card(CGRect(x: -8.7, y: -4.5, width: 13.4, height: 13.4))
            let back = Self.card(CGRect(x: -4.3, y: -8.7, width: 13, height: 13))
            var behind = context
            behind.clip(to: front.strokedPath(StrokeStyle(lineWidth: style.lineWidth + 3.4, lineJoin: .round)).union(front), options: .inverse)
            if filled { behind.fill(back, with: .foreground) } else { behind.stroke(back, with: .foreground, style: style) }
            var hill = Path()
            hill.move(to: CGPoint(x: -6.4, y: 6)); hill.addLine(to: CGPoint(x: -3.3, y: 2.4))
            hill.addLine(to: CGPoint(x: -0.6, y: 5.2)); hill.addLine(to: CGPoint(x: 2.4, y: 5.2))
            let sun = Path(ellipseIn: CGRect(x: -0.6, y: -1.7, width: 2.8, height: 2.8))
            if filled {
                var solid = context
                solid.clip(to: hill.strokedPath(style).union(sun), options: .inverse)
                solid.fill(front.union(front.strokedPath(style)), with: .foreground)
            } else {
                context.stroke(front, with: .foreground, style: style)
                context.stroke(hill, with: .foreground, style: style)
                context.fill(sun, with: .foreground)
            }
        case .attach:
            context.stroke(Self.clip, with: .foreground, style: style)
        case .back:
            var path = Path()
            path.move(to: CGPoint(x: 3.2, y: -7)); path.addLine(to: CGPoint(x: -3.8, y: 0)); path.addLine(to: CGPoint(x: 3.2, y: 7))
            context.stroke(path, with: .foreground, style: style)
        case .options:
            context.stroke(Self.lines([(-8.2, -4.4, -0.4, -4.4), (6.6, -4.4, 8.2, -4.4), (-8.2, 4.4, -6.6, 4.4), (0.4, 4.4, 8.2, 4.4)]), with: .foreground, style: style)
            for (x, y) in [(3.1, -4.4), (-3.1, 4.4)] {
                context.stroke(Path(ellipseIn: CGRect(x: x - 2.7, y: y - 2.7, width: 5.4, height: 5.4)), with: .foreground, style: style)
            }
        case .arrowUp:
            var path = Path()
            path.move(to: CGPoint(x: -5.6, y: -1.2)); path.addLine(to: CGPoint(x: 0, y: -6.8)); path.addLine(to: CGPoint(x: 5.6, y: -1.2))
            path.move(to: CGPoint(x: 0, y: -6.6)); path.addLine(to: CGPoint(x: 0, y: 7))
            context.stroke(path, with: .foreground, style: style)
        }
    }

    private static func lines(_ segments: [(CGFloat, CGFloat, CGFloat, CGFloat)]) -> Path {
        var path = Path()
        for (x0, y0, x1, y1) in segments {
            path.move(to: CGPoint(x: x0, y: y0)); path.addLine(to: CGPoint(x: x1, y: y1))
        }
        return path
    }

    private static func rounded(_ points: [CGPoint], _ radius: (Int) -> CGFloat) -> Path {
        var path = Path()
        guard let first = points.first, let last = points.last else { return path }
        path.move(to: CGPoint(x: (first.x + last.x) / 2, y: (first.y + last.y) / 2))
        for (index, point) in points.enumerated() {
            path.addArc(tangent1End: point, tangent2End: points[(index + 1) % points.count], radius: radius(index))
        }
        path.closeSubpath()
        return path
    }

    private static func card(_ rect: CGRect) -> Path { Path(roundedRect: rect, cornerRadius: 3.6, style: .continuous) }

    /// A paper clip standing upright.
    private static let clip: Path = {
        var path = Path()
        path.move(to: CGPoint(x: -6.4, y: -3.4))
        path.addLine(to: CGPoint(x: -6.4, y: 3.6))
        path.addArc(center: CGPoint(x: 0, y: 3.6), radius: 6.4, startAngle: .degrees(180), endAngle: .zero, clockwise: true)
        path.addLine(to: CGPoint(x: 6.4, y: -5.4))
        path.addArc(center: CGPoint(x: 2.1, y: -5.4), radius: 4.3, startAngle: .zero, endAngle: .degrees(180), clockwise: true)
        path.addLine(to: CGPoint(x: -2.2, y: 3.4))
        path.addArc(center: CGPoint(x: 0, y: 3.4), radius: 2.2, startAngle: .degrees(180), endAngle: .zero, clockwise: true)
        path.addLine(to: CGPoint(x: 2.2, y: -3.2))
        return path
    }()

    private static let house: Path = {
        var path = Path()
        path.move(to: CGPoint(x: 2.5, y: 7.75))
        path.addLine(to: CGPoint(x: 2.5, y: 4.55))
        path.addArc(center: CGPoint(x: 0, y: 4.55), radius: 2.5, startAngle: .zero, endAngle: .degrees(180), clockwise: true)
        path.addLine(to: CGPoint(x: -2.5, y: 7.75))
        path.addArc(tangent1End: CGPoint(x: -8.4, y: 7.75), tangent2End: CGPoint(x: -8.4, y: -4), radius: 1.9)
        path.addArc(tangent1End: CGPoint(x: -8.4, y: -3.1), tangent2End: CGPoint(x: 0, y: -9.4), radius: 2.6)
        path.addArc(tangent1End: CGPoint(x: 0, y: -9.4), tangent2End: CGPoint(x: 8.4, y: -3.1), radius: 2.9)
        path.addArc(tangent1End: CGPoint(x: 8.4, y: -3.1), tangent2End: CGPoint(x: 8.4, y: 7.75), radius: 2.6)
        path.addArc(tangent1End: CGPoint(x: 8.4, y: 7.75), tangent2End: CGPoint(x: 2.5, y: 7.75), radius: 1.9)
        path.closeSubpath()
        return path
    }()

    private static let gear: Path = {
        let points = (0..<6).flatMap { tooth -> [CGPoint] in
            let middle = -90 + Double(tooth) * 60
            return [(-12.0, 9.85), (12.0, 9.85), (30.0, 6.9)].map { offset, radius in
                let angle = (middle + offset) * .pi / 180
                return CGPoint(x: cos(angle) * radius, y: sin(angle) * radius)
            }
        }
        return rounded(points) { $0 % 3 == 2 ? 0.9 : 1.3 }
    }()

    private static let microphone: Path = {
        var path = Path()
        path.addRoundedRect(in: CGRect(x: -3.9, y: -9.85, width: 7.8, height: 12.3), cornerSize: CGSize(width: 3.9, height: 3.9))
        path.move(to: CGPoint(x: -7.5, y: 1.55))
        path.addArc(center: CGPoint(x: 0, y: -1.6), radius: 8.13, startAngle: .degrees(157.2), endAngle: .degrees(22.8), clockwise: true)
        path.move(to: CGPoint(x: 0, y: 6.6)); path.addLine(to: CGPoint(x: 0, y: 9.85))
        return path
    }()

    private static let compose: Path = {
        var path = Path()
        path.move(to: CGPoint(x: -1.1, y: -7.9))
        path.addLine(to: CGPoint(x: -4.4, y: -7.9))
        path.addArc(tangent1End: CGPoint(x: -7.9, y: -7.9), tangent2End: CGPoint(x: -7.9, y: 0), radius: 3)
        path.addArc(tangent1End: CGPoint(x: -7.9, y: 7.9), tangent2End: CGPoint(x: 0, y: 7.9), radius: 3)
        path.addArc(tangent1End: CGPoint(x: 7.9, y: 7.9), tangent2End: CGPoint(x: 7.9, y: 0), radius: 3)
        path.addLine(to: CGPoint(x: 7.9, y: 1.5))
        // Pencil
        path.move(to: CGPoint(x: -3, y: 2.9))
        path.addLine(to: CGPoint(x: -2.2, y: -0.3))
        path.addLine(to: CGPoint(x: 4.8, y: -7.2))
        path.addArc(center: CGPoint(x: 6.2, y: -5.8), radius: 1.98, startAngle: .degrees(225), endAngle: .degrees(45), clockwise: false)
        path.addLine(to: CGPoint(x: 0.6, y: 2.3))
        path.closeSubpath()
        return path
    }()
}

/// The icons under a reply. They are drawn on a 60-unit grid, three units to a point, with a 1.47-point round stroke,
/// and measured from the same picture as the row itself: 20-point icons whose middles are 30 points apart.
struct ReplyGlyph: View {
    enum Name { case copy, copied, up, down, speak, stop, share, more }

    let name: Name
    var filled = false
    var size: CGFloat = 20

    var body: some View {
        let scale = size / 60
        Canvas { context, _ in
            context.scaleBy(x: scale, y: scale)
            draw(in: &context)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private static let line = StrokeStyle(lineWidth: 4.4, lineCap: .round, lineJoin: .round)

    private func draw(in context: inout GraphicsContext) {
        switch name {
        case .copy: context.stroke(Self.copy, with: .foreground, style: Self.line)
        case .copied: context.stroke(Self.check, with: .foreground, style: Self.line)
        case .up, .down:
            if name == .down {
                context.translateBy(x: 60, y: 59.9)
                context.rotate(by: .degrees(180))
            }
            if filled {
                var palm = context
                palm.clip(to: Path(CGRect(x: 20.9, y: 0, width: 40, height: 60)))
                palm.fill(Self.hand, with: .foreground)
            }
            context.stroke(Self.hand, with: .foreground, style: Self.line)
            context.stroke(Self.cuff, with: .foreground, style: Self.line)
        case .speak: context.stroke(Self.speaker, with: .foreground, style: Self.line)
        case .stop: context.fill(Path(roundedRect: CGRect(x: 14, y: 14, width: 32, height: 32), cornerRadius: 7, style: .continuous), with: .foreground)
        case .share: context.stroke(Self.share, with: .foreground, style: Self.line)
        case .more:
            for x in [14.4, 30, 45.6] {
                context.fill(Path(ellipseIn: CGRect(x: x - 4.45, y: 25.55, width: 8.9, height: 8.9)), with: .foreground)
            }
        }
    }

    /// A line through corners, each rounded by its own radius.
    private static func outline(_ corners: [(x: CGFloat, y: CGFloat, r: CGFloat)], closed: Bool = false) -> Path {
        var path = Path()
        let points = corners.map { CGPoint(x: $0.x, y: $0.y) }
        guard let first = points.first, let last = points.last else { return path }
        if closed {
            path.move(to: CGPoint(x: (first.x + last.x) / 2, y: (first.y + last.y) / 2))
            for index in points.indices {
                path.addArc(tangent1End: points[index], tangent2End: points[(index + 1) % points.count], radius: corners[index].r)
            }
            path.closeSubpath()
        } else {
            path.move(to: first)
            for index in points.indices.dropFirst().dropLast() {
                path.addArc(tangent1End: points[index], tangent2End: points[index + 1], radius: corners[index].r)
            }
            path.addLine(to: last)
        }
        return path
    }

    private static let copy: Path = {
        var path = outline([(9.9, 21, 6.1), (39, 21, 6.1), (39, 50.1, 6.1), (9.9, 50.1, 6.1)], closed: true)
        path.addPath(outline([(20.5, 21, 0), (20.5, 9.8, 6.1), (50.1, 9.8, 6.1), (50.1, 39.1, 6.1), (39, 39.1, 0)]))
        return path
    }()

    private static let check = outline([(13.5, 31.5, 0), (25, 43, 0), (47, 17.5, 0)])

    private static let hand = outline([(12.1, 25.4, 6.45), (23.3, 25.6, 4.45), (31.9, 10.1, 0.85), (40.85, 11.6, 5.5), (36.7, 25.3, 0),
                                       (50.75, 25.4, 7.2), (43.1, 49.7, 5.3), (12.1, 50.3, 7.15)], closed: true)
    private static let cuff = outline([(20.9, 25.5, 0), (21, 49, 5.7), (27.6, 50, 0)])

    private static let speaker: Path = {
        var path = outline([(6.5, 20, 3), (16.9, 20, 3.5), (30, 8.6, 2.2), (30, 51.2, 2.2), (16.9, 39.9, 3.5), (6.5, 39.9, 3)], closed: true)
        path.move(to: CGPoint(x: 39.4, y: 21.9)); path.addQuadCurve(to: CGPoint(x: 39.4, y: 38.4), control: CGPoint(x: 45.6, y: 29.9))
        path.move(to: CGPoint(x: 49, y: 18.9)); path.addQuadCurve(to: CGPoint(x: 49, y: 41.1), control: CGPoint(x: 58.2, y: 30))
        return path
    }()

    private static let share: Path = {
        var path = outline([(12.1, 32.4, 0), (12.1, 47.9, 6.4), (47.9, 47.9, 6.4), (47.9, 32.4, 0)])
        path.addPath(outline([(20.4, 21.7, 0), (30, 12.3, 0), (39.6, 21.7, 0)]))
        path.addPath(outline([(30, 12.4, 0), (30, 35.1, 0)]))
        return path
    }()
}

/// One place in the row under a reply. The whole step to the next icon can be touched, 44 points high.
struct ReplyActionLabel: View {
    let name: ReplyGlyph.Name
    var selected = false
    /// Grows with the text above the usual size, as far as the row still fits a phone.
    @ScaledMetric(relativeTo: .body) private var scale = 1.0
    var body: some View {
        let scale = min(max(scale, 1), 1.5)
        ReplyGlyph(name: name, filled: selected, size: 20 * scale)
            .foregroundStyle(selected ? CoveyColor.ink : CoveyColor.stone)
            .frame(width: Self.step * scale, height: 44)
            .contentShape(Rectangle())
    }
    static let step: CGFloat = 30
    /// Moves the row out so that the first icon, not the edge of its button, lines up with the text.
    static let inset: CGFloat = -6
    /// Takes up part of the gap above, as the 44-point height already leaves room there.
    static let rise: CGFloat = -8
}

/// Small two-tone pictures for the cards on the More page, all inside a 28-point box.
struct CoveyCardArt: View {
    enum Name { case library, images, voice, memory, plan, scan }
    let name: Name

    var body: some View {
        Canvas { context, _ in draw(in: &context) }
            .frame(width: 28, height: 28)
            .accessibilityHidden(true)
    }

    private func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat, turn: Double = 0) -> Path {
        let rect = CGRect(x: x, y: y, width: w, height: h)
        let path = Path(roundedRect: rect, cornerRadius: r, style: .continuous)
        guard turn != 0 else { return path }
        return path.applying(CGAffineTransform(translationX: rect.midX, y: rect.midY).rotated(by: turn * .pi / 180).translatedBy(x: -rect.midX, y: -rect.midY))
    }

    private func color(_ hex: UInt32) -> GraphicsContext.Shading {
        .color(Color(red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255))
    }

    private func line(_ points: [CGPoint], _ width: CGFloat, _ hex: UInt32, in context: inout GraphicsContext) {
        var path = Path(); path.addLines(points)
        context.stroke(path, with: color(hex), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    private func draw(in context: inout GraphicsContext) {
        switch name {
        case .library:
            context.fill(box(11, 2.3, 13.6, 18, 3.4, turn: 13), with: color(0xF2A24B))
            context.fill(box(2.6, 6.4, 18.6, 19.8, 4, turn: -4), with: color(0xF9D65C))
            line([CGPoint(x: 7.4, y: 13.6), CGPoint(x: 16, y: 13)], 1.8, 0xFCEBA8, in: &context)
            line([CGPoint(x: 7.7, y: 18), CGPoint(x: 13.4, y: 17.6)], 1.8, 0xFCEBA8, in: &context)
        case .images:
            context.fill(box(9, 2.4, 16.8, 17.4, 4, turn: 4), with: color(0x4294DC))
            let front = box(2.4, 7.4, 18, 18.4, 4, turn: -6)
            context.fill(front, with: color(0x6CC5EA))
            var clipped = context
            clipped.clip(to: front)
            var hill = Path()
            hill.addLines([CGPoint(x: 0, y: 24), CGPoint(x: 7.8, y: 16.6), CGPoint(x: 20.6, y: 26.6), CGPoint(x: 0, y: 28)])
            clipped.fill(hill, with: color(0xFAE699))
            clipped.stroke(hill, with: color(0xFAE699), style: StrokeStyle(lineWidth: 2, lineJoin: .round))
            context.fill(Path(ellipseIn: CGRect(x: 11.2, y: 10.4, width: 5.4, height: 5.4)), with: color(0xFEF5DB))
        case .voice:
            for (x, h, hex) in [(CGFloat(4.6), CGFloat(7), UInt32(0x6FD88F)), (9.3, 15, 0x4FAF46), (14, 21, 0x6FD88F), (18.7, 12, 0x4FAF46), (23.4, 6, 0x6FD88F)] {
                line([CGPoint(x: x, y: 14 - h / 2), CGPoint(x: x, y: 14 + h / 2)], 2.8, hex, in: &context)
            }
        case .memory:
            for (y, x) in [(CGFloat(8.2), CGFloat(17.4)), (19.8, 11.6)] {
                line([CGPoint(x: 4.8, y: y), CGPoint(x: 23.2, y: y)], 2.2, 0x7E47D8, in: &context)
                context.fill(Path(ellipseIn: CGRect(x: x - 4.5, y: y - 4.5, width: 9, height: 9)), with: color(0xA45CF8))
                context.fill(Path(ellipseIn: CGRect(x: x - 2.4, y: y - 2.4, width: 4.8, height: 4.8)), with: color(0xDCC3FA))
            }
        case .plan:
            context.fill(box(2.4, 5, 23.2, 18, 4.4), with: color(0xF08BA9))
            context.fill(Path(CGRect(x: 2.4, y: 9.4, width: 23.2, height: 3.8)), with: color(0xD65F83))
            line([CGPoint(x: 6.8, y: 18.2), CGPoint(x: 11.6, y: 18.2)], 2, 0xFCE3EA, in: &context)
        case .scan:
            for turn in 0..<4 {
                var corner = Path()
                corner.move(to: CGPoint(x: -10, y: -4.4)); corner.addLine(to: CGPoint(x: -10, y: -7))
                corner.addArc(tangent1End: CGPoint(x: -10, y: -10), tangent2End: CGPoint(x: -7, y: -10), radius: 3)
                corner.addLine(to: CGPoint(x: -4.4, y: -10))
                context.stroke(corner.applying(CGAffineTransform(translationX: 14, y: 14).rotated(by: CGFloat(turn) * .pi / 2)),
                               with: color(0x35B7A5), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
            }
            line([CGPoint(x: 7.4, y: 14), CGPoint(x: 20.6, y: 14)], 2.4, 0x8ADDD0, in: &context)
        }
    }
}
