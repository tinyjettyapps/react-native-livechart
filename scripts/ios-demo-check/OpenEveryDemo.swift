import XCTest

/// Cold-starts the app on each screen and touches it. Told what to do, and tells what it
/// found, through `open-every-demo-ios.mjs`.
final class OpenEveryDemo: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment
  /// Touches go through the home screen's app: through the demo app, XCTest waits for the
  /// charts to stand still first, and live ones never do.
  private let screen = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  func testEveryScreen() throws {
    let app = XCUIApplication(bundleIdentifier: environment["DEMO_APP"]!)
    let folder = URL(fileURLWithPath: environment["DEMO_FOLDER"]!)
    let results = folder.appendingPathComponent("results.txt")
    FileManager.default.createFile(atPath: results.path, contents: nil)
    let log = try FileHandle(forWritingTo: results)

    for name in environment["DEMO_SCREENS"]!.split(separator: ",") {
      let started = Date()
      let problem = open(String(name), in: app, folder: folder)
      let line = [String(name), String(started.timeIntervalSince1970), problem ?? ""].joined(separator: "\t") + "\n"
      try log.write(contentsOf: Data(line.utf8))
    }
  }

  private func open(_ name: String, in app: XCUIApplication, folder: URL) -> String? {
    app.terminate()
    app.open(URL(string: "\(environment["DEMO_SCHEME"]!):///\(name)")!)
    Thread.sleep(forTimeInterval: 5)
    let file = name.replacingOccurrences(of: "/", with: "-")
    let picture = save(folder, file)
    let steps: [(String, () -> Void)] = [
      ("opening", {}),
      ("holding a finger on it", { self.touch(0.45, 0.35, hold: 1.2) }),
      ("dragging sideways", { self.touch(0.3, 0.35, to: (0.7, 0.35)) }),
      ("scrolling down", { self.touch(0.5, 0.75, to: (0.5, 0.25)) }),
      ("holding a finger further down", { self.touch(0.45, 0.5, hold: 1.2) }),
      ("dragging further down", { self.touch(0.3, 0.5, to: (0.7, 0.5)) }),
    ]
    for (step, act) in steps {
      act()
      Thread.sleep(forTimeInterval: 0.4)
      if app.state != .runningForeground { return "is gone after \(step)" }
    }
    _ = save(folder, file + "-touched")
    return picture > Int(environment["DEMO_BLANK_BYTES"]!)! ? nil : "shows nothing"
  }

  private func touch(_ x: Double, _ y: Double, to end: (Double, Double)? = nil, hold: TimeInterval = 0.05) {
    let from = screen.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
    guard let end else { return from.press(forDuration: hold) }
    from.press(forDuration: hold, thenDragTo: screen.coordinate(withNormalizedOffset: CGVector(dx: end.0, dy: end.1)))
  }

  private func save(_ folder: URL, _ name: String) -> Int {
    let png = XCUIScreen.main.screenshot().pngRepresentation
    try? png.write(to: folder.appendingPathComponent(name + ".png"))
    return png.count
  }
}
