import Foundation

/// A reminder that has to be read, over everything in the app.
enum Reminder: Equatable {
    /// An unsupported region was found while Covey was in use. The notice of the region follows.
    case region(String)
    /// The account said that its user is under 18. Only the account service asks for it.
    case age
}

/// Whether this build contains the age check. The account service still decides whether anybody is asked (AGE_CHECK there). It
/// takes a selfie: the camera's purpose text names that, and the notes for App Review have to.
enum AgeCheck { static let isIncluded = true }

/// POST /account/age-check/…: a selfie, or another proof in words. The photo goes from memory to the account service, which
/// passes it to DeepSeek once and keeps nothing of it. An error means that nothing was decided.
struct AgeCheckService: Sendable {
    enum Result: String, Decodable { case cleared, review, banned, retry }
    private struct Answer: Decodable { let result: Result }
    private struct Photo: Encodable { let consent: String; let photo: String }
    private struct Statement: Encodable { let statement: String }
    /// The wording of the consent the person agreed to; the service refuses a photo without it.
    static let consent = "2026-12-29"

    let baseURL: URL
    let client: HTTPClient

    func sendPhoto(_ jpeg: Data, token: String) async throws -> Result {
        try await send("photo", Photo(consent: Self.consent, photo: "data:image/jpeg;base64," + jpeg.base64EncodedString()), token: token)
    }
    func sendStatement(_ text: String, token: String) async throws -> Result { try await send("statement", Statement(statement: text), token: token) }

    private func send(_ path: String, _ body: some Encodable, token: String) async throws -> Result {
        do {
            let answer: Answer = try await client.json(at: baseURL.appending(path: "account/age-check/" + path), method: "POST", token: token,
                                                       body: JSONEncoder().encode(body), timeout: 35)
            return answer.result
        } catch ChatError.http(409, _, _) { return .cleared } // Settled meanwhile, here or on another device.
    }
}
