import SwiftUI

/// Under a reply that changed the memory: what was kept, and the way to see, edit or delete it.
/// The words are looked up in the memory, so a fact deleted there disappears here too.
struct ReplyMemoryNote: View {
    /// Not observed: during a reply it changes many times a second.
    let model: AppModel
    let changes: [ReplyMemoryChange]
    @State private var kept: [String] = []
    @State private var showsMemory = false

    var body: some View {
        Group {
            if !kept.isEmpty || changes.contains(where: { $0.forgotten == true }) {
                Button { showsMemory = true } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Image(systemName: "brain.head.profile").accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L10n.text("更新了记忆")).foregroundStyle(CoveyColor.stone)
                            ForEach(Array(kept.enumerated()), id: \.offset) { _, text in
                                Text(text).foregroundStyle(CoveyColor.ink.opacity(0.8)).lineLimit(2)
                            }
                        }
                        .multilineTextAlignment(.leading)
                    }
                    .font(.footnote)
                    .foregroundStyle(CoveyColor.stone)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("reply-memory-note")
            }
        }
        .onReceive(model.$memoryRevision) { _ in refresh() }
        .fullScreenCover(isPresented: $showsMemory) {
            NavigationStack {
                MemorySettingsView()
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(L10n.text("关闭"), systemImage: "xmark") { showsMemory = false }
                                .labelStyle(.iconOnly).accessibilityIdentifier("panel-close")
                        }
                    }
            }
            .coveyFeedback()
            .environmentObject(model)
        }
    }

    private func refresh() {
        let items = Dictionary(model.personalMemory.items.map { ($0.id, $0.text) }, uniquingKeysWith: { first, _ in first })
        kept = changes.compactMap { $0.forgotten == true ? nil : items[$0.id] }
    }
}
