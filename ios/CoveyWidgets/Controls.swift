import AppIntents
import SwiftUI
import WidgetKit

// Buttons for Control Center, the two places at the bottom of the Lock Screen, and the Action button.

struct AskControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.cogniticteam.covey.control-ask") {
            ControlWidgetButton(action: OpenQuickEntryIntent(.ask)) { Label("问 Covey", image: "covey.mark") }
        }
        .displayName("问 Covey")
        .description("打开 Covey 并开始提问。")
    }
}

struct CameraControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.cogniticteam.covey.control-camera") {
            ControlWidgetButton(action: OpenQuickEntryIntent(.camera)) { Label("拍照提问", systemImage: "camera") }
        }
        .displayName("拍照提问")
        .description("打开相机，拍一张照片来提问。")
    }
}

struct VoiceControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.cogniticteam.covey.control-voice") {
            ControlWidgetButton(action: OpenQuickEntryIntent(.voice)) { Label("语音提问", systemImage: "mic") }
        }
        .displayName("语音提问")
        .description("打开 Covey，直接说出问题。")
    }
}
