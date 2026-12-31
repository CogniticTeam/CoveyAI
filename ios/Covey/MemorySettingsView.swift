import SwiftUI

/// "记忆与偏好": a short profile, reply preferences and saved facts that Covey adds to every new reply.
struct MemorySettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var memory = PersonalMemory()
    @State private var loadedOwner: String?
    @State private var newItem = ""
    @State private var confirmsClear = false
    @FocusState private var addFocused: Bool

    var body: some View {
        Form {
            Group {
                Section {
                    Toggle(L10n.text("使用记忆"), isOn: $memory.enabled)
                        .tint(.green)
                        .accessibilityIdentifier("memory-enabled")
                    Toggle(isOn: $memory.savesAutomatically) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L10n.text("自动记忆"))
                            Text(L10n.text("从对话中自动保存有用的信息")).font(.footnote).foregroundStyle(CoveyColor.settingsSecondary)
                        }
                    }
                    .tint(.green)
                    .disabled(!memory.enabled)
                    .accessibilityIdentifier("memory-automatic")
                } footer: {
                    Text(L10n.text("这些内容会随对话发给你选择的模型。")).settingsCaption()
                }

                Section {
                    field($memory.about, prompt: L10n.text("例如：我是 iOS 开发者，常用 Swift，在上海工作。"), id: "memory-about")
                } header: {
                    Text(L10n.text("关于你")).settingsCaption()
                } footer: {
                    counter(memory.about)
                }

                Section {
                    field($memory.style, prompt: L10n.text("例如：先给结论，再分点说明；代码示例用 Swift。"), id: "memory-style")
                } header: {
                    Text(L10n.text("回答偏好")).settingsCaption()
                } footer: {
                    counter(memory.style)
                }

                Section {
                    ForEach(memory.items) { item in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            if item.pinned == true {
                                Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary)
                                    .accessibilityLabel(L10n.text("置顶"))
                            }
                            Text(item.text).lineLimit(4)
                        }
                    }
                    .onDelete { memory.items.remove(atOffsets: $0) }
                    HStack {
                        TextField(L10n.text("添加一条要记住的事"), text: $newItem, axis: .vertical)
                            .lineLimit(1...4)
                            .focused($addFocused)
                            .submitLabel(.done)
                            .onSubmit(add)
                            .accessibilityIdentifier("memory-new-item")
                        Button(L10n.text("添加"), action: add)
                            .disabled(newItem.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            // Otherwise the tap closes the keyboard first, the row moves and nothing is added.
                            .background(KeyboardDismissExclusion())
                    }
                } header: {
                    Text(L10n.text("记住的事")).settingsCaption()
                } footer: {
                    Text(L10n.text("长按你发出的消息也可添加。")).settingsCaption()
                }

                if !memory.isEmpty {
                    Section {
                        Button(L10n.text("清除全部记忆"), role: .destructive) { confirmsClear = true }
                    }
                }
            }
            .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("记忆与偏好"))
        .navigationBarTitleDisplayMode(.inline)
        .onAppear(perform: load)
        .onChange(of: model.owner) { _, _ in load() }
        .onChange(of: model.personalMemory) { _, value in
            // Another device's edit arrived through sync while this page is open.
            guard loadedOwner == model.owner, value != memory else { return }
            memory = value
        }
        .onChange(of: memory) { _, value in
            guard loadedOwner == model.owner else { return }
            model.personalMemory = value
        }
        .confirmationDialog(L10n.text("清除全部记忆？"), isPresented: $confirmsClear, titleVisibility: .visible) {
            Button(L10n.text("清除全部记忆"), role: .destructive) {
                CoveyHaptics.play(.deleted)
                memory = PersonalMemory(enabled: memory.enabled, automatic: memory.automatic)
            }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: {
            Text(L10n.text("将清除“关于你”“回答偏好”和所有记住的事，无法撤销。"))
        }
    }

    private func load() {
        loadedOwner = nil
        memory = model.personalMemory
        loadedOwner = model.owner
    }

    private func add() {
        var next = memory
        switch next.remember(newItem) {
        case .saved: memory = next; newItem = ""
        case .duplicate: model.banner = L10n.text("记忆中已有这条内容")
        case .empty: break
        case .secret: model.banner = L10n.text("这段内容像是密钥或密码，没有保存到记忆")
        case .identity: model.banner = L10n.text("这段内容像是证件号或卡号，没有保存到记忆")
        }
    }

    private func field(_ text: Binding<String>, prompt: String, id: String) -> some View {
        TextField(prompt, text: Binding(get: { text.wrappedValue },
                                        set: { text.wrappedValue = String($0.prefix(PersonalMemory.fieldLimit)) }),
                  axis: .vertical)
            .lineLimit(3...8)
            .accessibilityIdentifier(id)
    }

    /// The length only matters once it gets close to the limit.
    @ViewBuilder
    private func counter(_ text: String) -> some View {
        if text.count * 5 >= PersonalMemory.fieldLimit * 4 {
            Text(verbatim: "\(text.count)/\(PersonalMemory.fieldLimit)")
                .monospacedDigit().settingsCaption()
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}
