# Android rendered blocks, issue #4567

Both emulators opened the same 12-block staging note without Wi-Fi or mobile data. The API 31 writer and the API 37 peer read the same note ID, block kinds, text, LaTeX and language properties through the Rust core. The test removed the note and confirmed deletion on the peer.

## API 37, WebView 145.0.7632.218

| Offline reopen        | Dark                 | Font scale 2.0              |
| --------------------- | -------------------- | --------------------------- |
| ![Light](37-peer.png) | ![Dark](37-dark.png) | ![Large math](37-large.png) |

| Wide formula, scrolled to the end | Resize to 840 pixels                   | Resize to 704 pixels       |
| --------------------------------- | -------------------------------------- | -------------------------- |
| ![Last term](37-wide.png)         | ![Diagram after resize](37-resize.png) | ![Fit diagram](37-fit.png) |

| Original                   | 3× pinch, fingers lifted | One-finger scroll        |
| -------------------------- | ------------------------ | ------------------------ |
| ![Original](37-before.png) | ![Zoom](37-pinch.png)    | ![Scroll](37-scroll.png) |

| Invalid input                         | Code and empty blocks            | Dark code                      | Large code                       |
| ------------------------------------- | -------------------------------- | ------------------------------ | -------------------------------- |
| ![Errors with source](37-invalid.png) | ![Light code](37-light-code.png) | ![Dark code](37-dark-code.png) | ![Large code](37-large-code.png) |

## API 31, WebView 91.0.4472.114

Math renders. The diagram rows show Mermaid source because this provider predates Chromium 98.

| Light                  | Dark                 | Font scale 2.0         | Code and empty blocks |
| ---------------------- | -------------------- | ---------------------- | --------------------- |
| ![Light](31-light.png) | ![Dark](31-dark.png) | ![Large](31-large.png) | ![Code](31-code.png)  |
