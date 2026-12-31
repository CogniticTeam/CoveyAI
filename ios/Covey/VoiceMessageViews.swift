import SwiftUI

/// A voice message: waves, its length, and a width that grows with it. The person's own stands filled on the right,
/// the answer outlined on the left.
struct VoiceBubble: View {
    enum Phase { case ready, playing, busy, failed }
    let seconds: Double?
    let mine: Bool
    let phase: Phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 10) {
            if mine { length; waves } else { waves; length }
        }
        .foregroundStyle(CoveyColor.ink)
        .padding(.horizontal, UserBubble.inset.width)
        .frame(minWidth: 84 + min(1, (seconds ?? 0) / 60) * 136, minHeight: 48, alignment: mine ? .trailing : .leading)
        .background(mine ? CoveyColor.userBubble : CoveyColor.surface, in: UserBubble.shape)
        .overlay { if !mine { UserBubble.shape.strokeBorder(CoveyColor.surfaceBorder, lineWidth: 1) } }
        .contentShape([.interaction, .contextMenuPreview], UserBubble.shape)
    }

    private var waves: some View {
        Image(systemName: phase == .playing && reduceMotion ? "stop.fill" : mine ? "wave.3.left" : "wave.3.right")
            .font(.body.weight(.medium))
            .symbolEffect(.variableColor.iterative, options: .repeating, isActive: phase == .playing && !reduceMotion)
            .frame(minWidth: 18)
    }

    @ViewBuilder private var length: some View {
        switch phase {
        case .busy: ProgressView().controlSize(.small)
        case .failed: Label(L10n.text("重试"), systemImage: "arrow.clockwise").labelStyle(.titleAndIcon).font(.subheadline)
        case .ready, .playing: if let seconds { Text(verbatim: "\(VoiceNote.length(seconds))″").font(.body).monospacedDigit() }
        }
    }

    /// "12 seconds", in the language of the app.
    static func spokenLength(_ seconds: Double) -> String {
        Duration.seconds(VoiceNote.length(seconds)).formatted(.units(allowed: [.minutes, .seconds], width: .wide).locale(L10n.locale))
    }
}

/// The bubble of a message in the conversation.
struct VoiceNoteBubble: View {
    let model: AppModel
    @ObservedObject var notes: VoiceNotes
    @ObservedObject var readout: ChatReadoutController
    let message: ChatMessage
    @Environment(\.scenePhase) private var scenePhase

    private struct Turn: Equatable { let note: UUID?, state: VoiceNote.State?, active: Bool }

    var body: some View {
        let note = message.voice, mine = message.role == .user
        let working = note.map { notes.working.contains($0.id) } ?? false
        let phase: VoiceBubble.Phase = working ? .busy : readout.messageID == message.id ? .playing : note?.state == .failed ? .failed : .ready
        Button { tap(note, phase) } label: { VoiceBubble(seconds: note?.seconds, mine: mine, phase: phase) }
            .buttonStyle(ComposerButtonStyle())
            .accessibilityLabel(mine ? L10n.text("你：\(L10n.text("语音消息"))") : L10n.text("语音消息"))
            .accessibilityValue(working ? L10n.text("正在处理…") : [note?.seconds.map(VoiceBubble.spokenLength), message.text].compactMap { $0 }.joined(separator: ", "))
            .accessibilityIdentifier(mine ? "voice-message-mine" : "voice-message-reply")
            // The newest answer is read into its bubble as soon as it is complete and on the screen.
            .task(id: Turn(note: note?.id, state: note?.state, active: scenePhase == .active)) {
                if scenePhase == .active, note?.state == .pending, !mine { model.speakReply(message.id, asked: false) }
            }
    }

    private func tap(_ note: VoiceNote?, _ phase: VoiceBubble.Phase) {
        guard let note, phase != .busy else { return }
        guard note.state == .ready else { return model.speakReply(message.id, asked: true) }
        readout.toggleNote(message.id) { try await model.voiceData(note) } failed: { _ in
            // Sounds stay on the device they were made on. An answer can be read again; a recording leaves only its words.
            if message.role == .assistant { model.speakReply(message.id, asked: true) }
            else { model.setVoiceText(true, message: message.id); model.banner = L10n.text("此设备上没有这段录音") }
        }
    }
}

/// What was just said, until its words are known. Held, it can be removed; a tap tries again after a failure.
struct PendingVoiceRow: View {
    @EnvironmentObject private var model: AppModel
    let pending: PendingVoiceMessage
    let readout: ChatReadoutController

    var body: some View {
        Button { if pending.failed { readout.stop(); model.retryVoiceMessage() } } label: {
            VoiceBubble(seconds: pending.seconds, mine: true, phase: pending.failed ? .failed : .busy)
        }
        .buttonStyle(ComposerButtonStyle())
        .modifier(MessageLongPressMenu(actions: {
            [MessageMenuAction(title: L10n.text("删除"), symbol: "trash", enabled: true, role: .destructive) { model.discardVoiceMessage() }]
        }))
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityLabel(L10n.text("你：\(L10n.text("语音消息"))"))
        .accessibilityValue(pending.failed ? L10n.text("重试") : L10n.text("正在转写…"))
        .accessibilityIdentifier("voice-message-pending")
    }
}
