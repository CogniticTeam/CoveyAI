import XCTest
@testable import CoveyChatCore

func imageJobFixture(_ state: String, seq: Int, id: String = "job_1", inputs: [[String: Any]] = [], extra: [String: Any] = [:]) -> [String: Any] {
    var value: [String: Any] = ["id": id, "state": state, "seq": seq, "model": "flash", "prompt": "一只猫", "inputs": inputs,
                                "cancellable": ["preparing", "queued", "generating", "editing"].contains(state), "images": [], "later": ["unknown": true]]
    if state == "completed" { value["images"] = [["id": "img_result", "kind": "generated", "width": 1024, "height": 1536, "aiGenerated": true]] }
    if state == "failed" { value["error"] = ["code": "provider_timeout", "detail": "超时", "retryable": true] }
    return value.merging(extra) { $1 }
}

final class ImageTaskTests: XCTestCase {
    private func job(_ state: String, seq: Int, id: String = "job_1", extra: [String: Any] = [:]) throws -> ImageJob {
        try JSONDecoder().decode(ImageJob.self, from: JSONSerialization.data(withJSONObject: imageJobFixture(state, seq: seq, id: id, extra: extra)))
    }
    private func running() -> ImageTask {
        var task = ImageTask(request: ImageJobRequest(model: "flash", prompt: "一只猫"))
        XCTAssertTrue(task.begin())
        return task
    }

    func testARunFollowsTheServerAndEndsOnlyWhenThePictureCanBeDrawn() throws {
        var task = running()
        XCTAssertEqual(task.aspect, .waiting)
        for (seq, state, phase) in [(1, "preparing", ImageTaskPhase.preparing), (2, "queued", .queued), (3, "editing", .generating), (4, "finalizing", .finalizing), (5, "completed", .finalizing)] {
            XCTAssertTrue(task.merge(try job(state, seq: seq)))
            XCTAssertEqual(task.phase, phase)
        }
        XCTAssertFalse(task.canCancel)
        XCTAssertTrue(task.displayed())
        XCTAssertEqual(task.phase, .completed)
        XCTAssertEqual(task.aspect.ratio, 2.0 / 3, accuracy: 0.001)
    }

    func testOneTapMakesOneJobAndOldNewsChangesNothing() throws {
        var task = running()
        XCTAssertFalse(task.begin())
        task.merge(try job("generating", seq: 3))
        let before = task
        XCTAssertFalse(task.merge(try job("failed", seq: 3)))
        XCTAssertFalse(task.merge(try job("queued", seq: 2)))
        XCTAssertFalse(task.merge(try job("completed", seq: 9, id: "job_other")))
        XCTAssertEqual(task, before)
        task.merge(try job("a-state-from-the-future", seq: 4))
        XCTAssertEqual(task.phase, .generating)
    }

    func testNothingFollowsTheEnd() throws {
        for state in ["cancelled", "failed"] {
            var task = running()
            task.merge(try job(state, seq: 1))
            XCTAssertTrue(task.phase.isTerminal)
            let ended = task
            XCTAssertFalse(task.merge(try job("completed", seq: 2)))
            task.connectionLost(); task.fail(ImageTaskFailure(code: "x", canRetry: false))
            XCTAssertEqual(task, ended)
            XCTAssertTrue(task.canRetry)
        }
    }

    func testStoppingWaitsForTheServerAndKeepsAPictureThatCameFirst() throws {
        var task = running()
        task.merge(try job("generating", seq: 1))
        XCTAssertTrue(task.requestCancel()); XCTAssertFalse(task.requestCancel())
        XCTAssertTrue(task.phase.isActive)
        task.merge(try job("completed", seq: 2)); task.displayed()
        XCTAssertEqual(task.phase, .completed); XCTAssertFalse(task.isCancelling)
    }

    func testWhatStoppingCostsIsWhatTheServerSays() throws {
        var task = running()
        XCTAssertTrue(task.refundsOnCancel)
        task.merge(try job("generating", seq: 1, extra: ["refundOnCancel": false]))
        XCTAssertFalse(task.refundsOnCancel)
        task.merge(try job("cancelled", seq: 2, extra: ["allowance": "charged"]))
        XCTAssertEqual(task.usedAllowance, true)
        var failed = running()
        failed.merge(try job("failed", seq: 1, extra: ["allowance": "refunded"]))
        XCTAssertEqual(failed.usedAllowance, false)
        var unsent = running()
        XCTAssertTrue(unsent.requestCancel()); unsent.cancelledLocally()
        XCTAssertEqual(unsent.phase, .cancelled); XCTAssertEqual(unsent.usedAllowance, false)
    }

    func testOnlyARealPreviewShowsAsOne() throws {
        var task = running()
        task.merge(try job("previewing", seq: 1))
        XCTAssertNotEqual(task.phase, .previewing)
        XCTAssertTrue(task.takePreview(sequence: 1)); XCTAssertFalse(task.takePreview(sequence: 1))
        XCTAssertEqual(task.phase, .previewing)
        task.merge(try job("generating", seq: 2))
        XCTAssertEqual(task.phase, .previewing)
    }

    func testALostConnectionKeepsThePhase() throws {
        var task = running()
        task.merge(try job("generating", seq: 1))
        task.connectionLost()
        XCTAssertTrue(task.isReconnecting); XCTAssertEqual(task.phase, .generating)
        task.merge(try job("generating", seq: 1))
        XCTAssertFalse(task.isReconnecting, "the same snapshot again still proves the connection")
    }

    func testRetryRepeatsAnUnconfirmedJobAndCopiesAKnownOne() throws {
        var unknown = running()
        unknown.fail(ImageTaskFailure(code: "offline", canRetry: true))
        XCTAssertEqual(unknown.again().key, unknown.key, "it may be running on the server already")
        XCTAssertEqual(unknown.again().phase, .idle)
        var known = running()
        known.merge(try job("failed", seq: 1))
        XCTAssertNotEqual(known.again().key, known.key)
        XCTAssertEqual(known.again().repeats, "job_1")
    }

    func testToolCallsWithTheSameNameInTwoMessagesAreTwoJobs() {
        func key(_ message: String) -> String { ImageTask(request: ImageJobRequest(conversationId: "c", messageId: message, tool: .init(callId: "call_0", arguments: "{}"))).key }
        XCTAssertNotEqual(key("m1"), key("m2")); XCTAssertEqual(key("m1"), key("m1")); XCTAssertEqual(key("m1").count, 37)
    }

    func testPicturesFromOtherDevicesFindTheirMessages() {
        var picture = ChatMessage(role: .assistant, text: "[Image]"); picture.syncRemoteID = "remote-1"
        let reply = ChatMessage(role: .assistant, text: "画好了。")
        var chat = Conversation(owner: "me", title: "", modelID: "m", messages: [ChatMessage(role: .user, text: "画"), picture, reply])
        func image(_ id: String, _ message: String, at time: Double) -> RemoteImage { RemoteImage(id: id, jobId: "job-" + id, conversationId: id == "a" ? "another" : chat.syncedID, messageId: message, model: "flash", createdAt: time) }
        let all = [image("c", reply.syncedID, at: 3000), image("b", "remote-1", at: 2000), image("a", "remote-1", at: 1000)]
        XCTAssertTrue(chat.takeImages(all, complete: true, since: Date()))
        XCTAssertEqual(chat.messages[1].replyVersionCount, 2, "made again: versions of one answer")
        XCTAssertEqual(chat.messages[1].imageTasks?.first?.result?.id, "b"); XCTAssertTrue(chat.messages[1].isPictureOnly)
        XCTAssertEqual(chat.messages[2].text, "画好了。"); XCTAssertEqual(chat.messages[2].imageTasks?.map(\.phase), [.completed])
        XCTAssertFalse(chat.takeImages(all, complete: true, since: Date()), "the same list again changes nothing")
        var linked = all[2]; linked.conversationId = chat.syncedID
        var copy = chat
        XCTAssertTrue(copy.takeImages([all[0], all[1], linked], complete: true, since: Date()), "filed under this conversation now")
        XCTAssertTrue(copy.takeImages([all[0], all[1]], complete: true, since: Date()), "so from here on a missing one is a deleted one")
        XCTAssertEqual(copy.messages[1].pictures.filter { $0.deleted == true }.map(\.id), ["a"])

        XCTAssertFalse(chat.takeImages([], complete: false, since: Date()), "part of a list proves nothing missing")
        XCTAssertTrue(chat.takeImages([all[1]], complete: true, since: Date()))
        XCTAssertEqual(chat.messages[1].pictures.filter { $0.deleted == true }.count, 0, "kept under another conversation, not deleted")
        XCTAssertEqual(chat.messages[2].imageTasks?.first?.result?.deleted, true)
        XCTAssertEqual(chat.messages[2].text, "画好了。")
        XCTAssertTrue(chat.takeImages(all, complete: true, since: Date()))
        XCTAssertNil(chat.messages[2].imageTasks?.first?.result?.deleted)
    }

    func testATaskSurvivesSavingAndAnOldMessageStillOpens() throws {
        var task = ImageTask(request: ImageJobRequest(prompt: "改成黄昏", inputs: [ImageInput(imageId: "img_a", role: .base, regions: [.box(x1: 1, y1: 2, x2: 3, y2: 4), .point(x: 5, y: 6)])]))
        XCTAssertTrue(task.isEditing); XCTAssertEqual(task.sourceImageID, "img_a")
        XCTAssertTrue(task.begin()); task.merge(try job("editing", seq: 7, extra: ["expectedSize": ["width": 1600, "height": 900]]))
        XCTAssertEqual(task.aspect.ratio, 16.0 / 9, accuracy: 0.001)
        var message = ChatMessage(role: .assistant); message.imageTasks = [task]
        XCTAssertEqual(try JSONDecoder().decode(ChatMessage.self, from: JSONEncoder().encode(message)), message)
        message.imageTasks = nil
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(message), as: UTF8.self).contains("imageTasks"))
    }

    func testCapabilitiesHideWhatIsNotMentioned() throws {
        let value = try JSONDecoder().decode(ImageCapabilities.self, from: Data(#"""
        {"version":1,"enabled":true,"models":[
          {"id":"a","name":"Seedream 5.0 Flash","allowed":true,"provider":{"id":"v","name":"V"},"capabilities":{"edit":true,"imageToImage":true,"maxInputImages":10,"regionBox":true,"pixelMask":false},"aspectRatios":["auto","1:1","3:4"],
           "resolutions":[{"id":"2K","default":true,"usage":{"multiple":1,"fiveHourPercent":4}}]},
          {"id":"b","name":"B","provider":{"id":"v","name":"V"}},{"id":"c","name":"Nobody named","allowed":true}]}
        """#.utf8))
        XCTAssertEqual(value.models[0].aspects, [ImageAspect(width: 1, height: 1), ImageAspect(width: 3, height: 4)])
        XCTAssertEqual(value.models[0].shortName, "5.0 Flash")
        XCTAssertTrue(value.models[0].canMarkBox); XCTAssertFalse(value.models[0].canMarkPoint)
        XCTAssertFalse(value.models[1].allowed); XCTAssertFalse(value.models[1].canEdit); XCTAssertEqual(value.models[1].maxInputImages, 0)
        XCTAssertEqual(value.models.map(\.id), ["a", "b"], "nobody can agree to an unnamed company")
        XCTAssertEqual(value.limits.regionsPerImage, 8)
        XCTAssertEqual([ImageRegion.thousandth(-1), ImageRegion.thousandth(0.5), ImageRegion.thousandth(1), ImageRegion.thousandth(.nan)], [0, 500, 999, 0])
    }

    func testStreamedToolCallsAreJoinedAndOthersRefused() throws {
        var calls = ToolCallAssembler()
        try calls.add(index: 0, id: "call_1", name: "covey_image", arguments: "{\"action\":")
        try calls.add(index: 0, id: nil, name: nil, arguments: "\"generate\"}")
        XCTAssertEqual(try calls.finish(), [ChatToolCall(id: "call_1", name: "covey_image", arguments: #"{"action":"generate"}"#)])
        try calls.add(index: 1, id: "call_2", name: "run_shell", arguments: "{}")
        XCTAssertThrowsError(try calls.finish())
    }
}
