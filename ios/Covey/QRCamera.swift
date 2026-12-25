@preconcurrency import AVFoundation
import SwiftUI

/// The camera behind the sign-in scanner: reads QR codes, keeps the picture upright, stills it when told to.
@MainActor
final class QRCameraController: NSObject, ObservableObject {
    enum Start { case running, denied, unavailable, failed }

    @Published private(set) var hasTorch = false
    @Published private(set) var torchOn = false
    @Published private(set) var failed = false
    /// Where the accepted code sits on screen.
    @Published private(set) var codeFrame: CGRect?
    /// Return true to accept the code and stop reading.
    var onCode: ((String) -> Bool)?

    let session = AVCaptureSession()
    fileprivate weak var preview: AVCaptureVideoPreviewLayer? { didSet { followRotation() } }
    /// The session blocks while it starts and stops, so all of that happens here.
    private let queue = DispatchQueue(label: "covey.qr-camera")
    private var device: AVCaptureDevice?
    private var rotation: AVCaptureDevice.RotationCoordinator?
    private var rotationWatch: NSKeyValueObservation?
    private var accepted = false
    private var observers: [NSObjectProtocol] = []

    func start() async -> Start {
        accepted = false
        failed = false
        codeFrame = nil
        #if DEBUG
        if let result = Self.fixture { return startFixture(result) }
        #endif
        guard let device = device ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(for: .video) else { return .unavailable }
        guard await AVCaptureDevice.requestAccess(for: .video) else { return .denied }
        guard !Task.isCancelled else { return .failed }
        if self.device == nil {
            guard configure(device) else { return .failed }
            self.device = device
            hasTorch = device.hasTorch
            followRotation()
        }
        let session = session
        let running = await withCheckedContinuation { continuation in
            queue.async {
                if !session.isRunning { session.startRunning() }
                continuation.resume(returning: session.isRunning)
            }
        }
        return running ? .running : .failed
    }

    func stop() {
        accepted = true
        torchOn = false
        let session = session
        queue.async { if session.isRunning { session.stopRunning() } }
    }

    func setTorch(_ on: Bool) {
        guard let device, device.hasTorch, device.isTorchAvailable, (try? device.lockForConfiguration()) != nil else { return }
        defer { device.unlockForConfiguration() }
        guard device.isTorchModeSupported(on ? .on : .off) else { return }
        device.torchMode = on ? .on : .off
        torchOn = on
    }

    private func configure(_ device: AVCaptureDevice) -> Bool {
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        let output = AVCaptureMetadataOutput()
        guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { return false }
        session.addInput(input)
        guard session.canAddOutput(output) else { session.removeInput(input); return false }
        session.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return false }
        output.metadataObjectTypes = [.qr]
        output.setMetadataObjectsDelegate(self, queue: .main)
        // Beside another app on iPad or an unfolded iPhone Duo.
        if session.isMultitaskingCameraAccessSupported { session.isMultitaskingCameraAccessEnabled = true }
        observers.append(NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if self?.accepted == false { self?.failed = true } }
        })
        return true
    }

    private func followRotation() {
        rotationWatch = nil
        guard let device, let preview else { return }
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: preview)
        rotation = coordinator
        rotationWatch = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak preview] coordinator, _ in
            let angle = coordinator.videoRotationAngleForHorizonLevelPreview
            DispatchQueue.main.async {
                guard let connection = preview?.connection, connection.isVideoRotationAngleSupported(angle) else { return }
                connection.videoRotationAngle = angle
            }
        }
    }

    fileprivate func read(_ payload: String, frame: CGRect?) {
        guard !accepted, onCode?(payload) == true else { return }
        codeFrame = frame
        stop()
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    #if DEBUG
    /// Interface tests have no camera: the launch argument names what the scanner meets.
    private static var fixture: String? {
        let arguments = CommandLine.arguments
        guard let index = arguments.firstIndex(of: "--qr-camera"), arguments.count > index + 1 else { return nil }
        return arguments[index + 1]
    }

    private func startFixture(_ name: String) -> Start {
        switch name {
        case "denied": return .denied
        case "none": return .unavailable
        case "failed": return .failed
        default:
            hasTorch = true
            guard name != "idle" else { return .running }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(1))
                self?.read(name == "wrong" ? "https://example.com" : DesktopQRCode.prefix + String(repeating: name == "expired" ? "e" : "a", count: 64), frame: nil)
            }
            return .running
        }
    }
    #endif
}

extension QRCameraController: AVCaptureMetadataOutputObjectsDelegate {
    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        // Delivered on the main queue, see configure.
        MainActor.assumeIsolated {
            for case let code as AVMetadataMachineReadableCodeObject in objects {
                guard let payload = code.stringValue else { continue }
                read(payload, frame: preview?.transformedMetadataObject(for: code)?.bounds)
            }
        }
    }
}

struct QRCameraPreview: UIViewRepresentable {
    let camera: QRCameraController

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer.videoGravity = .resizeAspectFill
        view.previewLayer.session = camera.session
        camera.preview = view.previewLayer
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {}
}
