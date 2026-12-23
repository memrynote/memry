import SwiftUI
import UIKit

/// An image filling the band, cropped at a vertical focus the way CSS
/// `object-position: 50% <focus>%` crops it.
struct NoteCoverImage: View {
    let image: UIImage
    let focus: Int

    var body: some View {
        GeometryReader { frame in
            let size = image.size
            let scale = max(
                frame.size.width / max(size.width, 1),
                frame.size.height / max(size.height, 1)
            )
            let width = size.width * scale
            let height = size.height * scale
            Image(uiImage: image)
                .resizable()
                .frame(width: width, height: height)
                .offset(
                    x: (frame.size.width - width) / 2,
                    y: (frame.size.height - height) * CGFloat(focus) / 100
                )
        }
    }
}
