import SwiftUI
import UIKit

/// Shows an image stored with an assistant message.
struct GeneratedChatImageView: View {
    @EnvironmentObject private var model: AppModel
    var id: UUID
    @State private var image: UIImage?
    @State private var failed = false
    @State private var showsViewer = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: 480, maxHeight: 420, alignment: .leading)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .modifier(ImageZoomSource(id: ChatImageReference.generated(id).id, radius: 16))
                    .accessibilityLabel(L10n.text("生成的图片"))
                    .onTapGesture { CoveyHaptics.tap(); showsViewer = true }
                    .accessibilityAction { showsViewer = true }
            } else if !failed {
                // The picture's own corners; its proportions are not known before it is read.
                SkeletonGroup { Skeleton(radius: 16).frame(width: 240, height: 240) }
            }
        }
        .task(id: model.owner + id.uuidString) {
            image = nil
            failed = false
            let owner = model.owner
            do {
                let bytes = try await model.generatedImageData(id)
                try Task.checkCancellation()
                guard owner == model.owner, model.canUseAccount else { return }
                guard let value = UIImage(data: bytes) else { failed = true; model.showSentences(L10n.text("无法读取生成的图片。")); return }
                image = value
            } catch { if owner == model.owner, !Task.isCancelled { failed = true; model.show(error) } }
        }
        .onChange(of: model.owner) { _, _ in image = nil }
        .fullScreenCover(isPresented: $showsViewer) {
            ChatImageViewer(initial: .generated(id))
        }
    }
}
