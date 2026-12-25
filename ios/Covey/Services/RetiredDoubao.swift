import Foundation

enum RetiredDoubao {
    static func matches(_ raw: String) -> Bool { rule.matches(raw) }

    private static let rule = TextRuleCache { raw in
        raw.range(of: #"(^|[/_\s-])(doubao|seedream|seedance)(?=$|[-_.\d\s])|^(volcengine|byteplus)$|豆包"#,
                  options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func endpoint(_ raw: String?) -> Bool { raw.map(endpointRule.matches) ?? false }

    private static let endpointRule = TextRuleCache { raw in
        guard let host = URL(string: raw)?.host?.lowercased() else { return false }
        return ["volces.com", "volcengine.com", "bytepluses.com", "byteplus.com"].contains {
            host == $0 || host.hasSuffix("." + $0)
        }
    }
}
