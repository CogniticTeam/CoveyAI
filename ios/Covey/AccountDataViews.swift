import SwiftUI
import UIKit

struct AccountDevicesView: View {
    @EnvironmentObject private var model: AppModel
    @State private var devices: [AccountDevice] = []
    @State private var loading = false
    @State private var loaded = false
    @State private var loadRequest = UUID()
    @State private var disconnecting = false
    @State private var pendingLogout: LogoutTarget?

    private enum LogoutTarget {
        case device(AccountDevice)
        case all

        var title: String {
            switch self {
            case .device: L10n.text("退出此设备？")
            case .all: L10n.text("退出所有设备？")
            }
        }

        var button: String {
            switch self {
            case .device: L10n.text("退出登录")
            case .all: L10n.text("退出所有设备")
            }
        }
    }

    private var current: AccountDevice? { devices.first { $0.id == model.accountDeviceID } }
    private var otherDevices: [AccountDevice] { devices.filter { $0.id != model.accountDeviceID } }

    var body: some View {
        SettingsPage {
            SettingsGroup(L10n.text("此设备")) {
                deviceRow(name: current?.name ?? UIDevice.current.localizedModel, icon: "iphone", device: current)
                    .accessibilityIdentifier("device-current")
            }

            SettingsGroup(L10n.text("其他设备")) {
                if loading && !loaded {
                    SkeletonGroup {
                        HStack(spacing: 12) {
                            Skeleton(radius: 12).frame(width: 42, height: 42)
                            VStack(alignment: .leading, spacing: 8) { SkeletonLine(width: 124, height: 16); SkeletonLine(width: 96, height: 13) }
                            Spacer(minLength: 4)
                        }
                        .padding(16)
                    }
                } else if otherDevices.isEmpty && loaded {
                    Text(L10n.text("没有其他登录设备"))
                        .foregroundStyle(CoveyColor.stone)
                        .padding(16)
                }
                ForEach(otherDevices) { device in
                    Button { pendingLogout = .device(device) } label: {
                        deviceRow(name: device.name, icon: icon(for: device.platform), device: device, showsAction: true)
                    }
                    .disabled(loading || disconnecting || !model.canUseAccount)
                    .accessibilityIdentifier("device-session-" + device.id)
                    if device.id != otherDevices.last?.id { SettingsDivider() }
                }

            }
            // The devices take the placeholder's place gently instead of jumping in.
            .animation(.easeOut(duration: 0.2), value: loaded)

            SettingsGroup {
                Button(role: .destructive) { pendingLogout = .all } label: {
                    SettingsRow(icon: "rectangle.portrait.and.arrow.right", title: L10n.text("退出所有设备"),
                                showsChevron: false, isDestructive: true, isLoading: disconnecting)
                }
                .disabled(disconnecting || loading || !model.canUseAccount)
                .accessibilityIdentifier("device-logout-all")
            }
        }
        .navigationTitle(L10n.text("设备管理"))
        .navigationBarTitleDisplayMode(.inline)
        .preference(key: CoveyPanelBusyKey.self, value: disconnecting)
        .task(id: model.identityGeneration) {
            devices = []
            loaded = false
            loading = false
            pendingLogout = nil
            await load(register: true)
        }
        .refreshable { await load() }
        .alert(pendingLogout?.title ?? "", isPresented: Binding(
            get: { pendingLogout != nil }, set: { if !$0 { pendingLogout = nil } }
        ), presenting: pendingLogout) { target in
            Button(target.button, role: .destructive) { Task { await disconnect(target) } }
            Button(L10n.text("取消"), role: .cancel) {}
        } message: { target in
            switch target {
            case .device(let device): Text(verbatim: device.name)
            case .all: Text(L10n.text("此设备也将退出登录。"))
            }
        }
    }

    private func deviceRow(name: String, icon: String, device: AccountDevice?, showsAction: Bool = false) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 19, weight: .medium))
                .frame(width: 42, height: 42)
                .background(CoveyColor.mist, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(name.isEmpty ? L10n.text("设备") : name)
                    .font(.body.weight(.medium))
                if let device, device.updated_at.isFinite, device.updated_at > 0 {
                    let date = Date(timeIntervalSince1970: device.updated_at / 1000)
                    Text(date.formatted(.dateTime.year().month(.abbreviated).day().hour().minute().locale(L10n.locale)))
                        .font(.subheadline)
                        .foregroundStyle(CoveyColor.stone)
                }
            }
            Spacer(minLength: 4)
            if showsAction {
                Image(systemName: "rectangle.portrait.and.arrow.right")
                    .foregroundStyle(CoveyColor.stone)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(showsAction ? L10n.text("退出登录") : "")
    }

    private func icon(for platform: String) -> String {
        switch platform.lowercased() {
        case "ios", "iphone", "android": "iphone"
        case "ipados", "ipad": "ipad"
        case "macos", "mac", "windows", "linux", "desktop": "desktopcomputer"
        case "web": "globe"
        default: "rectangle.on.rectangle"
        }
    }

    private func load(register: Bool = false) async {
        guard !loading, !disconnecting, model.canUseAccount else { return }
        let request = UUID(), identity = model.identityGeneration
        loadRequest = request
        loading = true
        defer { if request == loadRequest { loading = false } }
        do {
            let service = try model.accountDataService()
            if register {
                try await service.registerDevice(id: model.accountDeviceID, name: UIDevice.current.localizedModel, platform: "ios")
            }
            let result = try await service.devices()
            guard !Task.isCancelled, request == loadRequest, identity == model.identityGeneration else { return }
            devices = result.sorted { $0.updated_at > $1.updated_at }
            loaded = true
        } catch {
            if !Task.isCancelled, request == loadRequest, identity == model.identityGeneration {
                model.show(error) { Task { await load(register: !loaded) } }
            }
        }
    }

    private func disconnect(_ target: LogoutTarget) async {
        guard !disconnecting, !loading, model.canUseAccount else { return }
        disconnecting = true
        let identity = model.identityGeneration
        defer { disconnecting = false }
        do {
            switch target {
            case .device(let device):
                guard device.id != model.accountDeviceID else { return }
                try await model.accountDataService().logoutDevice(device.id)
                if identity == model.identityGeneration { devices.removeAll { $0.id == device.id } }
            case .all:
                try await model.logoutEveryDevice()
            }
        } catch {
            if identity == model.identityGeneration { model.show(error) }
        }
    }
}
