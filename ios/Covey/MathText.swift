import SwiftUI
import UIKit

/// Marks the one character that stands for a formula in styled text. For a reply that is being written it counts like any
/// other character, so a formula comes in whole, with the piece of text it belongs to.
enum MathFormulaAttribute: AttributedStringKey {
    typealias Value = MathMarkup.Formula
    static let name = "covey.formula"
}

/// Text with formulas in its lines. One that is wider than a narrow page would be cut off, so it goes on a line of its own and scrolls.
struct FormulaText: View {
    let text: AttributedString
    let style: UIFont.TextStyle
    /// The color of the text; it is set on the text only while that comes in, see `ReplyFadingText`.
    let color: Color
    var ink: ReplyInkPlace? = nil
    var inRow = false
    var inTable = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.displayScale) private var scale
    @Environment(\.colorScheme) private var scheme
    @Environment(\.horizontalSizeClass) private var sizeClass

    private struct Part: Identifiable {
        let id: Int
        var start: Int, count: Int
        var text: AttributedString
        var wide: MathMarkup.Formula?
    }

    var body: some View {
        let size = typeSize.pointSize(style), parts = parts(size)
        if parts.count == 1, parts[0].wide == nil {
            line(parts[0], size)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(parts) { part in
                    if (ink?.reveal ?? .max) > part.start {
                        if let formula = part.wide {
                            FormulaBlock(formula: formula, style: style, color: color).replyRowFade(ink?.part(from: part.start, count: 1))
                        } else { line(part, size) }
                    }
                }
            }
        }
    }

    @ViewBuilder private func line(_ part: Part, _ size: CGFloat) -> some View {
        if let ink {
            let place = ink.part(from: part.start, count: part.count)
            let shown = part.text.characters.index(part.text.startIndex, offsetBy: min(part.count, place.reveal))
            ReplyFadingText(text: joined(AttributedString(part.text[..<shown]), size, colored: true), place: place, inRow: inRow)
        } else {
            joined(part.text, size, colored: false)
        }
    }

    private func parts(_ size: CGFloat) -> [Part] {
        let limit: CGFloat = sizeClass == .regular && !inTable ? 400 : 250
        var parts: [Part] = [], open = Part(id: 0, start: 0, count: 0, text: AttributedString()), place = 0
        func close() {
            while open.count > 0, open.text.characters.last?.isWhitespace == true { open.text.characters.removeLast(); open.count -= 1 }
            if open.count > 0 { parts.append(open) }
        }
        for run in text.runs {
            let count = text.characters[run.range].count
            if let formula = run[MathFormulaAttribute.self], let ready = TypesetFormula.of(formula), ready.width(textSize: size) > limit {
                close()
                parts.append(Part(id: place, start: place, count: 1, text: AttributedString(), wide: formula))
                place += count; open = Part(id: place, start: place, count: 0, text: AttributedString()); continue
            }
            var piece = AttributedString(text[run.range]), dropped = 0
            if open.count == 0, !parts.isEmpty {
                while piece.characters.first?.isWhitespace == true { piece.characters.removeFirst(); dropped += 1 }
                open = Part(id: place + dropped, start: place + dropped, count: 0, text: AttributedString())
            }
            open.text.append(piece); open.count += count - dropped; place += count
        }
        close()
        return parts.isEmpty ? [Part(id: 0, start: 0, count: 0, text: AttributedString())] : parts
    }

    /// One text, so that lines break and wrap around the formulas in it.
    private func joined(_ text: AttributedString, _ size: CGFloat, colored: Bool) -> Text {
        var pieces: [Text] = [], plain = AttributedString()
        func flush() {
            guard !plain.characters.isEmpty else { return }
            if colored {
                var base = AttributeContainer(); base.foregroundColor = color
                plain.mergeAttributes(base, mergePolicy: .keepCurrent)
            }
            pieces.append(Text(plain)); plain = AttributedString()
        }
        for run in text.runs {
            guard let formula = run[MathFormulaAttribute.self], let ready = TypesetFormula.of(formula) else { plain.append(text[run.range]); continue }
            flush()
            let picture = ready.picture(textSize: size, scale: scale, ink: UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)))
            var piece = Text(Image(uiImage: picture.image)).baselineOffset(-picture.descent).accessibilityLabel(Text(verbatim: ready.spoken))
            if colored { piece = piece.foregroundStyle(color) }
            pieces.append(piece)
        }
        flush()
        guard pieces.count > 1 else { return pieces.first ?? Text(verbatim: "") }
        var all = LocalizedStringKey.StringInterpolation(literalCapacity: 0, interpolationCount: pieces.count)
        for piece in pieces { all.appendInterpolation(piece) }
        return Text(LocalizedStringKey(stringInterpolation: all))
    }
}

/// A formula on a line of its own: in the middle, or, when it is wider than the page, from the left edge and scrolling.
struct FormulaBlock: View {
    let formula: MathMarkup.Formula
    let style: UIFont.TextStyle
    let color: Color
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.displayScale) private var scale
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        if let ready = TypesetFormula.of(formula) {
            let picture = ready.picture(textSize: typeSize.pointSize(style), scale: scale,
                                        ink: UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)))
            let image = Image(uiImage: picture.image).foregroundStyle(color).padding(.vertical, 2)
            ViewThatFits(in: .horizontal) {
                image.frame(maxWidth: .infinity)
                ScrollView(.horizontal) { image }.scrollIndicators(.hidden)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: ready.spoken))
            .accessibilityAddTraits(.isImage)
            .accessibilityIdentifier("markdown-formula")
        }
    }
}

private extension DynamicTypeSize {
    @MainActor func pointSize(_ style: UIFont.TextStyle) -> CGFloat {
        UIFont.preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(self))).pointSize
    }
}
