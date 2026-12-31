# Android note portals, PR #8730

API 37, staging debug app, synthetic scratch notes. The host remained on its note route across foreground sync passes. Desktop changed the source, removed the anchor, then deleted the note. The second vault contained no matching portal definitions.

## Cold host, before opening the source

![Cold host, before opening the source](stage-cold.png)

## Open source from the selected block

![Open source from the selected block](stage-source.png)

## Dark mode

![Dark mode](stage-dark.png)

## 200% text, top

![200% text, top](stage-large.png)

## 200% text, scrolled

![200% text, scrolled](stage-large-end.png)

## Arabic and right-to-left rail

![Arabic and right-to-left rail](stage-arabic.png)

## Thursday replaces Sunday after desktop edit

![Thursday replaces Sunday after desktop edit](stage-peer.png)

## Second vault, no garden content

![Second vault, no garden content](stage-workshop.png)

## Back in the original vault

![Back in the original vault](stage-return.png)

## Selected anchor removed

![Selected anchor removed](stage-block.png)

## Source deleted

![Source deleted](stage-missing.png)

## Cold reopen after deletion

![Cold reopen after deletion](stage-reopened.png)

## Literal code and prose anchors

Offline scratch notes on API 31 and 37. The Python expression ends in ` ^mask`. The paragraph below ends in the same suffix but displays only “Explanation”. Each strip shows the reader, a long press, and Select all. After Copy, the clipboard contained exactly `return bits ^mask`.

![API 31 code selection](31-screens.jpg)

![API 37 code selection](37-screens.jpg)
