// Makes icon.png and link-preview.png in apps/app/src/brand from the SVGs there (docs/brand.md).
// Run from the repo root, on macOS: swift scripts/render-brand.swift
import AppKit
import WebKit

let brand = "apps/app/src/brand/"
func read(_ name: String) -> String { try! String(contentsOfFile: brand + name, encoding: .utf8) }
let font = try! Data(contentsOf: URL(fileURLWithPath: "apps/app/src/theme/aileron-regular.woff2")).base64EncodedString()

let icon = """
<style>body { margin: 0; background: #bb4a35 } svg { display: block; width: 180px; height: 180px }</style>\(read("icon.svg"))
"""
let preview = """
<style>
@font-face { font-family: Aileron; src: url(data:font/woff2;base64,\(font)) }
body { box-sizing: border-box; width: 1200px; height: 630px; margin: 0; padding: 40px; background: #f7f7f4; color: #26251e; font-family: Aileron; -webkit-font-smoothing: antialiased }
.art { display: block; width: 1120px; height: 392px; border-radius: 4px }
p { display: flex; align-items: center; height: 198px; margin: 0; font-size: 68px; letter-spacing: -.03em }
p svg { width: 80px; height: 60px; margin-right: 24px }
span { margin-left: auto; font-size: 34px; letter-spacing: -.015em; color: #55544d }
</style>
\(read("bridge.svg"))<p>\(read("logo.svg"))Postcard<span>Make it with AI. Share it with a link.</span></p>
"""

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

final class Renderer: NSObject, WKNavigationDelegate {
  var jobs = [("icon.png", icon, 180, 180), ("link-preview.png", preview, 1200, 630)]
  var view: WKWebView!

  func next() {
    guard let job = jobs.first else { exit(0) }
    view = WKWebView(frame: NSRect(x: 0, y: 0, width: job.2, height: job.3))
    view.appearance = NSAppearance(named: .aqua)
    view.navigationDelegate = self
    view.loadHTMLString("<!doctype html><meta charset=utf-8>" + job.1, baseURL: nil)
  }

  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    let (name, _, width, height) = jobs.removeFirst()
    // Gives the font time to load.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      view.takeSnapshot(with: nil) { image, error in
        guard let image else { fatalError("\(name): \(String(describing: error))") }
        // One pixel per point, whatever the screen is.
        let bitmap = NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4,
          hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        NSGraphicsContext.current!.imageInterpolation = .high
        image.draw(in: NSRect(x: 0, y: 0, width: width, height: height))
        NSGraphicsContext.current!.flushGraphics()
        try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: brand + name))
        print("wrote", brand + name)
        self.next()
      }
    }
  }
}

let renderer = Renderer()
renderer.next()
app.run()
