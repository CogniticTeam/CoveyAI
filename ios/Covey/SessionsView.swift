import ImageIO
import SwiftUI

struct SessionsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.appWindowLayout) private var layout
    @State private var openingID: UUID?
    @State private var creating = false
    @State private var pendingAction: ConversationAction?
    @State private var localSearch: SidebarSearchOrigin?
    @State private var showsDesktopQR = false
    @ObservedObject private var appUpdate = AppUpdateNotice.shared
    /// What the update notice adds to the two button groups below the list.
    @State private var updateHeight: CGFloat = 0

    var onClose: () -> Void = {}
    var onSearch: ((SidebarSearchOrigin) -> Void)?
    var onChatNavigation: () -> Void = {}
    var onOpenPanel: ((AppSheet) -> Void)?
    var onOpenTab: ((HomeTab) -> Void)?
    var onNavigationBusyChange: (Bool) -> Void = { _ in }
    /// Moves the list while it lies over the chat.
    var drawer: SidebarDisplayClock?
    var isActive = true
    /// Lies over the blurred chat instead of on its own column.
    var isOverlay = false
    var topInset: CGFloat = 0
    var footerBottomInset = CoveyLayout.composerBottomInset
    var contentClearance = AppHeaderClearance()
    var headerClearance = AppHeaderClearance()
    @Environment(\.sideRail) private var rail
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var busy: Bool { openingID != nil || creating || model.isStopping || model.isSigningOut }
    private var background: Color { Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .init(white: 0.085, alpha: 1) : .init(white: 0.977, alpha: 1) }) }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Group {
                // The list slides in from the edge while the two buttons below only fade.
                if let drawer { list.modifier(DrawerSlide(clock: drawer, distance: isOverlay && !reduceMotion ? 150 : 0)) } else { list }
            }
            .frame(maxWidth: isOverlay ? CGFloat(layout.historyWidth) : .infinity)
            if !isOverlay && isActive && !layout.requiresHistoryColumn { collapseButton }
            footer.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .padding(.leading, CGFloat(contentClearance.leading))
        .padding(.trailing, CGFloat(contentClearance.trailing))
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(CoveyColor.controlInk).tint(.primary)
        .background { if !isOverlay { background.ignoresSafeArea() } }
        .onAppear { onNavigationBusyChange(busy) }
        .onChange(of: busy) { _, value in onNavigationBusyChange(value) }
        .onDisappear { onNavigationBusyChange(false) }
        .onChange(of: model.owner) { _, _ in pendingAction = nil; openingID = nil; creating = false }
        .accessibilityAction(.escape) { if !busy { onClose() } }
        .fullScreenCover(item: $localSearch, onDismiss: model.finishSidebarSearchNavigation) { origin in
            SidebarSearchView(origin: origin, close: { localSearch = nil },
                              openedConversation: { localSearch = nil; onClose() })
                .environmentObject(model)
        }
        .conversationActions($pendingAction)
    }

    /// A docked column can be folded away; a book posture keeps history on its own page.
    private var collapseButton: some View {
        SidebarHeaderButton(usesOverlay: false, title: L10n.text("收起历史侧栏"),
                            identifier: layout.usesDockedSidebar ? "chat-history-toggle" : "sidebar-close", action: onClose)
            .disabled(busy)
            .padding(.trailing, CoveyLayout.headerInset + CGFloat(max(0, headerClearance.trailing - contentClearance.trailing)))
            .padding(.top, topInset + CoveyLayout.headerTopInset(systemInset: topInset))
            .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// On iPhone Duo both button groups sit together at the start instead of at the two ends.
    private var besideNew: Bool { isOverlay && rail != nil }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 0) {
            if appUpdate.update != nil {
                SidebarUpdateButton()
                    .padding(.bottom, 12)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { updateHeight = $0 }
                    .onDisappear { updateHeight = 0 }
                    .transition(.opacity)
            }
            footerButtons
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: appUpdate.update)
        .buttonStyle(.plain)
        .padding(.horizontal, besideNew ? AppSideRail.margin : isOverlay ? 38 : 16)
        .padding(.bottom, footerBottomInset)
        .disabled(busy || !isActive)
        .fullScreenCover(isPresented: $showsDesktopQR) { DesktopQRScannerView().environmentObject(model) }
    }

    private var footerButtons: some View {
        HStack(spacing: 0) {
            Button {
                onOpenTab?(.home); newChat()
            } label: {
                // A narrow column keeps the icon only.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) {
                        CoveyGlyph(name: .compose).frame(width: 20)
                        Text(L10n.text("新建")).font(.body.weight(.medium)).lineLimit(1).fixedSize()
                    }
                    .padding(.leading, 20).padding(.trailing, 18)
                    CoveyGlyph(name: .compose).frame(width: 48)
                }
                .foregroundStyle(CoveyColor.accentForeground)
                .frame(height: 48)
                .contentShape(Capsule())
            }
            .coveyGlass(.regular.tint(CoveyColor.action).interactive(), in: Capsule())
            .accessibilityLabel(L10n.text("新对话"))
            .accessibilityIdentifier("sidebar-new-chat")
            if besideNew { Spacer().frame(width: 20) } else { Spacer(minLength: 6) }
            HStack(spacing: isOverlay ? 14 : 2) {
                // Covey for desktop tells people to open the scanner from here.
                Button { showsDesktopQR = true } label: {
                    CoveyGlyph(name: .scan).frame(width: 44, height: 48).contentShape(Rectangle())
                }
                .disabled(!model.canUseAccount)
                .accessibilityLabel(L10n.text("扫码登录")).accessibilityIdentifier("sidebar-desktop-qr")
                Button { presentSearch(.search) } label: {
                    CoveyGlyph(name: .search).frame(width: 44, height: 48).contentShape(Rectangle())
                }
                .accessibilityLabel(L10n.text("搜索")).accessibilityIdentifier("sidebar-search")
                Button {
                    openPanel(.settings)
                } label: {
                    CoveyGlyph(name: .settings, size: 25.2).frame(width: 44, height: 48).contentShape(Rectangle())
                }
                .accessibilityLabel(L10n.text("打开设置"))
                .accessibilityValue(model.account?.displayName ?? "")
                .accessibilityIdentifier("sidebar-account")
                .keyboardShortcut(",", modifiers: .command)
            }
            .padding(.leading, 2).padding(.trailing, 4)
            .coveyGlass(.regular, in: Capsule())
            if besideNew { Spacer(minLength: 0) }
        }
    }

    private var list: some View {
        let pinnedIDs = Set(model.pinnedConversations.map(\.id))
        return HistoryList(pinned: model.pinnedConversations, conversations: model.summaries.filter { !pinnedIDs.contains($0.id) },
                           tabs: model.homeTabs, selected: model.conversation?.id, loaded: model.summaries.count,
                           showsProgress: model.hasMoreHistory || (model.isLoadingHistory && model.summaries.isEmpty && !busy),
                           shares: model.canUseAccount, busy: busy, isActive: isActive, isOverlay: isOverlay,
                           topInset: topInset, footerBottomInset: footerBottomInset + updateHeight, layout: layout,
                           openTab: { tab in
                               guard isActive, !busy else { return }
                               onOpenTab?(tab)
                               // A column beside the page stays; only a drawer over it gets out of the way.
                               if tab == .home { newChat() } else if isOverlay { onClose() }
                           },
                           open: { open($0) }, ask: { pendingAction = $0 },
                           pin: { row, pinned in
                               let owner = model.owner
                               Task { if model.owner == owner { await model.setSidebarPin(pinned, id: row.id) } }
                           },
                           loadMore: { await model.loadHistory() }, reload: { if !busy { await model.loadHistory(reset: true) } })
            .equatable()
    }

    private func openPanel(_ destination: AppSheet) {
        if let onOpenPanel { onOpenPanel(destination) }
        else { model.sheet = destination }
    }

    private func presentSearch(_ origin: SidebarSearchOrigin) {
        guard isActive, !busy, model.canUseAccount else { return }
        if let onSearch { onSearch(origin) } else { localSearch = origin }
    }

    private func open(_ row: ConversationSummary) {
        guard isActive, !busy else { return }
        onChatNavigation()
        let owner = model.owner
        openingID = row.id
        Task {
            defer { openingID = nil }
            if owner == model.owner { await model.openConversation(row.id) }
        }
    }

    private func newChat() {
        guard isActive, !busy else { return }
        onChatNavigation()
        let owner = model.owner
        creating = true
        Task {
            defer { creating = false }
            if owner == model.owner { await model.newConversation() }
        }
    }
}

/// The rows of the history. It is there behind the chat even while closed, so it is drawn again only when its rows or
/// their state change, not with every letter typed or received.
private struct HistoryList: View, Equatable {
    let pinned: [ConversationSummary], conversations: [ConversationSummary]
    let tabs: [HomeTab]
    let selected: UUID?
    let loaded: Int
    let showsProgress: Bool, shares: Bool, busy: Bool, isActive: Bool, isOverlay: Bool
    let topInset: CGFloat, footerBottomInset: CGFloat
    /// The actions below were made for this layout.
    let layout: AppWindowLayout
    let openTab: (HomeTab) -> Void
    let open: (ConversationSummary) -> Void
    let ask: (ConversationAction) -> Void
    let pin: (ConversationSummary, Bool) -> Void
    let loadMore: () async -> Void
    let reload: () async -> Void
    private let languageID = L10n.language.rawValue
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title3) private var navigationSize: CGFloat = 18

    init(pinned: [ConversationSummary], conversations: [ConversationSummary], tabs: [HomeTab], selected: UUID?, loaded: Int,
         showsProgress: Bool, shares: Bool, busy: Bool, isActive: Bool, isOverlay: Bool, topInset: CGFloat, footerBottomInset: CGFloat,
         layout: AppWindowLayout, openTab: @escaping (HomeTab) -> Void, open: @escaping (ConversationSummary) -> Void,
         ask: @escaping (ConversationAction) -> Void, pin: @escaping (ConversationSummary, Bool) -> Void,
         loadMore: @escaping () async -> Void, reload: @escaping () async -> Void) {
        self.pinned = pinned; self.conversations = conversations; self.tabs = tabs; self.selected = selected; self.loaded = loaded
        self.showsProgress = showsProgress; self.shares = shares; self.busy = busy; self.isActive = isActive; self.isOverlay = isOverlay
        self.topInset = topInset; self.footerBottomInset = footerBottomInset; self.layout = layout
        self.openTab = openTab; self.open = open; self.ask = ask; self.pin = pin; self.loadMore = loadMore; self.reload = reload
    }

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.pinned == b.pinned && a.conversations == b.conversations && a.tabs == b.tabs && a.selected == b.selected && a.loaded == b.loaded
            && a.showsProgress == b.showsProgress && a.shares == b.shares && a.busy == b.busy && a.isActive == b.isActive
            && a.isOverlay == b.isOverlay && a.topInset == b.topInset && a.footerBottomInset == b.footerBottomInset
            && a.layout == b.layout && a.languageID == b.languageID
    }

    var body: some View {
        List {
            HStack(spacing: 9) {
                CoveyMark(size: 24)
                Text(verbatim: "Covey").font(.title2.weight(.semibold))
            }
            .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("sidebar-wordmark")
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .padding(.leading, 28).padding(.bottom, 6).sidebarListRow()
            ForEach(tabs) { tab in navigationRow(tab) }
            if !pinned.isEmpty {
                sectionTitle(L10n.text("置顶"))
                ForEach(pinned) { row in conversationRow(row, pinned: true) }
            }
            if !conversations.isEmpty {
                sectionTitle(L10n.text("聊天"))
                ForEach(conversations) { row in conversationRow(row, pinned: false) }
            }
            if showsProgress {
                // Titles on their way, in the rows they will take.
                SkeletonGroup {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach([168, 212, 132] as [CGFloat], id: \.self) { width in
                            SkeletonLine(width: width, height: 16).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        }
                    }
                    .padding(.horizontal, 28)
                }
                    .task(id: loaded) { await loadMore() }
                    .sidebarListRow()
            }
        }
        .listStyle(.plain)
        .buttonStyle(.plain)
        .listRowSpacing(0)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .contentMargins(.horizontal, 0, for: .scrollContent)
        .contentMargins(.top, topInset + (isOverlay ? 24 : 24 + CoveyLayout.headerTopInset(systemInset: topInset)), for: .scrollContent)
        .contentMargins(.bottom, footerBottomInset + 72, for: .scrollContent)
        .scrollIndicators(.hidden)
        .refreshable { await reload() }
        .accessibilityIdentifier("sidebar-list")
        .mask {
            VStack(spacing: 0) {
                LinearGradient(colors: [.black.opacity(0), .black], startPoint: .top, endPoint: .bottom).frame(height: max(12, topInset))
                Color.black
                LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: footerBottomInset + 34)
            }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title).font(.body.weight(.medium)).accessibilityAddTraits(.isHeader)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .padding(.leading, 28).padding(.top, 24).sidebarListRow()
    }

    private func navigationRow(_ tab: HomeTab) -> some View {
        Button { openTab(tab) } label: {
            HStack(spacing: 14) {
                CoveyGlyph(name: tab.glyph).frame(width: 24)
                Text(tab.title).font(.system(size: navigationSize, weight: .medium)).lineLimit(1).minimumScaleFactor(0.75)
            }
            .padding(.leading, 28).padding(.trailing, 16)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
        }
        .disabled(busy || !isActive)
        .accessibilityIdentifier(tab == .home ? "sidebar-home" : tab == .images ? "sidebar-images" : "sidebar-more")
        .sidebarListRow()
    }

    private func conversationRow(_ row: ConversationSummary, pinned: Bool) -> some View {
        let selected = selected == row.id
        return Button { open(row) } label: {
            Text(row.title)
                .font(.body).lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowStyle(selected: selected))
        .disabled(busy)
        .accessibilityLabel(row.title)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu { rowActions(row, pinned: pinned) }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) { rowActions(row, pinned: pinned) }
        .sidebarListRow()
    }

    @ViewBuilder
    private func rowActions(_ row: ConversationSummary, pinned: Bool) -> some View {
        Button(pinned ? L10n.text("取消置顶") : L10n.runtime("pin.action"), systemImage: pinned ? "pin.slash" : "pin") { pin(row, !pinned) }
        Button(L10n.text("重命名"), systemImage: "pencil") { ask(.rename(row.id, row.title)) }
        Button(L10n.text("分享链接"), systemImage: "link") { ask(.share(row.id, row.title)) }
            .disabled(!shares)
        Button(L10n.text("删除"), systemImage: "trash", role: .destructive) { ask(.delete(row.id, row.title)) }
    }
}

/// The highlight is one bar across the list, the same length for every title.
private struct SidebarRowStyle: ButtonStyle {
    let selected: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 18)
            .background {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Color.primary.opacity(configuration.isPressed ? 0.1 : selected ? 0.06 : 0))
                    .padding(.vertical, 2)
            }
            .padding(.horizontal, 10)
    }
}

private extension View {
    func sidebarListRow() -> some View {
        listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
    }
}

struct AccountAvatar: View {
    let profile: AccountProfile?
    var size: CGFloat = 32
    @State private var picture: UIImage?

    var body: some View {
        ZStack {
            Circle().fill(Color(red: 0.93, green: 0.87, blue: 0.94))
            if let picture {
                Image(uiImage: picture).resizable().scaledToFill()
            } else {
                Text(profile?.displayName.prefix(1).uppercased() ?? "T")
                    .font(.system(size: size * (15 / 32), weight: .semibold))
                    .foregroundStyle(Color(red: 0.36, green: 0.23, blue: 0.42))
            }
        }
        .frame(width: size, height: size).clipShape(Circle()).accessibilityHidden(true)
        .task(id: profile?.avatar) {
            picture = nil
            guard let value = profile?.avatar, value.utf8.count <= 300_000,
                  let comma = value.firstIndex(of: ","),
                  ["data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"].contains(String(value[..<comma])),
                  let data = Data(base64Encoded: String(value[value.index(after: comma)...])),
                  let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
                      kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 96] as CFDictionary) else { return }
            picture = UIImage(cgImage: thumb)
        }
    }
}
