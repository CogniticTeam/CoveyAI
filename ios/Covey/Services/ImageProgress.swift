import Foundation

/// How far along a picture is, in percent. The models report nothing while they work (no stream, no partial picture),
/// so this is an estimate from how long pictures of the same kind took: it only rises, it slows down towards the end,
/// and it stays below 100 until the picture is really there. Nothing here may be shown as the service's own progress.
/// packages/desktop/frontend/src/lib/images/progress.ts has the same numbers: change both together.
enum ImageProgress {
    private static let storeKey = "covey.images.durations.v1"
    private static let kept = 7

    /// Pictures that take alike: the same model, about the same size, made or changed.
    static func kind(of task: ImageTask) -> String {
        let pixels = task.expectedPixels
        let size = pixels == 0 ? "auto" : pixels < 1_600_000 ? "small" : pixels < 3_000_000 ? "middle" : "large"
        return "\(task.request.model ?? "")|\(size)|\(task.isEditing ? "edit" : "generate")"
    }

    /// Seconds from the start of the work to the picture, where this device has not seen one yet. Measured 2026-12-24
    /// with the real models: Flash at 2K took 10–24 s (median 13) plus about 4 s to fetch the result; Pro took 15 s at
    /// 1K and 27 s at 1.5K (once each). The rest is in proportion.
    private static func usual(_ task: ImageTask) -> Double {
        let model = (task.request.model ?? "").lowercased()
        let times: [Double] = model.contains("pro") ? [20, 32, 42] : model.contains("flash") ? [12, 15, 18] : [16, 22, 28]
        let size = kind(of: task).split(separator: "|", omittingEmptySubsequences: false)[1]
        return size == "small" ? times[0] : size == "large" ? times[2] : times[1]
    }

    /// Seconds a picture like this one is expected to take: what this device saw, held to the usual time while it saw little.
    static func expectedSeconds(_ task: ImageTask, seen: [String: [Double]]? = nil) -> Double {
        let usual = usual(task)
        let times = ((seen ?? stored())[kind(of: task)] ?? []).filter { $0.isFinite && $0 > 0 }.sorted()
        guard !times.isEmpty else { return usual }
        let median = times.count % 2 == 1 ? times[(times.count - 1) / 2] : (times[times.count / 2 - 1] + times[times.count / 2]) / 2
        return max(5, min(180, usual + (median - usual) * min(1, Double(times.count) / 3)))
    }

    /// 0–99 after `elapsed` of `expected` seconds: 66 at half the time, 89 when it is up, then ever slower towards 99.
    static func estimate(elapsed: Double, expected: Double) -> Int {
        guard elapsed > 0, expected > 0 else { return 0 }
        return min(99, Int((99.5 * (1 - exp(-2.2 * elapsed / expected))).rounded(.down)))
    }

    private struct Followed { var shown = 0; var expected: Double }
    private static let lock = NSLock()
    nonisolated(unsafe) private static var followed: [UUID: Followed] = [:]

    /// The number to show for a job now. It never goes back: not when the connection is lost and found, not when the
    /// clock is set back. After a relaunch it goes on from the saved start of the work.
    static func percent(_ task: ImageTask, now: Date = Date(), advances: Bool = true) -> Int {
        lock.withLock {
            var entry = followed[task.id] ?? Followed(expected: expectedSeconds(task))
            if followed.count > 200 { followed.removeAll() }
            if advances, let began = task.workBegan, task.phase.isActive { entry.shown = max(entry.shown, estimate(elapsed: now.timeIntervalSince(began), expected: entry.expected)) }
            followed[task.id] = entry
            return entry.shown
        }
    }

    /// Called when the picture is on this device: it teaches the next estimate.
    static func finished(_ task: ImageTask, now: Date = Date()) {
        lock.withLock { followed[task.id] = nil }
        guard let began = task.workBegan else { return }
        let seconds = now.timeIntervalSince(began)
        guard seconds >= 2, seconds <= 600 else { return }
        var all = stored(), key = kind(of: task)
        all[key] = Array(((all[key] ?? []) + [(seconds * 10).rounded() / 10]).suffix(kept))
        if let data = try? JSONEncoder().encode(all) { UserDefaults.standard.set(data, forKey: storeKey) }
    }

    static func forget(_ task: UUID) { lock.withLock { followed[task] = nil } }

    private static func stored() -> [String: [Double]] {
        UserDefaults.standard.data(forKey: storeKey).flatMap { try? JSONDecoder().decode([String: [Double]].self, from: $0) } ?? [:]
    }
}
