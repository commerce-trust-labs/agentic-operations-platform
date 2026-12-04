// Voiceover recorder for the Control Tower demo video. macOS only, no installs.
//
//   swift voiceover.swift scenes <video.mp4> <cues.tsv> <out.mp4> [scene numbers…]
//       Records one scene (one cue line) at a time. For each scene QuickTime jumps
//       to that point and plays while you read, so you see what's on screen. Redo
//       any scene as often as you like; kept clips are saved in <out>-scenes/.
//       Each clip has its leading/trailing silence trimmed, its level evened out,
//       and is placed at its scene's start time. Then everything is mixed into
//       <out.mp4>. Pass scene numbers (e.g. 3 5) to redo only those scenes; pass
//       "build" to skip recording and just rebuild the video from kept clips.
//       Keys: Enter = record / stop / keep, R = redo, L = listen, S = skip,
//             Q (at any step) = stop and build from the scenes kept so far.
//   swift voiceover.swift record <video.mp4> <cues.tsv> <out.mp4>
//       One continuous take for the whole video. P pauses/resumes, Q abandons.
//   swift voiceover.swift merge <video.mp4> <voice audio file> <out.mp4>
//       Mixes an existing audio file into the video.
//
// The first run asks for microphone permission (and to control QuickTime Player).
import AVFoundation
import Foundation

setvbuf(stdout, nil, _IONBF, 0)
func fail(_ msg: String) -> Never { rawKeys(false); FileHandle.standardError.write((msg + "\n").data(using: .utf8)!); exit(1) }
let args = CommandLine.arguments
let usage = """
usage:
  swift voiceover.swift scenes <video.mp4> <cues.tsv> <out.mp4> [scene numbers… | build]
  swift voiceover.swift record <video.mp4> <cues.tsv> <out.mp4>
  swift voiceover.swift merge  <video.mp4> <audio> <out.mp4>
"""
guard args.count >= 5, ["record", "merge", "scenes"].contains(args[1]), args[1] == "scenes" || args.count == 5 else { fail(usage) }
let mode = args[1]
let videoURL = URL(fileURLWithPath: args[2]).standardizedFileURL
let outURL = URL(fileURLWithPath: args[4]).standardizedFileURL
guard FileManager.default.fileExists(atPath: videoURL.path) else { fail("video not found: \(videoURL.path)") }

func secs(_ s: String) -> Double { let p = s.split(separator: ":").compactMap { Double($0) }; return p.count == 2 ? p[0] * 60 + p[1] : (p.first ?? 0) }
func clock(_ t: Double) -> String { String(format: "%d:%02d", Int(t) / 60, Int(t) % 60) }
func run(_ launch: String, _ a: [String]) { let p = Process(); p.executableURL = URL(fileURLWithPath: launch); p.arguments = a; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice; try? p.run(); p.waitUntilExit() }
func qt(_ cmds: [String]) { run("/usr/bin/osascript", cmds.flatMap { ["-e", "tell application \"QuickTime Player\" to \($0)"] }) }
func qtOpen() { run("/usr/bin/osascript", ["-e", "tell application \"QuickTime Player\"", "-e", "activate", "-e", "open POSIX file \"\(videoURL.path)\"", "-e", "end tell"]) }
func qtPlay(from t: Double) { qt([String(format: "set current time of document 1 to %.2f", t), "play document 1"]) }
func qtPause() { qt(["pause document 1"]) }

// Single-key input without Enter. The terminal is restored on exit or Ctrl-C.
var savedTerm = termios()
var rawOn = false
func rawKeys(_ on: Bool) {
  if on {
    tcgetattr(STDIN_FILENO, &savedTerm)
    var t = savedTerm
    t.c_lflag &= ~tcflag_t(ICANON | ECHO)
    withUnsafeMutablePointer(to: &t.c_cc) { $0.withMemoryRebound(to: cc_t.self, capacity: Int(NCCS)) { $0[Int(VMIN)] = 0; $0[Int(VTIME)] = 0 } }
    tcsetattr(STDIN_FILENO, TCSANOW, &t); rawOn = true
  } else if rawOn {
    tcsetattr(STDIN_FILENO, TCSANOW, &savedTerm); rawOn = false
  }
}
func readKey() -> Character? {
  var b: UInt8 = 0
  guard read(STDIN_FILENO, &b, 1) == 1 else { return nil }
  return b == 13 ? "\n" : Character(UnicodeScalar(b)).lowercased().first
}
/// Waits for one of `keys` ("\n" is Enter).
func waitKey(_ keys: Set<Character>) async -> Character {
  while true {
    if let k = readKey(), keys.contains(k) { return k }
    try? await Task.sleep(nanoseconds: 30_000_000)
  }
}
signal(SIGINT, SIG_IGN)
let sigint = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
sigint.setEventHandler { rawKeys(false); print("\n✖ Stopped."); exit(130) }
sigint.resume()

func loadCues(_ path: String) throws -> [(at: Double, text: String)] {
  try String(contentsOfFile: path, encoding: .utf8).split(separator: "\n").compactMap {
    let f = $0.split(separator: "\t", maxSplits: 1); return f.count == 2 ? (secs(String(f[0])), String(f[1])) : nil
  }
}

func merge(video: URL, audio: URL, out: URL) async throws {
  let v = AVURLAsset(url: video), a = AVURLAsset(url: audio)
  let comp = AVMutableComposition()
  let dur = try await v.load(.duration)
  guard let vt = try await v.loadTracks(withMediaType: .video).first else { fail("no video track") }
  let cvt = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid)!
  try cvt.insertTimeRange(CMTimeRange(start: .zero, duration: dur), of: vt, at: .zero)
  cvt.preferredTransform = try await vt.load(.preferredTransform)
  guard let at = try await a.loadTracks(withMediaType: .audio).first else { fail("no audio track in \(audio.lastPathComponent)") }
  let adur = try await a.load(.duration)
  let cat = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)!
  try cat.insertTimeRange(CMTimeRange(start: .zero, duration: CMTimeMinimum(adur, dur)), of: at, at: .zero)
  try? FileManager.default.removeItem(at: out)
  guard let ex = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetHighestQuality) else { fail("cannot create exporter") }
  ex.shouldOptimizeForNetworkUse = true
  try await ex.export(to: out, as: .mp4)
}

// ── audio helpers for scene mode ──
let RATE = 48_000.0
let pcmSettings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: RATE, AVNumberOfChannelsKey: 1,
                                  AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: true]
func readMono(_ url: URL) throws -> [Float] {
  let f = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
  guard f.length > 0, let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)) else { return [] }
  try f.read(into: buf)
  return Array(UnsafeBufferPointer(start: buf.floatChannelData![0], count: Int(buf.frameLength)))
}
func writeMono(_ x: [Float], to url: URL) throws {
  try? FileManager.default.removeItem(at: url)
  let f = try AVAudioFile(forWriting: url, settings: pcmSettings, commonFormat: .pcmFormatFloat32, interleaved: false)
  guard !x.isEmpty else { return }
  let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(x.count))!
  buf.frameLength = AVAudioFrameCount(x.count)
  x.withUnsafeBufferPointer { buf.floatChannelData![0].update(from: $0.baseAddress!, count: x.count) }
  try f.write(from: buf)
}
func db(_ v: Float) -> Double { 20 * log10(Double(max(v, 1e-6))) }

/// Trims silence at both ends, evens the level (peak to -1 dBFS, at most +26 dB of boost) and adds 10 ms fades.
func polish(_ raw: [Float]) -> (clip: [Float], rawPeak: Float) {
  let peak = raw.reduce(0) { max($0, abs($1)) }
  guard peak > 0.002 else { return ([], peak) }
  let thr = peak * 0.12
  let first = raw.firstIndex { abs($0) > thr }!, last = raw.lastIndex { abs($0) > thr }!
  let a = max(0, first - Int(0.12 * RATE)), b = min(raw.count, last + Int(0.35 * RATE))
  let gain = min(0.89 / peak, 20)
  var y = raw[a..<b].map { $0 * gain }
  let fade = min(Int(0.01 * RATE), y.count / 2)
  for i in 0..<fade { let k = Float(i) / Float(fade); y[i] *= k; y[y.count - 1 - i] *= k }
  return (y, peak)
}

func buildFromScenes(cues: [(at: Double, text: String)], dir: URL, duration: Double) async throws {
  var mix = [Float](repeating: 0, count: Int(duration * RATE) + 1)
  var missing: [Int] = []
  for (i, c) in cues.enumerated() {
    let url = dir.appendingPathComponent(String(format: "scene-%02d.caf", i + 1))
    guard FileManager.default.fileExists(atPath: url.path) else { missing.append(i + 1); continue }
    let clip = try readMono(url), start = Int(c.at * RATE)
    let slot = (i + 1 < cues.count ? cues[i + 1].at : duration) - c.at, len = Double(clip.count) / RATE
    if len > slot + 0.05 { print(String(format: "  ⚠ Scene %d runs %.1f s past the start of the next scene; the two will overlap.", i + 1, len - slot)) }
    for (j, s) in clip.enumerated() where start + j < mix.count { mix[start + j] += s }
  }
  if missing.count == cues.count { print("  Nothing recorded yet, so no video was written."); return }
  if !missing.isEmpty { print("  ⚠ No recording yet for scene \(missing.map(String.init).joined(separator: ", ")); those parts stay silent.") }
  for j in mix.indices { mix[j] = max(-1, min(1, mix[j])) }
  let voice = outURL.deletingPathExtension().appendingPathExtension("caf")
  try writeMono(mix, to: voice)
  print("■ Mixing your voice into the video…")
  try await merge(video: videoURL, audio: voice, out: outURL)
  print("✅ Wrote \(outURL.path)\n   Your voice alone: \(voice.path)")
}

let sem = DispatchSemaphore(value: 0)
Task {
  do {
    if mode == "merge" {
      try await merge(video: videoURL, audio: URL(fileURLWithPath: args[3]).standardizedFileURL, out: outURL)
      print("✅ Wrote \(outURL.path)"); sem.signal(); return
    }
    let cues = try loadCues(args[3])
    guard !cues.isEmpty else { fail("no cues found in \(args[3])") }
    let duration = try await AVURLAsset(url: videoURL).load(.duration).seconds

    if mode == "scenes" {
      let dir = URL(fileURLWithPath: outURL.deletingPathExtension().path + "-scenes")
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let extra = Array(args.dropFirst(5))
      if extra != ["build"] {
        let chosen = extra.compactMap { Int($0) }.filter { (1...cues.count).contains($0) }
        let todo = chosen.isEmpty ? Array(1...cues.count) : chosen
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
          fail("Microphone access was denied. Allow it in System Settings → Privacy & Security → Microphone, then run again.")
        }
        qtOpen()
        print("\nScene-by-scene voiceover: \(todo.count) scene(s). Kept clips go to \(dir.lastPathComponent)/.")
        print("Read each line while the video plays. You can redo any scene before moving on.\n")
        rawKeys(true)
        scenes: for n in todo {
          let c = cues[n - 1], slot = (n < cues.count ? cues[n].at : duration) - c.at
          let keep = dir.appendingPathComponent(String(format: "scene-%02d.caf", n))
          let rawURL = dir.appendingPathComponent(String(format: "scene-%02d.raw.caf", n))
          let pending = dir.appendingPathComponent(String(format: "scene-%02d.pending.caf", n))
          print("━━ Scene \(n) of \(cues.count) · starts \(clock(c.at)) · \(String(format: "%.0f", slot)) s available ━━")
          print("   \(c.text)\n")
          if FileManager.default.fileExists(atPath: keep.path) { print("   (A kept take already exists; recording again replaces it only if you keep the new one.)") }
          take: while true {
            print("   Enter = record    S = skip    Q = stop and build")
            switch await waitKey(["\n", "s", "q"]) {
            case "s": print("   Skipped.\n"); continue scenes
            case "q": break scenes
            default: break
            }
            let rec = try AVAudioRecorder(url: rawURL, settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: RATE, AVNumberOfChannelsKey: 1,
                                                                  AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false])
            guard rec.prepareToRecord() else { fail("could not start the microphone") }
            qtPlay(from: c.at)
            rec.record()
            var stopped = false, quit = false
            while !stopped {
              let t = rec.currentTime
              print(String(format: "\r   ● REC  %4.1f s of %.0f s   (Enter = stop, Q = quit)%@", t, slot, t > slot ? "  ⚠ over" : "        "), terminator: "")
              switch readKey() {
              case "\n": stopped = true
              case "q": stopped = true; quit = true
              default: break
              }
              try await Task.sleep(nanoseconds: 50_000_000)
            }
            rec.stop(); qtPause(); print("")
            if quit { try? FileManager.default.removeItem(at: rawURL); print("   This take was thrown away."); break scenes }
            let (clip, rawPeak) = polish(try readMono(rawURL))
            if clip.isEmpty { print("   ⚠ Nothing was heard. Check the microphone and input volume, then try again.\n"); continue take }
            let len = Double(clip.count) / RATE
            print(String(format: "   Spoken: %.1f s of %.0f s available%@", len, slot,
                         len > slot ? String(format: "  ⚠ %.1f s too long: it will overlap the next scene", len - slot) : "  ✓ fits"))
            if rawPeak < 0.05 { print(String(format: "   ⚠ Quiet (peak %.0f dB). It's been boosted, but move closer or raise the input volume for a cleaner sound.", db(rawPeak))) }
            try writeMono(clip, to: pending)
            while true {
              print("   Enter = keep and go on    R = redo    L = listen with the video    Q = quit without keeping")
              let k = await waitKey(["\n", "r", "l", "q"])
              if k == "r" { print(""); continue take }
              if k == "q" { try? FileManager.default.removeItem(at: pending); try? FileManager.default.removeItem(at: rawURL); print("   This take was thrown away."); break scenes }
              if k == "l" {
                let player = try AVAudioPlayer(contentsOf: pending)
                qtPlay(from: c.at); player.play()
                while player.isPlaying { if readKey() != nil { player.stop() }; try await Task.sleep(nanoseconds: 50_000_000) }
                qtPause(); continue
              }
              try? FileManager.default.removeItem(at: keep)
              try FileManager.default.moveItem(at: pending, to: keep)
              try? FileManager.default.removeItem(at: rawURL)
              print("   ✓ Kept.\n"); continue scenes
            }
          }
        }
        rawKeys(false)
      }
      try await buildFromScenes(cues: cues, dir: dir, duration: duration)
      print("   To redo scene 3, for example, run the same command with 3 at the end.")
      sem.signal(); return
    }

    // ── record: one continuous take ──
    guard await AVCaptureDevice.requestAccess(for: .audio) else {
      fail("Microphone access was denied. Allow it in System Settings → Privacy & Security → Microphone, then run again.")
    }
    let voiceURL = outURL.deletingPathExtension().appendingPathExtension("m4a")
    try? FileManager.default.removeItem(at: voiceURL)
    let rec = try AVAudioRecorder(url: voiceURL, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 160_000])
    guard rec.prepareToRecord() else { fail("could not start the microphone") }

    qtOpen()
    print("\nVideo opened in QuickTime. Recording starts after the countdown and runs \(clock(duration)).")
    print("Read the lines as they appear.   P = pause / resume    Q = abandon this take\n")
    for n in [3, 2, 1] { print("  \(n)…"); try await Task.sleep(nanoseconds: 1_000_000_000) }
    rawKeys(true)
    qtPlay(from: 0)
    rec.record()
    print("● REC\n")
    var next = 0, paused = false, pausedAt = 0.0
    // The timeline clock is the recorder's own length, so pauses never drift the cues or the video.
    while true {
      if let key = readKey() {
        if key == "p" {
          if paused {
            qtPlay(from: pausedAt)
            rec.record(); paused = false
            print("▶ Resumed at \(clock(pausedAt))\n")
          } else {
            pausedAt = rec.currentTime
            rec.pause(); qtPause(); paused = true
            print("⏸  Paused at \(clock(pausedAt)). Press P to resume.\n")
          }
        } else if key == "q" {
          rec.stop(); qtPause(); rawKeys(false)
          try? FileManager.default.removeItem(at: voiceURL)
          print("✖ Take abandoned. Nothing was saved."); exit(0)
        }
      }
      let t = rec.currentTime
      while !paused && next < cues.count && cues[next].at <= t {
        print("▶ \(clock(cues[next].at))  \(cues[next].text)")
        if next + 1 < cues.count { print("     next at \(clock(cues[next + 1].at))\n") } else { print("") }
        next += 1
      }
      if !paused && t >= duration + 0.3 { break }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    rec.stop()
    rawKeys(false)
    print("■ Stopped. Mixing your voice into the video…")
    try await merge(video: videoURL, audio: voiceURL, out: outURL)
    print("✅ Wrote \(outURL.path)\n   Your voice alone: \(voiceURL.path)\n   Play it back; if you want another take, run the same command again.")
  } catch { fail("error: \(error.localizedDescription)") }
  sem.signal()
}
sem.wait()
