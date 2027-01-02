import AVFoundation
import Foundation
import Synchronization

private struct AudioFailure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

// One writer (the hardware input callback), one reader (the conversion queue).
// Neither the converter nor network callbacks run on the hardware thread.
private final class MicRing {
    private let samples: UnsafeMutablePointer<Float>
    private let capacity: Int
    private let written = Atomic<Int>(0)
    private let read = Atomic<Int>(0)
    let failed = Atomic<Bool>(false)
    let stopped = Atomic<Bool>(false)

    init(capacity: Int) {
        self.capacity = capacity
        samples = .allocate(capacity: capacity)
        samples.initialize(repeating: 0, count: capacity)
    }

    deinit {
        samples.deinitialize(count: capacity)
        samples.deallocate()
    }

    func push(_ list: UnsafePointer<AudioBufferList>, count: Int) {
        guard count > 0, !stopped.load(ordering: .relaxed) else { return }
        let cursor = written.load(ordering: .relaxed)
        let first = list.pointee.mBuffers
        // The input connection is non-interleaved Float32. Use the first mic channel.
        guard list.pointee.mNumberBuffers > 0, first.mNumberChannels == 1,
              Int(first.mDataByteSize) >= count * MemoryLayout<Float>.size,
              let source = first.mData?.assumingMemoryBound(to: Float.self),
              cursor - read.load(ordering: .acquiring) + count <= capacity else {
            failed.store(true, ordering: .releasing)
            return
        }
        let start = cursor % capacity
        let n = min(count, capacity - start)
        (samples + start).update(from: source, count: n)
        if n < count { samples.update(from: source + n, count: count - n) }
        written.store(cursor + count, ordering: .releasing)
    }

    var available: Int {
        written.load(ordering: .acquiring) - read.load(ordering: .relaxed)
    }

    func pop(into destination: UnsafeMutablePointer<Float>, count: Int) {
        let cursor = read.load(ordering: .relaxed)
        let start = cursor % capacity
        let n = min(count, capacity - start)
        destination.update(from: samples + start, count: n)
        if n < count { (destination + n).update(from: samples, count: count - n) }
        read.store(cursor + count, ordering: .releasing)
    }
}

// Keep a single resampler across hardware callbacks, including fractional ratios
// such as 44.1 kHz to 16 kHz. Each emitted packet is exactly 320 mono samples.
private final class MicStream {
    let ring: MicRing
    private let converter: AVAudioConverter
    private let input: AVAudioPCMBuffer
    private let output: AVAudioPCMBuffer
    private let packetInput: Int
    private var carry = Data()
    private var lastFrame: TimeInterval?

    init(rate: Double) throws {
        packetInput = Int(ceil(rate / 50))
        ring = MicRing(capacity: packetInput * 25)
        guard let source = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let mono = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                       channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: source, to: mono),
              let input = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: AVAudioFrameCount(packetInput)),
              let output = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: 320) else {
            throw AudioFailure("麦克风不支持转换为 16 kHz 单声道。")
        }
        converter.primeMethod = .none
        self.converter = converter
        self.input = input
        self.output = output
    }

    func pump(_ emit: (Data) -> Void) throws {
        if lastFrame == nil { lastFrame = ProcessInfo.processInfo.systemUptime }
        if ring.failed.load(ordering: .acquiring) {
            throw AudioFailure("麦克风数据积压或格式已变化，请重新开始。")
        }
        while ring.available >= packetInput && !ring.stopped.load(ordering: .acquiring) {
            output.frameLength = 0
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { [input, ring] requested, state in
                let n = min(Int(requested), Int(input.frameCapacity), ring.available)
                guard n > 0, let channel = input.floatChannelData?[0] else {
                    state.pointee = .noDataNow
                    return nil
                }
                input.frameLength = AVAudioFrameCount(n)
                ring.pop(into: channel, count: n)
                state.pointee = .haveData
                return input
            }
            if let error = error { throw error }
            guard status == .haveData || status == .inputRanDry,
                  let pcm = output.int16ChannelData?[0] else {
                throw AudioFailure("麦克风音频转换失败。")
            }
            guard output.frameLength > 0 else { break }
            // Int16 is little-endian on both supported Mac architectures.
            carry.append(UnsafeRawPointer(pcm).assumingMemoryBound(to: UInt8.self),
                         count: Int(output.frameLength) * 2)
            if carry.count >= 640 {
                guard !ring.stopped.load(ordering: .acquiring) else { return }
                emit(Data(carry.prefix(640)))
                carry.removeFirst(640)
                lastFrame = ProcessInfo.processInfo.systemUptime
            }
        }
        if let lastFrame = lastFrame, ProcessInfo.processInfo.systemUptime - lastFrame > 2 {
            throw AudioFailure("麦克风已停止提供音频，请检查输入设备后重试。")
        }
    }
}

/// Main-thread control. Constructing AudioIO does not open any audio device.
final class AudioIO {
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var playbackFormat: AVAudioFormat?
    private var timer: DispatchSourceTimer?
    private var ring: MicRing?
    private var observer: NSObjectProtocol?
    private var onError: ((String) -> Void)?
    private var pending = 0
    private var generation: UInt64 = 0

    // Apple's voice processing may duck other applications even at its lowest
    // setting. Keep it opt-in and recommend headphones for the default route.
    var useVoiceProcessing = false

    init() {}
    deinit { stop() }

    var playing: Bool { pending > 0 && player?.isPlaying == true }

    private func attachMicrophone(to engine: AVAudioEngine) throws -> MicStream {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            throw AudioFailure("请先允许麦克风访问。")
        }
        guard AVCaptureDevice.default(for: .audio) != nil else {
            throw AudioFailure("未找到麦克风，请连接耳机或外接麦克风。")
        }

        let input = engine.inputNode
        if useVoiceProcessing {
            try input.setVoiceProcessingEnabled(true)
            input.isVoiceProcessingAGCEnabled = false
            input.voiceProcessingOtherAudioDuckingConfiguration =
                .init(enableAdvancedDucking: false, duckingLevel: .min)
        }
        let source = input.outputFormat(forBus: 0)
        guard source.channelCount > 0, (8_000...384_000).contains(source.sampleRate),
              source.commonFormat == .pcmFormatFloat32, !source.isInterleaved else {
            throw AudioFailure("麦克风输入格式不可用，请检查系统输入设备。")
        }
        let stream = try MicStream(rate: source.sampleRate)
        let sink = AVAudioSinkNode { [ring = stream.ring] _, count, list in
            ring.push(list, count: Int(count))
            return noErr
        }
        engine.attach(sink)
        #if compiler(>=6.4)
        if #available(macOS 27, *) {
            try engine.connectNode(input, to: sink, format: source)
        } else {
            engine.connect(input, to: sink, format: source)
        }
        #else
        engine.connect(input, to: sink, format: source)
        #endif
        return stream
    }

    func start(microphone: Bool = true, onFrame: @escaping (Data) -> Void,
               onError: @escaping (String) -> Void) throws {
        stop()
        let engine = AVAudioEngine()
        let stream = microphone ? try attachMicrophone(to: engine) : nil
        let output = engine.outputNode.outputFormat(forBus: 0)
        guard output.sampleRate > 0, output.channelCount > 0,
              let format = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1) else {
            throw AudioFailure("未找到可用的音频输出设备。")
        }
        let player = AVAudioPlayerNode()
        engine.attach(player)
        #if compiler(>=6.4)
        if #available(macOS 27, *) {
            try engine.connectNode(player, to: engine.mainMixerNode, format: format)
        } else {
            engine.connect(player, to: engine.mainMixerNode, format: format)
        }
        #else
        engine.connect(player, to: engine.mainMixerNode, format: format)
        #endif
        engine.prepare()
        do {
            try engine.start()
        } catch {
            engine.stop()
            throw error
        }
        self.engine = engine
        self.player = player
        self.playbackFormat = format
        self.onError = onError
        self.ring = stream?.ring

        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { [weak self, weak engine] _ in
            DispatchQueue.main.async { [weak self, weak engine] in
                guard let engine = engine, self?.engine === engine else { return }
                self?.fail("音频设备已变化，请重新开始。")
            }
        }

        guard let stream else { return }
        let queue = DispatchQueue(label: "FlagDive.mic", qos: .userInteractive)
        let clock = DispatchSource.makeTimerSource(queue: queue)
        clock.schedule(deadline: .now(), repeating: .milliseconds(5), leeway: .milliseconds(1))
        clock.setEventHandler { [weak self, weak engine] in
            guard !stream.ring.stopped.load(ordering: .acquiring) else { return }
            do {
                try stream.pump(onFrame)
            } catch {
                stream.ring.stopped.store(true, ordering: .releasing)
                let message = error.localizedDescription
                DispatchQueue.main.async { [weak self, weak engine] in
                    guard let engine = engine, self?.engine === engine else { return }
                    self?.fail(message)
                }
            }
        }
        timer = clock
        clock.resume()
    }

    func play(_ data: Data) {
        guard let engine = engine, let player = player, let format = playbackFormat,
              !data.isEmpty else { return }
        guard engine.isRunning else { return fail("音频设备已停止，请重新开始。") }
        let frames = data.count / 2
        guard data.count.isMultiple(of: 2), frames <= 48_000 else {
            return fail("收到无效的语音数据。")
        }
        guard pending + frames <= 72_000 else {
            return fail("待播放语音超过三秒，已停止以避免延迟累积。")
        }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
              let samples = buffer.floatChannelData?[0] else {
            return fail("无法分配播放缓冲区。")
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        data.withUnsafeBytes { bytes in
            for i in 0..<frames {
                let sample = bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)
                samples[i] = Float(Int16(littleEndian: sample)) / 32768
            }
        }
        pending += frames
        let current = generation
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.generation == current else { return }
                self.pending -= frames
            }
        }
        if !player.isPlaying {
            #if compiler(>=6.4)
            if #available(macOS 27, *) {
                do { try player.playAudio() }
                catch { fail(error.localizedDescription) }
            } else {
                player.play()
            }
            #else
            player.play()
            #endif
        }
    }

    func interrupt() {
        generation &+= 1
        pending = 0
        player?.stop() // Unschedule all buffers, including a partly rendered delta.
    }

    func stop() {
        ring?.stopped.store(true, ordering: .releasing)
        timer?.cancel()
        timer = nil
        if let observer = observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        interrupt()
        engine?.stop()
        player = nil
        engine = nil
        playbackFormat = nil
        ring = nil
        onError = nil
    }

    private func fail(_ message: String) {
        let callback = onError
        stop()
        callback?(message)
    }
}
