import SwaTex
import SwaTexRender
import UIKit

/// A formula that has been laid out, ready to be drawn at any size. Drawn once per size and kept as a picture, so a page
/// with many formulas scrolls like one with text.
@MainActor
final class TypesetFormula: NSObject {
    let formula: MathMarkup.Formula
    /// Set when the formula has colors of its own (`\color`); then it cannot take the color of the text.
    let colored: Bool
    private let list: DisplayList
    private var words: (locale: String, text: String)?

    /// The letters of the KaTeX fonts are smaller than those of the text; at this factor both look the same size.
    private static let factor = 1.13
    /// Room for strokes that reach over the edge of their letter.
    private static let margin: CGFloat = 1
    /// Wider or higher than this, in letter heights, is not something a person writes.
    private static let largest = 250.0

    struct Picture {
        let image: UIImage
        /// From the lower edge up to the line the letters stand on.
        let descent: CGFloat
    }

    private init(_ formula: MathMarkup.Formula, _ list: DisplayList) {
        self.formula = formula; self.list = list
        colored = list.items.contains { item in
            switch item {
            case .glyphPath(_, _, _, _, _, let color), .line(_, _, _, _, let color, _), .rect(_, _, _, _, let color), .path(_, _, _, _, let color):
                color != .black
            }
        }
    }

    private static let formulas: NSCache<NSString, NSObject> = { let cache = NSCache<NSString, NSObject>(); cache.countLimit = 512; return cache }()
    private static let pictures: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>(); cache.countLimit = 256; cache.totalCostLimit = 16 * 1024 * 1024; return cache
    }()
    static func clear() { formulas.removeAllObjects(); pictures.removeAllObjects() }

    /// Nil when the formula has an error or uses something that is not supported.
    static func of(_ formula: MathMarkup.Formula) -> TypesetFormula? {
        let key = ((formula.display ? "d" : "t") + formula.latex) as NSString
        if let known = formulas.object(forKey: key) { return known as? TypesetFormula }
        var ready: TypesetFormula?
        if let list = try? SwaTexEngine.displayList(for: formula.latex, style: formula.display ? .display : .text), !list.truncated, !list.items.isEmpty,
           list.width.isFinite, list.totalHeight.isFinite, list.width > 0, list.width < largest, list.totalHeight < largest {
            ready = TypesetFormula(formula, list)
        }
        formulas.setObject(ready ?? NSNull(), forKey: key)
        return ready
    }

    func width(textSize: CGFloat) -> CGFloat { CGFloat(list.width) * textSize * Self.factor + 2 * Self.margin }

    /// `ink`: the color of the text, used only by a formula with colors of its own; any other is a template that takes the text's.
    func picture(textSize: CGFloat, scale: CGFloat, ink: UIColor) -> Picture {
        let em = textSize * Self.factor
        var list = list, look = ""
        if colored {
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            ink.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
            look = "\(red),\(green),\(blue)"
            let color = SwaTex.Color(r: Float(red), g: Float(green), b: Float(blue))
            list = (try? SwaTexEngine.displayList(for: formula.latex, style: formula.display ? .display : .text, color: color)) ?? list
        }
        let options = RenderOptions(fontSize: em, padding: Self.margin)
        let metrics = DisplayListRenderer.metrics(for: list, options: options)
        let descent = metrics.height - metrics.baseline
        let key = "\(formula.display)|\(em)|\(scale)|\(look)|\(formula.latex)" as NSString
        if let known = Self.pictures.object(forKey: key) { return Picture(image: known, descent: descent) }
        let format = UIGraphicsImageRendererFormat()
        // A very large formula is drawn less sharply rather than taking tens of megabytes.
        format.scale = min(scale, max(1, (12_000_000 / (metrics.width * metrics.height)).squareRoot()))
        format.opaque = false; format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(size: CGSize(width: metrics.width, height: metrics.height), format: format).image { context in
            let context = context.cgContext
            context.translateBy(x: 0, y: metrics.height); context.scaleBy(x: 1, y: -1)
            DisplayListRenderer.draw(list, in: context, options: options)
        }.withRenderingMode(colored ? .alwaysOriginal : .alwaysTemplate)
        Self.pictures.setObject(image, forKey: key, cost: Int(image.size.width * image.size.height * image.scale * image.scale * 4))
        return Picture(image: image, descent: descent)
    }

    /// The formula in words, in the language of the app.
    var spoken: String {
        let locale = L10n.locale
        if let words, words.locale == locale.identifier { return words.text }
        let text = MathSpeech.spoken(formula.latex, locale: locale)
        words = (locale.identifier, text)
        return text
    }
}
