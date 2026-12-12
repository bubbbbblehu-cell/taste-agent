// Regenerates public/icon/{16,32,48,128}.png from scripts/icon-source.png.
// Usage (from apps/extension): swift scripts/build-icons.swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let sizes = [16, 32, 48, 128]
let tileColor = (r: 0xfb, g: 0xfa, b: 0xf8) // workbench "paper"
let inkColor = (r: 0x1a, g: 0x19, b: 0x17) // workbench "ink"
let cornerRatio = 0.24
let paddingRatio = 0.13

let here = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
let sourceURL = here.appendingPathComponent("icon-source.png")
let outDir = here.deletingLastPathComponent().appendingPathComponent("public/icon")

guard let src = CGImageSourceCreateWithURL(sourceURL as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
  fatalError("Cannot read \(sourceURL.path)")
}

let w = image.width, h = image.height
var rgba = [UInt8](repeating: 0, count: w * h * 4)
let rgbSpace = CGColorSpaceCreateDeviceRGB()
let readCtx = CGContext(data: &rgba, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                        space: rgbSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
readCtx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
readCtx.fill(CGRect(x: 0, y: 0, width: w, height: h))
readCtx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))

// Line art → ink coverage mask (darker pixel = more ink), and its bounding box.
var ink = [UInt8](repeating: 0, count: w * h * 4)
var minX = w, minY = h, maxX = 0, maxY = 0
for i in 0..<(w * h) {
  let lum = 0.2126 * Double(rgba[i * 4]) + 0.7152 * Double(rgba[i * 4 + 1]) + 0.0722 * Double(rgba[i * 4 + 2])
  let a = max(0, min(255, (255 - lum) * 1.15))
  if a > 96 {
    let x = i % w, y = i / w
    minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
  }
  let alpha = a / 255
  ink[i * 4] = UInt8(Double(inkColor.r) * alpha)
  ink[i * 4 + 1] = UInt8(Double(inkColor.g) * alpha)
  ink[i * 4 + 2] = UInt8(Double(inkColor.b) * alpha)
  ink[i * 4 + 3] = UInt8(a)
}
let inkCtx = CGContext(data: &ink, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                       space: rgbSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
let inkImage = inkCtx.makeImage()!

// Square crop centred on the artwork; bitmap rows and cropping(to:) are both top-left based.
let side = max(maxX - minX, maxY - minY)
let cx = Double(minX + maxX) / 2, cy = Double(minY + maxY) / 2
let crop = CGRect(x: cx - Double(side) / 2, y: cy - Double(side) / 2, width: Double(side), height: Double(side))
let artwork = inkImage.cropping(to: crop.integral)!

try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
for size in sizes {
  let s = Double(size)
  let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                      space: rgbSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.interpolationQuality = .high
  let tile = CGPath(roundedRect: CGRect(x: 0, y: 0, width: s, height: s),
                    cornerWidth: s * cornerRatio, cornerHeight: s * cornerRatio, transform: nil)
  ctx.addPath(tile)
  ctx.setFillColor(CGColor(red: CGFloat(tileColor.r) / 255, green: CGFloat(tileColor.g) / 255,
                           blue: CGFloat(tileColor.b) / 255, alpha: 1))
  ctx.fillPath()
  let pad = (s * paddingRatio).rounded()
  ctx.draw(artwork, in: CGRect(x: pad, y: pad, width: s - pad * 2, height: s - pad * 2))

  let url = outDir.appendingPathComponent("\(size).png")
  let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
  guard CGImageDestinationFinalize(dest) else { fatalError("Cannot write \(url.path)") }
  print("wrote \(url.path)")
}
