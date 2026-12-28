import SwiftUI

// MARK: - SVG Path Parser (24x24 HugeIcons viewBox)

enum SVGPathParser {
    static func parse(_ d: String) -> Path {
        var path = Path()
        var scanner = ScannerState(d)
        var current = CGPoint.zero
        var subpathStart = CGPoint.zero
        var lastControl: CGPoint?
        var lastCommand: UInt8 = 0

        while scanner.hasMore {
            scanner.skipSeparators()
            guard let next = scanner.peekByte() else { break }

            let command: UInt8
            if isCommand(next) {
                command = scanner.readByte()
            } else if lastCommand != 0 {
                // Implicit repeated command (`M` repeats as `L`, `m` as `l`).
                command = lastCommand == UInt8(ascii: "M") ? UInt8(ascii: "L")
                    : lastCommand == UInt8(ascii: "m") ? UInt8(ascii: "l")
                    : lastCommand
            } else {
                break
            }

            switch command {
            case UInt8(ascii: "M"), UInt8(ascii: "m"):
                guard let x = scanner.readNumber(), let y = scanner.readNumber() else { break }
                let pt = command == UInt8(ascii: "m")
                    ? CGPoint(x: current.x + x, y: current.y + y)
                    : CGPoint(x: x, y: y)
                path.move(to: pt)
                current = pt
                subpathStart = pt
                lastControl = nil

            case UInt8(ascii: "L"), UInt8(ascii: "l"):
                guard let x = scanner.readNumber(), let y = scanner.readNumber() else { break }
                let pt = command == UInt8(ascii: "l")
                    ? CGPoint(x: current.x + x, y: current.y + y)
                    : CGPoint(x: x, y: y)
                path.addLine(to: pt)
                current = pt
                lastControl = nil

            case UInt8(ascii: "H"), UInt8(ascii: "h"):
                guard let x = scanner.readNumber() else { break }
                let nx = command == UInt8(ascii: "h") ? current.x + x : x
                let pt = CGPoint(x: nx, y: current.y)
                path.addLine(to: pt)
                current = pt
                lastControl = nil

            case UInt8(ascii: "V"), UInt8(ascii: "v"):
                guard let y = scanner.readNumber() else { break }
                let ny = command == UInt8(ascii: "v") ? current.y + y : y
                let pt = CGPoint(x: current.x, y: ny)
                path.addLine(to: pt)
                current = pt
                lastControl = nil

            case UInt8(ascii: "C"), UInt8(ascii: "c"):
                guard let x1 = scanner.readNumber(), let y1 = scanner.readNumber(),
                      let x2 = scanner.readNumber(), let y2 = scanner.readNumber(),
                      let x = scanner.readNumber(), let y = scanner.readNumber()
                else { break }
                let rel = command == UInt8(ascii: "c")
                let c1 = rel ? CGPoint(x: current.x + x1, y: current.y + y1) : CGPoint(x: x1, y: y1)
                let c2 = rel ? CGPoint(x: current.x + x2, y: current.y + y2) : CGPoint(x: x2, y: y2)
                let end = rel ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                path.addCurve(to: end, control1: c1, control2: c2)
                current = end
                lastControl = c2

            case UInt8(ascii: "S"), UInt8(ascii: "s"):
                guard let x2 = scanner.readNumber(), let y2 = scanner.readNumber(),
                      let x = scanner.readNumber(), let y = scanner.readNumber()
                else { break }
                let rel = command == UInt8(ascii: "s")
                let c1: CGPoint
                if let prev = lastControl,
                   lastCommand == UInt8(ascii: "C") || lastCommand == UInt8(ascii: "c") ||
                   lastCommand == UInt8(ascii: "S") || lastCommand == UInt8(ascii: "s") {
                    c1 = CGPoint(x: 2 * current.x - prev.x, y: 2 * current.y - prev.y)
                } else {
                    c1 = current
                }
                let c2 = rel ? CGPoint(x: current.x + x2, y: current.y + y2) : CGPoint(x: x2, y: y2)
                let end = rel ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                path.addCurve(to: end, control1: c1, control2: c2)
                current = end
                lastControl = c2

            case UInt8(ascii: "Q"), UInt8(ascii: "q"):
                guard let x1 = scanner.readNumber(), let y1 = scanner.readNumber(),
                      let x = scanner.readNumber(), let y = scanner.readNumber()
                else { break }
                let rel = command == UInt8(ascii: "q")
                let c = rel ? CGPoint(x: current.x + x1, y: current.y + y1) : CGPoint(x: x1, y: y1)
                let end = rel ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                path.addQuadCurve(to: end, control: c)
                current = end
                lastControl = c

            case UInt8(ascii: "T"), UInt8(ascii: "t"):
                guard let x = scanner.readNumber(), let y = scanner.readNumber() else { break }
                let rel = command == UInt8(ascii: "t")
                let c: CGPoint
                if let prev = lastControl,
                   lastCommand == UInt8(ascii: "Q") || lastCommand == UInt8(ascii: "q") ||
                   lastCommand == UInt8(ascii: "T") || lastCommand == UInt8(ascii: "t") {
                    c = CGPoint(x: 2 * current.x - prev.x, y: 2 * current.y - prev.y)
                } else {
                    c = current
                }
                let end = rel ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                path.addQuadCurve(to: end, control: c)
                current = end
                lastControl = c

            case UInt8(ascii: "A"), UInt8(ascii: "a"):
                guard let rx = scanner.readNumber(), let ry = scanner.readNumber(),
                      let rotation = scanner.readNumber(),
                      let largeArc = scanner.readFlag(),
                      let sweep = scanner.readFlag(),
                      let x = scanner.readNumber(), let y = scanner.readNumber()
                else { break }
                let end = command == UInt8(ascii: "a")
                    ? CGPoint(x: current.x + x, y: current.y + y)
                    : CGPoint(x: x, y: y)
                addArc(
                    to: &path,
                    from: current,
                    to: end,
                    rx: rx,
                    ry: ry,
                    xAxisRotationDegrees: rotation,
                    largeArc: largeArc,
                    sweep: sweep
                )
                current = end
                lastControl = nil

            case UInt8(ascii: "Z"), UInt8(ascii: "z"):
                path.closeSubpath()
                current = subpathStart
                lastControl = nil

            default:
                break
            }

            lastCommand = command
        }

        return path
    }

    private static func isCommand(_ b: UInt8) -> Bool {
        switch b {
        case UInt8(ascii: "M"), UInt8(ascii: "m"),
             UInt8(ascii: "L"), UInt8(ascii: "l"),
             UInt8(ascii: "H"), UInt8(ascii: "h"),
             UInt8(ascii: "V"), UInt8(ascii: "v"),
             UInt8(ascii: "C"), UInt8(ascii: "c"),
             UInt8(ascii: "S"), UInt8(ascii: "s"),
             UInt8(ascii: "Q"), UInt8(ascii: "q"),
             UInt8(ascii: "T"), UInt8(ascii: "t"),
             UInt8(ascii: "A"), UInt8(ascii: "a"),
             UInt8(ascii: "Z"), UInt8(ascii: "z"):
            true
        default:
            false
        }
    }

    /// W3C SVG 1.1 F.6.5 endpoint-to-center arc conversion, approximated by cubic Beziers.
    private static func addArc(
        to path: inout Path,
        from p1: CGPoint,
        to p2: CGPoint,
        rx rawRx: CGFloat,
        ry rawRy: CGFloat,
        xAxisRotationDegrees: CGFloat,
        largeArc: Bool,
        sweep: Bool
    ) {
        if p1 == p2 { return }
        var rx = abs(rawRx)
        var ry = abs(rawRy)
        if rx == 0 || ry == 0 {
            path.addLine(to: p2)
            return
        }

        let phi = xAxisRotationDegrees * .pi / 180.0
        let cosPhi = cos(phi)
        let sinPhi = sin(phi)

        let dx2 = (p1.x - p2.x) / 2.0
        let dy2 = (p1.y - p2.y) / 2.0
        let x1p = cosPhi * dx2 + sinPhi * dy2
        let y1p = -sinPhi * dx2 + cosPhi * dy2

        let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
        if lambda > 1.0 {
            let s = sqrt(lambda)
            rx *= s
            ry *= s
        }

        let rx2 = rx * rx
        let ry2 = ry * ry
        let x1p2 = x1p * x1p
        let y1p2 = y1p * y1p
        let num = max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2)
        let den = rx2 * y1p2 + ry2 * x1p2
        let factor = den == 0 ? 0 : sqrt(num / den) * (largeArc == sweep ? -1.0 : 1.0)
        let cxp = factor * (rx * y1p / ry)
        let cyp = factor * (-ry * x1p / rx)

        let cx = cosPhi * cxp - sinPhi * cyp + (p1.x + p2.x) / 2.0
        let cy = sinPhi * cxp + cosPhi * cyp + (p1.y + p2.y) / 2.0

        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let dot = ux * vx + uy * vy
            let len = sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy)
            let clamped = max(-1.0, min(1.0, len == 0 ? 1.0 : dot / len))
            let a = acos(clamped)
            return (ux * vy - uy * vx) < 0 ? -a : a
        }

        let theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
        var dTheta = angle(
            (x1p - cxp) / rx, (y1p - cyp) / ry,
            (-x1p - cxp) / rx, (-y1p - cyp) / ry
        )
        if !sweep && dTheta > 0 { dTheta -= 2 * .pi }
        if sweep && dTheta < 0 { dTheta += 2 * .pi }

        let segments = max(1, Int(ceil(abs(dTheta) / (.pi / 2.0))))
        let step = dTheta / CGFloat(segments)

        func mapPoint(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: cosPhi * rx * x - sinPhi * ry * y + cx, y: sinPhi * rx * x + cosPhi * ry * y + cy)
        }

        var t = theta1
        for _ in 0..<segments {
            let t2 = t + step
            let alpha = (4.0 / 3.0) * tan(step / 4.0)
            let cos1 = cos(t), sin1 = sin(t)
            let cos2 = cos(t2), sin2 = sin(t2)
            let c1 = mapPoint(cos1 - alpha * sin1, sin1 + alpha * cos1)
            let c2 = mapPoint(cos2 + alpha * sin2, sin2 - alpha * cos2)
            let end = mapPoint(cos2, sin2)
            path.addCurve(to: end, control1: c1, control2: c2)
            t = t2
        }
    }

    private struct ScannerState {
        private let bytes: [UInt8]
        private var index = 0

        init(_ text: String) {
            self.bytes = Array(text.utf8)
        }

        var hasMore: Bool { index < bytes.count }

        func peekByte() -> UInt8? {
            index < bytes.count ? bytes[index] : nil
        }

        mutating func readByte() -> UInt8 {
            let b = bytes[index]
            index += 1
            return b
        }

        mutating func skipSeparators() {
            while index < bytes.count {
                let b = bytes[index]
                if b == UInt8(ascii: " ") || b == UInt8(ascii: ",") ||
                   b == UInt8(ascii: "\t") || b == UInt8(ascii: "\n") || b == UInt8(ascii: "\r") {
                    index += 1
                } else {
                    break
                }
            }
        }

        mutating func readFlag() -> Bool? {
            skipSeparators()
            guard let b = peekByte() else { return nil }
            if b == UInt8(ascii: "0") { index += 1; return false }
            if b == UInt8(ascii: "1") { index += 1; return true }
            return nil
        }

        mutating func readNumber() -> CGFloat? {
            skipSeparators()
            let start = index
            if index < bytes.count && (bytes[index] == UInt8(ascii: "+") || bytes[index] == UInt8(ascii: "-")) {
                index += 1
            }
            var hasDigits = false
            while index < bytes.count && bytes[index] >= UInt8(ascii: "0") && bytes[index] <= UInt8(ascii: "9") {
                hasDigits = true
                index += 1
            }
            if index < bytes.count && bytes[index] == UInt8(ascii: ".") {
                index += 1
                while index < bytes.count && bytes[index] >= UInt8(ascii: "0") && bytes[index] <= UInt8(ascii: "9") {
                    hasDigits = true
                    index += 1
                }
            }
            guard hasDigits else {
                index = start
                return nil
            }
            if index < bytes.count && (bytes[index] == UInt8(ascii: "e") || bytes[index] == UInt8(ascii: "E")) {
                let expStart = index
                index += 1
                if index < bytes.count && (bytes[index] == UInt8(ascii: "+") || bytes[index] == UInt8(ascii: "-")) {
                    index += 1
                }
                var expDigits = false
                while index < bytes.count && bytes[index] >= UInt8(ascii: "0") && bytes[index] <= UInt8(ascii: "9") {
                    expDigits = true
                    index += 1
                }
                if !expDigits { index = expStart }
            }
            guard let text = String(bytes: bytes[start..<index], encoding: .utf8),
                  let value = Double(text)
            else {
                return nil
            }
            return CGFloat(value)
        }
    }
}
