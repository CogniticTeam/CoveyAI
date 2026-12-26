import XCTest
@testable import CoveyChatCore

final class MathMarkupTests: XCTestCase {
    private func latex(_ text: String) -> [String] { MathMarkup.shield(text).formulas.map(\.latex) }

    func testAllDelimitersAreFoundWithinText() {
        XCTAssertEqual(latex(#"设 \(x^2\) 与 $y_1$，还有 $$z$$ 和 \[w=1\]。"#), ["x^2", "y_1", "z", "w=1"])
        XCTAssertEqual(latex("$x$的值，$2$，$-3$，$5\\%$"), ["x", "2", "-3", "5\\%"])
        XCTAssertEqual(latex(#"$\text{速度} = \frac{s}{t}$"#), [#"\text{速度} = \frac{s}{t}"#])
    }

    func testPricesCodeAndEscapesAreNotFormulas() {
        for text in ["It costs $5 to $10.", "$5 and $6", "$5/$10", "US$5 或 CA$6", "价格从 $5 涨到 $8", "价格$5，涨到$", "$5 or 6 dollars$", #"\$5 和 \$6"#,
                     "`$x$` 与 ``\\(y\\)``", "[a](https://a.com/?a=$b$c)", "$HOME and $PATH", "$HOME/$USER", #"见 \[1\] 和 \[注\]"#, "$$", "$ x $", "a$b$c"] {
            XCTAssertEqual(latex(text), [], text)
        }
    }

    func testTextAroundFormulasKeepsItsStyleAndSource() {
        let styled = MathMarkup.markdown(#"**其中 \(a_b*c\)** 是*值*"#) { AttributedString($0.source) }
        XCTAssertEqual(String(styled.characters), #"其中 \(a_b*c\) 是值"#)
        XCTAssertTrue(styled.runs.first?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)
    }

    func testFormulasOnLinesOfTheirOwn() throws {
        let next = ["x = 1", "- 2", "$$", "后文"]
        let block = try XCTUnwrap(MathMarkup.block(in: "$$", following: next[...]))
        XCTAssertEqual(block.formula?.latex, "\nx = 1\n- 2\n"); XCTAssertEqual(block.following, 3); XCTAssertEqual(block.line, "")
        let bracket = try XCTUnwrap(MathMarkup.block(in: #"因此有：\[x\] 其中"#, following: [][...]))
        XCTAssertEqual(bracket.line, "因此有："); XCTAssertEqual(bracket.formula?.latex, "x"); XCTAssertEqual(bracket.after, "其中")
        XCTAssertEqual(MathMarkup.block(in: "$$x$$，", following: [][...])?.formula?.source, "$$x$$，")
        XCTAssertNil(MathMarkup.block(in: "所以 $$x$$ 成立", following: [][...]))
        XCTAssertNil(MathMarkup.block(in: "$$ 没有结束", following: ["正文"][...]))
        let item = try XCTUnwrap(MathMarkup.block(in: "1. $$", following: ["x", "$$"][...]))
        XCTAssertNil(item.formula); XCTAssertEqual(item.line, "1. $$ x $$")
    }

    func testAnUnfinishedFormulaIsHeldBackAtEveryStep() {
        let text = "设 $x_1$ 与 \\(y\\)，价格 $5 起：\n\n$$\n\\frac{a}{b}\n$$\n\n- 有 \\[z\\]\n\n```\n$q\n```\n完"
        for count in 1...text.count {
            let part = String(text.prefix(count))
            let shown = MathMarkup.pending(part).map { String(part[..<$0]) } ?? part
            for mark in ["\\frac", "\\(", "x_", "$$", "\\["] where shown.contains(mark) {
                // Whatever of a formula shows is complete.
                let rest = MathMarkup.shield(shown).text
                XCTAssertFalse(rest.contains(mark), "\(count): \(shown)")
            }
        }
        XCTAssertNil(MathMarkup.pending(text)); XCTAssertNil(MathMarkup.pending("It costs $5 to"))
        XCTAssertNil(MathMarkup.pending("```\n$x")); XCTAssertNil(MathMarkup.pending("价格 $5 起"))
        XCTAssertNotNil(MathMarkup.pending("设 $x")); XCTAssertNotNil(MathMarkup.pending("设 \\"))
    }

    func testTableCellsKeepFormulas() throws {
        let table = try XCTUnwrap(MarkdownTable.parse("| 式 | 值 |\n| --- | --- |\n| $|x|$ | \\(\\frac{1}{2}\\) |\n| $5 | $6 |"))
        XCTAssertEqual(table.rows, [["$|x|$", "\\(\\frac{1}{2}\\)"], ["$5", "$6"]])
    }

    func testFormulasAreReadInWords() {
        let chinese = Locale(identifier: "zh-Hans"), english = Locale(identifier: "en")
        XCTAssertEqual(MathSpeech.spoken(#"x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}"#, locale: chinese), "x 等于 2 a 分之 减 b 正负 根号 b 的平方 减 4 a c")
        XCTAssertEqual(MathSpeech.spoken(#"\sum_{i=1}^{n} i^2"#, locale: english), "sum from i equals 1 to n i squared")
        XCTAssertEqual(MathSpeech.spoken(#"\begin{cases} x & y \\ z"#, locale: english), "x y, z")
        XCTAssertEqual(MathMarkup.speakable("面积 $r^2$，价格 $5", locale: chinese), "面积  r 的平方 ，价格 $5")
        XCTAssertFalse(MathSpeech.spoken(String(repeating: "{", count: 9000), locale: english).contains("{"))
    }
}
