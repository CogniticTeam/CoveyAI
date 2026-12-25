import SwiftUI

struct NowView: View {
    @EnvironmentObject private var model: AppModel
    @ScaledMetric(relativeTo: .title3) private var titleSize: CGFloat = 19
    /// Picked anew for each conversation; an id, so a language switch keeps the same line.
    @State private var welcomeID: String?
    private var slot: WelcomeLines.DaySlot { .init(hour: Calendar.current.component(.hour, from: Date())) }

    var body: some View {
        VStack(spacing: 20) {
            VStack(spacing: 6) {
                CoveyMark(size: 34).foregroundStyle(CoveyColor.ink).accessibilityHidden(true).padding(.bottom, 14)
                Text(WelcomeLines.greeting(for: slot))
                    .accessibilityIdentifier("chat-welcome-title")
                    .font(.system(size: titleSize * 1.15, weight: .semibold))
                    .foregroundStyle(CoveyColor.ink)
                    .accessibilityAddTraits(.isHeader)
                Text(WelcomeLines.text(for: welcomeID ?? WelcomeLines.classicID))
                    .accessibilityIdentifier("chat-welcome-line")
                    .font(.system(size: titleSize * 0.9))
                    .foregroundStyle(CoveyColor.stone)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
                if model.canUseAccount, model.selectedModel == nil, !model.isRefreshingModels {
                    Button(model.isSpecialEdition ? L10n.text("重试连接") : L10n.text("选择模型")) {
                        if model.isSpecialEdition { Task { await model.refreshAccount() } }
                        else { model.sheet = .models }
                    }
                    .font(.footnote).buttonStyle(.bordered)
                }
        }
        .padding(.horizontal, 28)
        .padding(.vertical, 32)
        .frame(maxWidth: .infinity)
        .onAppear { welcomeID = WelcomeLines.next() }
        .onChange(of: model.conversation?.id) { _, _ in welcomeID = WelcomeLines.next() }
    }
}
