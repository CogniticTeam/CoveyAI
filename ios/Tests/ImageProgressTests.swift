import XCTest
@testable import CoveyChatCore

final class ImageProgressTests: XCTestCase {
    private func job(_ state: String, seq: Int, extra: [String: Any] = [:]) throws -> ImageJob {
        try JSONDecoder().decode(ImageJob.self, from: JSONSerialization.data(withJSONObject: imageJobFixture(state, seq: seq, extra: extra)))
    }
    private func task(model: String = "doubao-seedream-5-0-flash") -> ImageTask {
        var task = ImageTask(request: ImageJobRequest(model: model, prompt: "一只猫"))
        XCTAssertTrue(task.begin())
        return task
    }

    func testTheEstimateOnlyRisesAndWaitsBelowAHundredForThePicture() {
        var before = 0
        for quarter in 0...2400 {
            let now = ImageProgress.estimate(elapsed: Double(quarter) / 4, expected: 18)
            XCTAssertTrue(now >= before && now <= 99)
            before = now
        }
        XCTAssertEqual(ImageProgress.estimate(elapsed: 0, expected: 18), 0)
        XCTAssertTrue((61...71).contains(ImageProgress.estimate(elapsed: 9, expected: 18)), "fast at first")
        XCTAssertTrue((86...90).contains(ImageProgress.estimate(elapsed: 18, expected: 18)), "slow when the usual time is up")
        XCTAssertEqual(ImageProgress.estimate(elapsed: 3600, expected: 18), 99, "and never there by itself")
        XCTAssertEqual(ImageProgress.estimate(elapsed: 5, expected: 0), 0)
    }

    func testTheExpectedTimeIsTheUsualOneUntilThisDeviceHasSeenPictures() throws {
        var flash = task()
        XCTAssertTrue(flash.merge(try job("generating", seq: 1, extra: ["model": "doubao-seedream-5-0-flash", "expectedSize": ["width": 1776, "height": 2368]])))
        XCTAssertEqual(ImageProgress.kind(of: flash), "doubao-seedream-5-0-flash|large|generate")
        XCTAssertEqual(ImageProgress.expectedSeconds(flash, seen: [:]), 18)
        // One picture seen moves the estimate a third of the way, three all the way: the middle one of them.
        XCTAssertEqual(ImageProgress.expectedSeconds(flash, seen: [ImageProgress.kind(of: flash): [30]]), 22)
        XCTAssertEqual(ImageProgress.expectedSeconds(flash, seen: [ImageProgress.kind(of: flash): [30, 26, 90]]), 30)
        var pro = task(model: "doubao-seedream-5-0-pro")
        XCTAssertTrue(pro.merge(try job("generating", seq: 1, extra: ["model": "doubao-seedream-5-0-pro", "expectedSize": ["width": 1024, "height": 1024]])))
        XCTAssertEqual(ImageProgress.expectedSeconds(pro, seen: [:]), 20)
        XCTAssertEqual(ImageProgress.expectedSeconds(task(model: "other"), seen: [:]), 22)
    }

    func testTheNumberOfAJobNeverGoesBack() throws {
        var task = task()
        XCTAssertNil(task.workBegan)
        XCTAssertTrue(task.merge(try job("queued", seq: 1)))
        XCTAssertEqual(ImageProgress.percent(task, now: Date().addingTimeInterval(60)), 0, "waiting its turn is not work")
        XCTAssertTrue(task.merge(try job("generating", seq: 2)))
        let began = try XCTUnwrap(task.workBegan)
        let half = ImageProgress.percent(task, now: began.addingTimeInterval(8))
        XCTAssertTrue((55...80).contains(half), "\(half)")
        XCTAssertEqual(ImageProgress.percent(task, now: began.addingTimeInterval(2)), half, "a clock set back takes nothing away")
        task.connectionLost()
        XCTAssertGreaterThanOrEqual(ImageProgress.percent(task, now: began.addingTimeInterval(9)), half)
        XCTAssertTrue(task.requestCancel())
        XCTAssertEqual(ImageProgress.percent(task, now: began.addingTimeInterval(600), advances: false), ImageProgress.percent(task, now: began, advances: false), "held while it is being stopped")
        task.cancelNotDelivered()
        XCTAssertEqual(ImageProgress.percent(task, now: began.addingTimeInterval(3600)), 99)
        // The start of the work is saved with the task, so a relaunch goes on from it.
        let saved = try JSONDecoder().decode(ImageTask.self, from: JSONEncoder().encode(task))
        XCTAssertEqual(saved.workBegan, task.workBegan)
        ImageProgress.forget(task.id)
        XCTAssertTrue((55...80).contains(ImageProgress.percent(saved, now: began.addingTimeInterval(8))))
        ImageProgress.forget(task.id)
    }

    func testTheFlockIsTheSameOnEveryDeviceAndItsRingHasNoSeam() {
        // packages/desktop/frontend/src/lib/images/images.test.mjs checks the same numbers.
        var random = ImageFlockMath.Random(20_261_223)
        XCTAssertEqual([random.next(), random.next(), random.next()].map { String(format: "%.6f", $0) }, ["0.522218", "0.491478", "0.815355"])
        XCTAssertEqual(ImageFlockMath.seeds().count, ImageFlockMath.count * 4)
        for (shape, expected) in [(0, [-10.7111, 1.2336, -0.5694, 6.5150, -2.2911, -7.3252]), (2, [-2.7956, 0.5849, -0.3538, -3.4263, -0.7791, -0.2948]), (4, [8.4137, 0.0433, -1.2366, -1.4673, 0.2325, 4.5962])] {
            let places = ImageFlockMath.places(shape)
            XCTAssertEqual(places.count, ImageFlockMath.count * 3)
            XCTAssertTrue(places.allSatisfy(\.isFinite))
            for (index, value) in expected.enumerated() { XCTAssertEqual(Double(places[index]), value, accuracy: 0.0006, "shape \(shape), number \(index)") }
        }
        let cycle = ImageFlockMath.hold + ImageFlockMath.turn, shapes = ImageFlockMath.shapes.count
        var before = ImageFlockMath.stage(0), seen: [Int] = []
        XCTAssertEqual(before.from, 0); XCTAssertEqual(before.mixing, 0)
        var time = 0.01
        while time < cycle * Double(shapes) * 2 + 1 {
            let now = ImageFlockMath.stage(time)
            if now.from != before.from { XCTAssertEqual(now.from, before.to); XCTAssertTrue(before.mixing > 0.99 && now.mixing == 0); seen.append(now.from) }
            else { XCTAssertLessThan(abs(now.mixing - before.mixing), 0.006) }
            XCTAssertTrue(abs(now.zoom - before.zoom) < 0.01 && abs(now.size - before.size) < 0.01 && abs(now.light - before.light) < 0.01)
            XCTAssertEqual(now.to, (now.from + 1) % shapes)
            before = now; time += 0.01
        }
        XCTAssertEqual(Array(seen.prefix(shapes + 1)), [1, 2, 3, 4, 5, 0, 1])
        XCTAssertEqual(ImageFlockMath.stage(-5).from, 0)
        // The mark is 9 wide: it has to fit a tall picture as well as a wide one.
        for ratio in [9.0 / 16, 2.0 / 3, 1, 16.0 / 9] {
            XCTAssertGreaterThan(ImageFlockMath.distance(ratio: ratio, zoom: Double(ImageFlockMath.shapes[ImageFlockMath.mark].zoom)) * tan(0.42) * ratio, 4.6)
        }
    }
}
