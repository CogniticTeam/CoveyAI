import StoreKit
import SwiftUI

struct SubscriptionQuotaView: View {
    @EnvironmentObject private var model: AppModel
    /// Opened from a deep link: show the plans straight away, with this page underneath to go back to.
    @State private var showsOffers: Bool

    init(opensOffers: Bool = false) {
        _showsOffers = State(initialValue: opensOffers)
    }

    var body: some View {
        SubscriptionQuotaContent(owner: model.owner)
            .id(model.owner + "|" + String(model.canUseAccount))
            .navigationTitle(L10n.text("订阅与额度"))
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(isPresented: $showsOffers) { SubscriptionOffersView() }
    }
}

private struct SubscriptionQuotaContent: View {
    let owner: String
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var store = AppStoreSubscriptions.shared
    @State private var quota: AccountQuotaOverview?
    @State private var loading = false
    @State private var loadFailed = false
    @State private var selectedCard: AccountQuotaOverview.Card?
    @State private var resetting = false

    var body: some View {
        SettingsPage {
            SettingsGroup(L10n.text("当前套餐")) {
                if let quota, model.canUseAccount {
                    SettingsRow(icon: "creditcard", title: SubscriptionOffer.name(for: quota.subscription), showsChevron: false)
                        .accessibilityIdentifier("account-subscription-plan")
                    if let expiresAt = date(from: quota.subscription?.expiresAt) {
                        SettingsDivider()
                        SettingsRow(icon: "calendar",
                                    title: quota.subscription?.isPromotion == true ? L10n.text("免费使用至") : L10n.text("订阅到期"),
                                    value: quota.subscription?.isPromotion == true ? momentLabel(expiresAt) : dayLabel(expiresAt), showsChevron: false)
                    }
                    if quota.subscription?.isPromotion == true {
                        SettingsDivider()
                        notice(L10n.text("节日期间免费使用 Pro 权益，结束后恢复原套餐。"))
                            .accessibilityIdentifier("account-subscription-promotion")
                    }
                    SettingsDivider()
                }
                if model.canUseAccount, let plan = store.sandboxPlan(for: owner) {
                    notice(L10n.text("沙盒套餐 \(plan) 已验证"))
                    SettingsDivider()
                }
                NavigationLink { SubscriptionOffersView(currentPlanID: quota?.subscription.flatMap { $0.isPromotion ? nil : $0.planId }) } label: {
                    SettingsRow(icon: "list.bullet.rectangle", title: L10n.text("查看套餐"))
                }
                .accessibilityIdentifier("account-subscription-offers")
            }

            if model.canUseAccount {
                usageGroup
                if let quota { resetCardsGroup(quota) }
            } else {
                SettingsGroup {
                    Button { model.sheet = .login } label: {
                        SettingsRow(icon: "person.crop.circle", title: L10n.text("登录 Covey"))
                    }
                    .disabled(model.isSigningOut)
                }
            }
        }
        .task {
            await reload()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                await reload(reportError: false)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppStoreSubscriptions.changed)) { event in
            guard event.object as? String == owner else { return }
            Task { await reload() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppModel.accountQuotaChanged)) { event in
            guard event.object as? String == owner else { return }
            Task { await reload(reportError: false) }
        }
        .refreshable { if !resetting { await reload() } }
        .confirmationDialog(
            L10n.text("使用重置卡"),
            isPresented: Binding(get: { selectedCard != nil }, set: { if !$0 { selectedCard = nil } }),
            titleVisibility: .visible, presenting: selectedCard
        ) { card in
            Button(L10n.text("确认使用")) {
                Task { await reset(with: card) }
            }
        } message: { _ in
            Text(L10n.text("使用后将消耗一张重置卡，额度立即恢复。"))
        }
    }

    private var usageGroup: some View {
        SettingsGroup(L10n.text("官方模型额度"), footer: L10n.text("DeepSeek 和 Claude 共用，各设备同步。")) {
            if let quota {
                if quota.workWindows.isEmpty {
                    notice(L10n.text("暂时没有可用额度。"))
                }
                ForEach(quota.workWindows) { window in
                    quotaWindow(window)
                    if window.id != quota.workWindows.last?.id { SettingsDivider() }
                }
            } else if loadFailed {
                Button { Task { await reload() } } label: {
                    SettingsRow(icon: "arrow.clockwise", title: L10n.text("重试"), showsChevron: false)
                }
                .accessibilityIdentifier("account-quota-retry")
            } else {
                // Two windows, each a name, what is left and a bar.
                SkeletonGroup {
                    VStack(spacing: 0) {
                        ForEach(0..<2, id: \.self) { row in
                            VStack(alignment: .leading, spacing: 12) {
                                HStack { SkeletonLine(width: 92, height: 16); Spacer(); SkeletonLine(width: 64, height: 14) }
                                SkeletonLine(height: 4)
                                SkeletonLine(width: 132, height: 12)
                            }
                            .padding(16)
                            if row == 0 { SettingsDivider() }
                        }
                    }
                }
            }
        }
        // The allowance takes the placeholders' place gently instead of jumping in.
        .animation(.easeOut(duration: 0.2), value: quota != nil)
    }

    private func quotaWindow(_ window: AccountQuotaOverview.Window) -> some View {
        let remaining = L10n.text("剩余 \(window.remainingShare.formatted(.percent.precision(.fractionLength(0)).locale(L10n.locale)))")
        return VStack(alignment: .leading, spacing: 8) {
            LabeledContent {
                Text(remaining).foregroundStyle(CoveyColor.settingsSecondary).monospacedDigit()
            } label: {
                Text(windowTitle(window.key)).font(.body.weight(.medium))
            }
            ProgressView(value: window.remainingShare)
                .accessibilityLabel(windowTitle(window.key))
                .accessibilityValue(remaining)
            // Usage leaves a rolling window bit by bit, so this is when the allowance starts to come back.
            if let resetAt = date(from: window.resetAt) {
                Text(L10n.text("\(momentLabel(resetAt)) 起恢复"))
                    .font(.footnote).foregroundStyle(CoveyColor.settingsSecondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("account-quota-window-" + window.key)
    }

    /// Only accounts that hold a usable card see this group.
    @ViewBuilder
    private func resetCardsGroup(_ quota: AccountQuotaOverview) -> some View {
        let available = quota.cards.filter { $0.status == "available" }
        if !available.isEmpty {
            SettingsGroup {
                ForEach(available) { card in
                    let day = dayLabel(Date(timeIntervalSince1970: card.expires_at / 1000))
                    Button {
                        selectedCard = card
                    } label: {
                        SettingsRow(icon: "arrow.counterclockwise", title: L10n.text("使用重置卡"), value: L10n.text("\(day) 到期"))
                    }
                    .accessibilityIdentifier("account-quota-reset-card")
                    .disabled(quota.workWindows.isEmpty || resetting || loading || loadFailed)
                    if card.id != available.last?.id { SettingsDivider() }
                }
            }
        }
    }

    private func notice(_ text: String) -> some View {
        Text(text)
            .font(.footnote).foregroundStyle(CoveyColor.settingsSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
    }

    private func reload(reportError: Bool = true) async {
        guard model.canUseAccount, owner == model.owner, !loading else { return }
        loading = true
        loadFailed = false
        defer { loading = false }
        do {
            let snapshot = try await model.accountDataService().quota()
            guard !Task.isCancelled, owner == model.owner, model.canUseAccount else { return }
            quota = snapshot
        } catch {
            guard !Task.isCancelled, owner == model.owner, model.canUseAccount else { return }
            loadFailed = true
            if reportError { model.show(error) { Task { await reload() } } }
        }
    }

    private func reset(with card: AccountQuotaOverview.Card) async {
        guard !resetting, !loading, model.canUseAccount, owner == model.owner else { return }
        resetting = true
        defer { resetting = false }
        do {
            try await model.accountDataService().useQuotaResetCard(card.id)
            guard owner == model.owner, model.canUseAccount else { return }
            model.banner = L10n.text("额度已重置")
        } catch {
            guard owner == model.owner, model.canUseAccount else { return }
            model.show(error)
        }
        await reload()
    }
}

struct SubscriptionOffersView: View {
    private enum BillingCycle: CaseIterable {
        case monthly, yearly

        var name: String {
            switch self {
            case .monthly: L10n.text("月付")
            case .yearly: L10n.text("年付")
            }
        }

        func productID(for offer: SubscriptionOffer) -> String? {
            self == .yearly ? offer.yearlyProductID : offer.monthlyProductID
        }

        func label(for price: String) -> String {
            self == .yearly ? L10n.text("\(price) / 年") : L10n.text("\(price) / 月")
        }
    }

    let currentPlanID: String?
    let playsCelebrationEffects: Bool
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject private var store = AppStoreSubscriptions.shared
    @State private var selectedPlanID: String
    @State private var cycle: BillingCycle = .monthly
    @State private var managesSubscriptions = false
    @State private var feedback: String?
    @State private var activation: SubscriptionActivation?
    @State private var returnToQuota = false
    @State private var channels: AccountDataService.PlanChannels?
    @State private var channelsChecked = false

    private static let paidOffers = SubscriptionOffer.catalog.filter {
        $0.monthlyProductID != nil || $0.yearlyProductID != nil
    }
    private static var recommendedPlanID: String {
        RemoteContent.current.plans.recommended.flatMap { id in paidOffers.contains { $0.id == id } ? id : nil } ?? "pro"
    }

    private let contentWidth: CGFloat = 820

    init(currentPlanID: String? = nil, playsCelebrationEffects: Bool = true) {
        self.currentPlanID = currentPlanID
        self.playsCelebrationEffects = playsCelebrationEffects
        let currentOffer = Self.paidOffers.first { $0.id == currentPlanID }
        _selectedPlanID = State(initialValue: currentOffer?.id ?? Self.recommendedPlanID)
    }

    private var selectedOffer: SubscriptionOffer? {
        Self.paidOffers.first { $0.id == selectedPlanID } ?? Self.paidOffers.first
    }

    /// Free (and an unknown or promotional plan) ranks below every paid plan.
    private var currentRank: Int {
        Self.paidOffers.firstIndex { $0.id == currentPlanID } ?? -1
    }

    private var violet: Color {
        colorScheme == .dark
            ? Color(red: 0.79, green: 0.70, blue: 1)
            : Color(red: 0.32, green: 0.23, blue: 0.54)
    }

    var body: some View {
        GeometryReader { viewport in
            let width = min(contentWidth, max(0, viewport.size.width - 32))
            let columns = width >= 600 && !dynamicTypeSize.isAccessibilitySize ? 2 : 1
            let inlineCheckout = viewport.size.height < 390 || dynamicTypeSize.isAccessibilitySize
            VStack(spacing: 0) {
                if let desktop = channels?.desktop {
                    DesktopPlanNotice(desktop: desktop, appStore: channels?.appStore, managesSubscriptions: $managesSubscriptions)
                        .frame(maxWidth: 560)
                        .frame(maxWidth: .infinity)
                } else if model.canUseAccount, !channelsChecked {
                    // The plans appear only once it is clear that they can be bought here.
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let offer = selectedOffer {
                    let selectedCycle: BillingCycle = offer.monthlyProductID == nil ? .yearly : cycle
                    let product = product(for: offer, cycle: selectedCycle)
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            planCards(columns: columns)
                            includedBenefits
                            if inlineCheckout { checkout(offer, cycle: selectedCycle, product: product) }
                            accountActions
                        }
                        .padding(.top, 8)
                        .padding(.bottom, 20)
                        .frame(width: width, alignment: .leading)
                        .frame(maxWidth: .infinity)
                    }
                    .defaultScrollAnchor(.top, for: .initialOffset)
                    .scrollBounceBehavior(.basedOnSize)
                    .refreshable { await loadProducts() }
                    .accessibilityIdentifier("subscription-offers-scroll")
                    if !inlineCheckout {
                        checkout(offer, cycle: selectedCycle, product: product)
                            .frame(maxWidth: min(width, 560))
                            .padding(.top, 12)
                            .padding(.bottom, 8)
                            .frame(maxWidth: .infinity)
                            .background(alignment: .top) {
                                CoveyColor.settingsBackground
                                    .overlay(alignment: .top) { Rectangle().fill(CoveyColor.settingsSeparator).frame(height: 0.5) }
                                    .ignoresSafeArea(edges: .bottom)
                            }
                    }
                } else {
                    Color.clear.task { model.showError(L10n.text("无法加载套餐信息"), L10n.text("请关闭此页后重试。如果仍然失败，请更新 Covey。")) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
        .foregroundStyle(CoveyColor.ink)
        .tint(CoveyColor.ink)
        .background(CoveyColor.settingsBackground.ignoresSafeArea())
        .navigationTitle(L10n.text("查看套餐"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.system(size: 15, weight: .semibold))
                }
                .accessibilityLabel(L10n.text("关闭"))
                .accessibilityIdentifier("subscription-offers-close")
            }
        }
        .manageSubscriptionsSheet(isPresented: $managesSubscriptions)
        .task(id: model.owner + "|" + String(model.canUseAccount)) {
            await loadChannels()
            if channels?.desktop == nil { await loadProducts() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppModel.accountQuotaChanged)) { event in
            guard event.object as? String == model.owner else { return }
            Task { await loadChannels() }
        }
        .onChange(of: model.owner) { _, _ in
            channels = nil
            channelsChecked = false
            feedback = nil
            activation = nil
            returnToQuota = false
            selectedPlanID = Self.paidOffers.first { $0.id == currentPlanID }?.id ?? Self.recommendedPlanID
            cycle = .monthly
        }
        .onReceive(NotificationCenter.default.publisher(for: AppStoreSubscriptions.activated)) { event in
            guard let success = event.object as? SubscriptionActivation, success.owner == model.owner else { return }
            activation = success
        }
        .fullScreenCover(item: $activation, onDismiss: {
            if returnToQuota { returnToQuota = false; dismiss() }
        }) { success in
            SubscriptionCelebrationView(planName: success.planName, playsEffects: playsCelebrationEffects) {
                activation = nil
            } onViewQuota: {
                returnToQuota = true
                activation = nil
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppStoreSubscriptions.changed)) { event in
            if event.object as? String == model.owner {
                feedback = L10n.text("订阅已同步到 Covey 账号")
                Task { await loadChannels() }
            }
        }
    }

    // MARK: Plan cards

    private func planCards(columns: Int) -> some View {
        let grid = Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: columns)
        return LazyVGrid(columns: grid, alignment: .leading, spacing: 12) {
            ForEach(Array(Self.paidOffers.enumerated()), id: \.element.id) { rank, offer in
                planCard(offer, rank: rank)
            }
        }
        .animation(reduceMotion ? nil : .spring(duration: 0.28, bounce: 0.08), value: selectedPlanID)
        .disabled(store.transactionInProgress)
        .accessibilityIdentifier("subscription-plan-picker")
    }

    private func planCard(_ offer: SubscriptionOffer, rank: Int) -> some View {
        let selected = offer.id == selectedOffer?.id
        let current = offer.id == currentPlanID
        let recommended = !current && offer.id == Self.recommendedPlanID
            && currentRank < (Self.paidOffers.firstIndex { $0.id == Self.recommendedPlanID } ?? 0)
        let lower = !current && rank < currentRank
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        return Button {
            guard !selected else { return }
            cycle = .monthly
            selectedPlanID = offer.id
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(selected ? CoveyColor.ink : CoveyColor.line)
                    .padding(.top, 2)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 10) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            title(offer, current: current, recommended: recommended)
                            Spacer(minLength: 8)
                            price(for: offer, selected: selected, alignment: .trailing)
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            title(offer, current: current, recommended: recommended)
                            price(for: offer, selected: selected, alignment: .leading)
                        }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tagline(for: offer))
                            .font(.subheadline)
                            .foregroundStyle(CoveyColor.settingsSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                        if offer.monthlyProductID != nil, let yearly = product(for: offer, cycle: .yearly)?.displayPrice {
                            Text(L10n.text("或 \(yearly)/年"))
                                .font(.footnote)
                                .monospacedDigit()
                                .foregroundStyle(CoveyColor.settingsSecondary)
                        }
                    }
                    .padding(.top, -4)
                    allowance(for: offer)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(CoveyColor.settingsCard, in: shape)
            .overlay {
                shape
                    .strokeBorder(selected ? CoveyColor.ink : (current ? violet.opacity(0.7) : CoveyColor.settingsSeparator),
                                  lineWidth: selected ? 2 : 1)
                    .allowsHitTesting(false)
            }
            .opacity(lower && !selected ? 0.62 : 1)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("subscription-plan-" + offer.id)
    }

    private func title(_ offer: SubscriptionOffer, current: Bool, recommended: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(offer.title)
                .font(.title3.weight(.semibold))
                .lineLimit(1)
                .fixedSize()
            if current {
                badge(L10n.text("当前套餐"), icon: "checkmark", filled: true)
            } else if recommended {
                badge(L10n.text("推荐"), icon: nil, filled: false)
            }
        }
    }

    /// What every paid plan adds over Free, shown once instead of on each card.
    private var includedBenefits: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(L10n.text("Chat+ 及以上都包含"))
                .font(.subheadline.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 8) {
                allowanceRow("text.alignleft", L10n.text("1M 上下文"))
                allowanceRow("paperclip", L10n.text("每条消息 20 个附件，单个 30 MB"))
            }
            Text(L10n.text("Free：基础额度、128K 上下文、每条 5 个附件（单个 10 MB）、记忆不限条数。"))
                .font(.caption)
                .foregroundStyle(CoveyColor.settingsSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CoveyColor.settingsCard.opacity(0.55), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("subscription-included-benefits")
    }

    private func badge(_ title: String, icon: String?, filled: Bool) -> some View {
        HStack(spacing: 3) {
            if let icon { Image(systemName: icon).font(.caption2.weight(.bold)) }
            Text(title).font(.caption.weight(.semibold))
        }
        .lineLimit(1)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .foregroundStyle(filled ? violet : CoveyColor.settingsSecondary)
        .background {
            if filled {
                Capsule().fill(violet.opacity(0.12))
            } else {
                Capsule().strokeBorder(CoveyColor.line)
            }
        }
        .fixedSize()
    }

    @ViewBuilder
    private func price(for offer: SubscriptionOffer, selected: Bool, alignment: HorizontalAlignment) -> some View {
        let primaryCycle: BillingCycle = offer.monthlyProductID == nil ? .yearly : .monthly
        let primary = product(for: offer, cycle: primaryCycle)?.displayPrice
        VStack(alignment: alignment, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                if let primary {
                    Text(primary)
                        .font(.title3.weight(.semibold))
                        .monospacedDigit()
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .accessibilityIdentifier(selected ? "subscription-selected-price" : "subscription-option-price")
                    Text(primaryCycle == .yearly ? L10n.text("/ 年") : L10n.text("/ 月"))
                        .font(.subheadline)
                        .foregroundStyle(CoveyColor.settingsSecondary)
                } else if store.loading {
                    SkeletonGroup(label: L10n.text("正在获取 App Store 价格…")) { SkeletonLine(width: 72, height: 20) }
                }
            }
        }
    }

    private func allowance(for offer: SubscriptionOffer) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let text = allowanceComparison(for: offer) { allowanceRow("gauge.with.dots.needle.67percent", text) }
            if let credits = offer.allowance, credits["fiveHour"] == nil { allowanceRow("clock", L10n.text("无 5 小时限制")) }
            allowanceRow("sparkles", claudeModels(for: offer))
        }
    }

    /// Haiku is open to everyone, Sonnet and Opus start at Pro, Fable at Max. In mainland China the app itself only has DeepSeek.
    private func claudeModels(for offer: SubscriptionOffer) -> String {
        if model.isSpecialEdition { return offer.id == "plus" ? L10n.text("桌面端可用 Claude Haiku") : L10n.text("桌面端可用更多 Claude 模型") }
        return switch offer.id {
        case "plus": L10n.text("可用 Claude Haiku")
        case "pro": L10n.text("可用 Claude Haiku、Sonnet 和 Opus")
        default: L10n.text("可用全部 Claude 模型")
        }
    }

    /// Plans are compared by how much more they include, worked out from the real limits. Exact Credits stay out of the interface.
    private func allowanceComparison(for offer: SubscriptionOffer) -> String? {
        let comparesWithPro = ["max5", "max20", "ultra"].contains(offer.id)
        guard let limits = offer.allowance,
              let base = SubscriptionOffer.catalog.first(where: { $0.id == (comparesWithPro ? "pro" : "free") })?.allowance,
              let multiple = AllowanceMultiple(of: limits, over: base) else { return nil }
        let times = String(multiple.times)
        return switch (comparesWithPro, multiple.isExact) {
        case (true, true): L10n.text("额度为 Pro 的 \(times) 倍")
        case (true, false): L10n.text("额度为 Pro 的 \(times) 倍以上")
        case (false, true): L10n.text("额度为 Free 的 \(times) 倍")
        case (false, false): L10n.text("额度为 Free 的 \(times) 倍以上")
        }
    }

    private func allowanceRow(_ icon: String, _ text: String) -> some View {
        Label {
            Text(text).font(.footnote).monospacedDigit()
        } icon: {
            Image(systemName: icon).font(.footnote.weight(.medium)).foregroundStyle(CoveyColor.settingsSecondary)
        }
        .labelStyle(.titleAndIcon)
    }

    private func tagline(for offer: SubscriptionOffer) -> String {
        switch offer.id {
        case "plus": L10n.text("更长上下文，更多附件")
        case "pro": L10n.text("解锁 Claude Sonnet 和 Opus")
        case "max5": L10n.text("解锁 Claude Fable")
        case "max20": L10n.text("面向重度工作")
        case "ultra": L10n.text("构建大型项目")
        default: offer.title
        }
    }

    // MARK: Checkout

    private func cyclePicker(_ offer: SubscriptionOffer, selectedCycle: BillingCycle) -> some View {
        HStack(spacing: 4) {
            ForEach(BillingCycle.allCases.filter { $0.productID(for: offer) != nil }, id: \.self) { option in
                let isSelected = selectedCycle == option
                Button {
                    guard !isSelected else { return }
                    cycle = option
                } label: {
                    Text(option.name)
                        .font(.subheadline.weight(isSelected ? .semibold : .medium))
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .foregroundStyle(isSelected ? CoveyColor.ink : CoveyColor.settingsSecondary)
                        .background {
                            if isSelected { Capsule().fill(CoveyColor.settingsCard).shadow(color: .black.opacity(0.08), radius: 2, y: 1) }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier(option == .monthly ? "subscription-cycle-monthly" : "subscription-cycle-yearly")
            }
        }
        .padding(3)
        .background(CoveyColor.mist.opacity(0.7), in: Capsule())
        .disabled(store.transactionInProgress)
    }

    private func checkout(_ offer: SubscriptionOffer, cycle: BillingCycle, product: Product?) -> some View {
        let title = L10n.text("订阅 \(offer.title)")
        let displayedPrice = product.map { cycle.label(for: $0.displayPrice) }
        let hasCycles = offer.monthlyProductID != nil && offer.yearlyProductID != nil
        return VStack(spacing: 10) {
            if let message = feedback {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(CoveyColor.stone)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("app-store-subscription-feedback")
            }
            if hasCycles { cyclePicker(offer, selectedCycle: cycle) }
            Button {
                if !model.canUseAccount {
                    model.sheet = .login
                } else if !AppStore.canMakePayments {
                    model.showError(AppErrorText.purchasesOff.title, AppErrorText.purchasesOff.message)
                } else if let product {
                    let owner = model.owner
                    Task { await purchase(product, owner: owner) }
                } else {
                    feedback = nil
                    // A retry only loads prices. The next tap confirms the priced offer.
                    Task { await loadProducts() }
                }
            } label: {
                HStack(spacing: 6) {
                    Text(title)
                    if let displayedPrice {
                        Text(verbatim: "·").opacity(0.6)
                        Text(displayedPrice).monospacedDigit()
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.75)
            }
            .buttonStyle(InkButtonStyle())
            .disabled(model.isSigningOut || store.transactionInProgress || (model.canUseAccount && store.loading))
            .accessibilityLabel(displayedPrice.map { L10n.text("订阅 \(offer.title) \($0)") } ?? title)
            .accessibilityIdentifier(cycle.productID(for: offer).map { "purchase-" + $0 } ?? "subscription-purchase")
            Text(L10n.text("按所选周期自动续订，可在 App Store 管理或取消。"))
                .font(.caption)
                .foregroundStyle(CoveyColor.stone)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 4)
    }

    private var accountActions: some View {
        let stacked = dynamicTypeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 18))
        return VStack(spacing: 0) {
            layout {
                Button {
                    let owner = model.owner
                    Task { await restore(owner: owner) }
                } label: {
                    Text(L10n.text("恢复购买")).frame(minHeight: 44)
                }
                .accessibilityIdentifier("account-app-store-restore")
                .disabled(!model.canUseAccount || store.transactionInProgress)
                Button { managesSubscriptions = true } label: {
                    Text(L10n.text("App Store 订阅管理")).frame(minHeight: 44)
                }
                .accessibilityIdentifier("account-app-store-subscriptions")
            }
            .foregroundStyle(CoveyColor.ink)
            layout {
                Link(destination: SettingsLinks.terms) { Text(L10n.text("服务协议")).frame(minHeight: 36) }
                Link(destination: SettingsLinks.privacy) { Text(L10n.text("隐私政策")).frame(minHeight: 36) }
            }
            .foregroundStyle(CoveyColor.stone)
        }
        .frame(maxWidth: .infinity)
        .font(.footnote.weight(.medium))
        .multilineTextAlignment(.center)
        .buttonStyle(.plain)
    }

    private func product(for offer: SubscriptionOffer, cycle: BillingCycle) -> Product? {
        cycle.productID(for: offer).flatMap { store.products[$0] }
    }

    private func purchase(_ product: Product, owner: String) async {
        guard owner == model.owner else { return }
        feedback = nil
        do {
            let outcome = try await store.purchase(product, model: model)
            guard owner == model.owner else { return }
            switch outcome {
            case .purchased: feedback = L10n.text("订阅已同步到 Covey 账号")
            case .pending: feedback = L10n.text("购买等待 Apple 确认")
            case .cancelled: break
            case .syncing: feedback = L10n.text("Apple 已确认购买，正在同步套餐")
            case .sandbox(let plan): feedback = L10n.text("沙盒套餐 \(plan) 已验证")
            }
        } catch {
            guard owner == model.owner else { return }
            model.show(error)
            await loadChannels()
        }
    }

    /// Without an answer the plans stay available: the server refuses a purchase that should not happen.
    private func loadChannels() async {
        let owner = model.owner
        guard model.canUseAccount, let service = try? model.accountDataService() else { return }
        let latest = try? await service.planChannels()
        guard owner == model.owner, !Task.isCancelled else { return }
        if let latest { channels = latest }
        channelsChecked = true
    }

    private func loadProducts() async {
        do {
            try await store.loadProducts()
            if !store.loading, model.canUseAccount, let offer = selectedOffer,
               product(for: offer, cycle: offer.monthlyProductID == nil ? .yearly : cycle) == nil {
                model.showError(L10n.text("暂时无法获取此套餐的价格"), L10n.text("请检查网络，或稍后重试。")) { Task { await loadProducts() } }
            }
        } catch { model.show(error) { Task { await loadProducts() } } }
    }

    private func restore(owner: String) async {
        guard owner == model.owner else { return }
        feedback = nil
        do {
            let restored = try await store.restore(model: model)
            guard owner == model.owner else { return }
            if restored.count > 0 { feedback = L10n.text("订阅已同步到 Covey 账号") }
            else if let plan = restored.sandboxPlan { feedback = L10n.text("沙盒套餐 \(plan) 已验证") }
            else { feedback = L10n.text("此 Apple 账户没有可恢复的 Covey 订阅。") }
        } catch StoreKitError.userCancelled {
        } catch is CancellationError {
        } catch {
            if owner == model.owner { model.show(error) }
        }
    }


}

/// Instead of the plans while one bought on Desktop runs. Shows the way to a refund when the App Store was paid all the same.
private struct DesktopPlanNotice: View {
    let desktop: AccountDataService.PlanChannels.Plan
    let appStore: AccountDataService.PlanChannels.Plan?
    @Binding var managesSubscriptions: Bool
    @EnvironmentObject private var model: AppModel
    @State private var refundTransaction: UInt64 = 0
    @State private var requestsRefund = false
    @State private var refundSent = false

    private var expiry: String { desktop.expiry.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day()) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 10) {
                    Image(systemName: "desktopcomputer").font(.title2).accessibilityHidden(true)
                    Text(L10n.text("您已经在 Desktop 端订阅了套餐")).font(.title3.weight(.semibold))
                    Text(L10n.text("当前套餐为 \(desktop.plan)。请在 \(expiry)（到期日期）后再从 App Store 订阅。"))
                        .font(.subheadline)
                        .foregroundStyle(CoveyColor.stone)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("subscription-desktop-plan")
                if let appStore, appStore.inactive == true {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L10n.text("App Store 的 \(appStore.plan) 订阅暂未生效")).font(.headline)
                        Text(L10n.text("Desktop 端套餐到期前，这笔购买不会生效。请向 Apple 申请退款，并关闭自动续订。"))
                            .font(.subheadline)
                            .foregroundStyle(CoveyColor.stone)
                        if refundSent {
                            Text(L10n.text("退款申请已提交，由 Apple 审核。")).font(.subheadline)
                        }
                        Button { Task { await requestRefund() } } label: { Text(L10n.text("申请退款")) }
                            .buttonStyle(InkButtonStyle())
                            .padding(.top, 6)
                            .accessibilityIdentifier("subscription-request-refund")
                        Button { managesSubscriptions = true } label: {
                            Text(L10n.text("关闭自动续订")).font(.footnote.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.plain)
                    }
                    .accessibilityIdentifier("subscription-app-store-unused")
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24)
            .padding(.vertical, 28)
        }
        .scrollBounceBehavior(.basedOnSize)
        .refundRequestSheet(for: refundTransaction, isPresented: $requestsRefund) { result in
            if case .success(.success) = result { refundSent = true }
        }
    }

    private func requestRefund() async {
        if let transaction = await AppStoreSubscriptions.shared.refundableTransaction() {
            refundTransaction = transaction
            requestsRefund = true
        } else {
            model.showError(L10n.text("这台设备上没有这笔购买"), L10n.text("请用购买时的 Apple 账户登录 App Store，或在 reportaproblem.apple.com 申请退款。"))
        }
    }
}

private func windowTitle(_ key: String) -> String {
    switch key {
    case "fiveHour": L10n.text("5 小时额度")
    case "week": L10n.text("7 天额度")
    case "month": L10n.text("30 天额度")
    default: L10n.text("官方模型额度")
    }
}

private func date(from value: String?) -> Date? {
    guard let value else { return nil }
    return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
        ?? (try? Date.ISO8601FormatStyle().parse(value))
}

private func dayLabel(_ date: Date) -> String {
    let sameYear = Calendar.current.isDate(date, equalTo: .now, toGranularity: .year)
    return date.formatted((sameYear ? Date.FormatStyle.dateTime : .dateTime.year()).month().day().locale(L10n.locale))
}

/// Today's times need no date.
private func momentLabel(_ date: Date) -> String {
    let style = Calendar.current.isDateInToday(date) ? Date.FormatStyle.dateTime : .dateTime.month().day()
    return date.formatted(style.hour().minute().locale(L10n.locale))
}
