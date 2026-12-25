import SwiftUI

/// The circled "!" beside the official DeepSeek model: what it is good at, and when it uses more of the allowance.
struct ModelInfoButton: View {
    let option: ChatModel
    @State private var isPresented = false

    var body: some View {
        Button {
            CoveyHaptics.tap()
            isPresented = true
        } label: {
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 17))
                .foregroundStyle(CoveyColor.stone)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.text("关于 \(option.name)"))
        .accessibilityIdentifier("model-info")
        .popover(isPresented: $isPresented, arrowEdge: .top) {
            details
                .padding(16)
                .frame(width: 300, alignment: .leading)
                .presentationCompactAdaptation(.popover)
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L10n.text("DeepSeek 的快速通用模型，适合日常问答、写作、编程和多步骤任务，能一次读完很长的内容。"))
                .foregroundStyle(CoveyColor.ink)
            if let schedule = option.priceSchedule, let now = schedule.current() {
                Divider()
                VStack(alignment: .leading, spacing: 5) {
                    Text(now.isPeak ? L10n.text("现在是高峰时段") : L10n.text("现在是平峰时段"))
                        .fontWeight(.semibold)
                        .foregroundStyle(CoveyColor.ink)
                    Text(L10n.text("高峰时段的额度消耗是平峰的 \(schedule.peakMultiple.formatted(.number.locale(L10n.locale))) 倍。"))
                    Text(hours(schedule))
                    if let next = now.nextChangeAt {
                        let time = next.formatted(.dateTime.month().day().hour().minute().locale(L10n.locale))
                        Text(now.isPeak ? L10n.text("\(time) 转为平峰。") : L10n.text("\(time) 进入高峰。"))
                    }
                }
                .foregroundStyle(CoveyColor.stone)
            }
        }
        .font(.subheadline)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("model-info-content")
    }

    private func hours(_ schedule: PriceSchedule) -> String {
        let local = schedule.localWindows(), hours = local.hours.joined(separator: L10n.text("、"))
        return local.sameClock ? L10n.text("高峰：工作日 \(hours)，中国法定节假日除外。") : L10n.text("高峰（你的时区）：\(hours)，仅限北京时间的工作日，中国法定节假日除外。")
    }
}
