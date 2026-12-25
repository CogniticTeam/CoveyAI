// Only compiled by test-interactions.py in a temporary UI-test host. Never part of the shipping target.
import SwiftUI
import UIKit

/// Drives the real screens and reports how long the main thread was busy for each frame.
/// Launch a Release host with `--bench`; every scenario prints one `BENCH` line of JSON.
/// The simulator refreshes at 60 Hz, so the numbers compare two builds with each other. They are not a device's frame rate.
@MainActor
final class PerformanceBench {
    static let isRequested = CommandLine.arguments.contains("--bench")
    private static var started = false

    static func run(_ model: AppModel) async {
        guard isRequested, !started else { return }
        started = true
        await PerformanceBench(model).run()
    }

    private let model: AppModel
    private var busy: [Double] = []
    private var woke = CACurrentMediaTime()
    private var recording = false
    private var observer: CFRunLoopObserver?

    private init(_ model: AppModel) { self.model = model }

    private var window: UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
    }

    private func views<T: UIView>(_ type: T.Type, in root: UIView? = nil) -> [T] {
        guard let root = root ?? window else { return [] }
        return ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { views(type, in: $0) }
    }

    private var transcript: UIScrollView? {
        views(UIScrollView.self).filter { !($0 is UITextView) && !($0 is UICollectionView) }.max { $0.contentSize.height < $1.contentSize.height }
    }

    private static func threadTime() -> Double {
        var value = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &value)
        return Double(value.tv_sec) + Double(value.tv_nsec) / 1e9
    }

    /// Instructions the process has executed. Unlike time, this hardly depends on what else the computer is doing.
    private static func instructions() -> UInt64 {
        typealias Usage = @convention(c) (Int32, Int32, UnsafeMutableRawPointer) -> Int32
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "proc_pid_rusage") else { return 0 }
        var info = [UInt64](repeating: 0, count: 64)
        // rusage_info_v4: a 16-byte identifier, then 64-bit fields; ri_instructions is the 30th of them.
        return unsafeBitCast(symbol, to: Usage.self)(getpid(), 4, &info) == 0 ? info[2 + 29] : 0
    }

    private func run() async {
        // One iteration of the main run loop is the work between waking up and going back to sleep, layout and commit included.
        let activities = CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue
        observer = CFRunLoopObserverCreateWithHandler(nil, activities, true, 2_100_000) { [weak self] _, activity in
            MainActor.assumeIsolated {
                guard let self else { return }
                let now = CACurrentMediaTime()
                if activity == .afterWaiting { self.woke = now }
                else if self.recording { self.busy.append(now - self.woke); self.woke = now }
            }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        await model.bootstrap()
        await pause(2.5)
        if CommandLine.arguments.contains("--bench-dictation") { await dictation(); return }

        await measure("home-idle") { await self.pause(3) }
        await measure("sidebar-home") { await self.toggleSidebar() }
        await measure("typing") { await self.type() }
        model.draft = ""
        await pause(0.5)
        await measure("tabs") {
            for tab in [2, 1, 0, 1, 2, 0, 2, 1, 0] { self.choose(tab); await self.pause(0.5) }
        }
        await measure("keyboard") { await self.toggleKeyboard() }
        await measure("settings-page") {
            for _ in 0..<2 { self.model.sheet = .settings; await self.pause(1); self.model.sheet = nil; await self.pause(0.9) }
        }
        if model.summaries.count > 1 {
            let short = model.summaries[1].id
            await measure("open-short-chat") { await self.model.openConversation(short); await self.pause(0.8) }
            await measure("short-chat-typing") { await self.type() }
            model.draft = ""
            await measure("short-chat-keyboard") { await self.toggleKeyboard() }
            await measure("short-chat-sidebar") { await self.toggleSidebar() }
            await model.newConversation(); await pause(0.7)
        }
        if views(UISegmentedControl.self).first?.numberOfSegments == 3 {
            choose(1); await pause(2)
            await measure("image-page-idle") { await self.pause(2) }
            await measure("image-page-scroll") { await self.scroll() }
            choose(0); await pause(0.7)
        }

        if let long = model.summaries.first {
            await measure("open-long-chat") { await self.model.openConversation(long.id); await self.pause(1.5) }
            await measure("long-chat-idle") { await self.pause(2) }
            await measure("long-chat-scroll") { await self.scroll() }
            await measure("long-chat-typing") { await self.type() }
            model.draft = ""
            await measure("long-chat-sidebar") { await self.toggleSidebar() }
            model.draft = "性能测试"
            await measure("streaming") {
                self.model.sendDraft()
                await self.pause(1)
                let limit = CACurrentMediaTime() + 40
                while self.model.isGenerating, CACurrentMediaTime() < limit { await self.pause(0.1) }
            }
            let reply = model.conversation?.messages.last
            print("BENCH reply status=\(reply.map { String(describing: $0.status) } ?? "none") characters=\(reply?.text.count ?? 0) error=\(reply?.error ?? "none")")
        }
        print("BENCH_DONE")
        fflush(stdout)
    }

    /// Recording by the small microphone, over a long conversation. The microphone itself has to be tapped from outside:
    /// the host waits for it, measures six seconds of recording, and then the frames after "cancel" is tapped.
    private func dictation() async {
        if let long = model.summaries.first { await model.openConversation(long.id); await pause(2) }
        for round in 1...2 {
            print("BENCH_WAITING tap the microphone (\(round))"); fflush(stdout)
            while !model.isVoiceBusy { await pause(0.02) }
            await measure("dictation-begin-\(round)") { await self.pause(1) }
            await measure("dictation-\(round)") { await self.pause(5) }
            print("BENCH_WAITING tap cancel (\(round))"); fflush(stdout)
            while model.isVoiceBusy { await pause(0.02) }
            await measure("dictation-end-\(round)") { await self.pause(1) }
        }
        print("BENCH_DONE"); fflush(stdout)
    }

    private func pause(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private func measure(_ name: String, _ work: () async -> Void) async {
        busy.removeAll(keepingCapacity: true)
        let cpu = Self.threadTime(), work0 = Self.instructions(), wall = CACurrentMediaTime()
        recording = true
        await work()
        recording = false
        let seconds = CACurrentMediaTime() - wall, used = Self.threadTime() - cpu
        let executed = Double(Self.instructions() - work0) / 1e6
        // Shorter wake-ups are timers and input, not frames.
        let frames = busy.filter { $0 > 0.0005 }.sorted()
        func at(_ part: Double) -> Double { frames.isEmpty ? 0 : frames[min(frames.count - 1, Int(Double(frames.count) * part))] * 1000 }
        let over8 = frames.filter { $0 > 1 / 120.0 }.count, over16 = frames.filter { $0 > 1 / 60.0 }.count
        // Time a person waits past the 60 Hz deadline, per second.
        let hitch = frames.reduce(0) { $0 + max(0, $1 - 1 / 60.0) } * 1000 / seconds
        print(String(format: "BENCH {\"name\":\"%@\",\"seconds\":%.2f,\"cpu_ms\":%.0f,\"cpu_percent\":%.1f,\"minstr\":%.0f,\"frames\":%d,\"p50\":%.2f,\"p95\":%.2f,\"max\":%.1f,\"over8\":%d,\"over16\":%d,\"hitch_ms_per_s\":%.1f}",
                     name, seconds, used * 1000, used / seconds * 100, executed, frames.count, at(0.5), at(0.95), (frames.last ?? 0) * 1000, over8, over16, hitch))
        fflush(stdout)
    }

    private func toggleSidebar() async {
        for _ in 0..<4 {
            model.sheet = .history; await pause(0.6)
            model.sheet = nil; await pause(0.6)
        }
    }

    private func toggleKeyboard() async {
        guard let field = views(UITextView.self).first(where: \.isEditable) else { print("BENCH_NO_FIELD"); return }
        for _ in 0..<3 { field.becomeFirstResponder(); await pause(0.7); field.resignFirstResponder(); await pause(0.7) }
    }

    private func type() async {
        for letter in "今天想聊聊怎样把一段很长的旅行计划整理得更清楚一些" { model.draft.append(letter); await pause(0.05) }
    }

    private func choose(_ index: Int) {
        guard let control = views(UISegmentedControl.self).first, index < control.numberOfSegments else { return }
        control.selectedSegmentIndex = index
        control.sendActions(for: .valueChanged)
    }

    /// Down and back up at 30 points a frame, a quick flick.
    private func scroll() async {
        guard let scroll = transcript else { print("BENCH_NO_SCROLL_VIEW"); return }
        let top = -scroll.adjustedContentInset.top
        let bottom = max(top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
        let distance = min(bottom - top, 6000)
        let start = scroll.contentOffset.y > (top + bottom) / 2 ? bottom - distance : top
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let driver = Driver { step in
                let travelled = Double(step) * 30
                guard travelled < distance * 2 else { done.resume(); return false }
                let y = travelled < distance ? travelled : distance * 2 - travelled
                scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: start + y), animated: false)
                return true
            }
            driver.start()
        }
    }

    private final class Driver: NSObject {
        private let step: (Int) -> Bool
        private var count = 0
        init(_ step: @escaping (Int) -> Bool) { self.step = step }
        func start() { CADisplayLink(target: self, selector: #selector(tick)).add(to: .main, forMode: .common) }
        @objc private func tick(_ link: CADisplayLink) { count += 1; if !step(count) { link.invalidate() } }
    }

    /// A long conversation with everything an answer can hold.
    static func messages() -> [ChatMessage] {
        (1...20).flatMap { turn in
            [ChatMessage(role: .user, text: "第 \(turn) 个问题：怎样安排这次行程？"), ChatMessage(role: .assistant, text: answer(turn))]
        }
    }

    static func answer(_ turn: Int) -> String {
        """
        ## 第 \(turn) 部分

        先看**交通**，再看住宿。下午两点之前到车站，路上可以看看[沿途介绍](https://example.com/\(turn))，也可以用 `route \(turn)` 查询。

        这一段说明为什么这样安排：早上人少，适合步行；中午气温高，适合待在室内；傍晚光线好，江边步道最值得走。

        - 上午：博物馆，**提前预约**
        - 中午：老城区吃饭
        - 下午：`江边步道`

        1. 订票
        2. 确认车次
        3. 收拾行李

        > 雨天改走室内路线。

        ```python
        def days(start, end):
            return (end - start).days + \(turn)
        ```

        | 日期 | 地点 | 交通 |
        |---|---|---|
        | 周六 | 老城区 \(turn) | 地铁 |
        | 周日 | 江边 | 步行 |
        """
    }
}
