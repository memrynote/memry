---
name: memry-product-design
description: "Design, build, or review Memry product experiences across desktop, mobile, and future platforms. Desktop is the current reference implementation. Each platform keeps Memry's design language while using native interaction and navigation patterns. Do not use for apps/landing."
---

# Design Memry across platforms

This file is the design authority for every Memry product app. It defines the hierarchy, color semantics, typography roles, spacing rhythm, component intent, motion character, accessibility standard, and product tone that every platform must preserve.

Desktop is the current reference implementation. It is the first place to look when this file does not answer a product design question. Mobile is in development and has not shipped. Its current code and Figma files are implementation inputs, not independent design authority. A future tablet, watch, web, or other product app follows the same rule.

Reference does not mean pixel copy. Each platform carries the same Memry decisions through its native navigation, controls, input methods, safe areas, typography metrics, and accessibility behavior.

The landing page is a separate brand surface. Do not copy layout, typography, mascots, CTA treatment, or marketing effects from `apps/landing` into product apps.

## Platform status and authority

| Platform            | Status                        | Design role                                                                |
| ------------------- | ----------------------------- | -------------------------------------------------------------------------- |
| Desktop             | Current product reference     | Resolves unanswered product design questions and proves the system in use  |
| Mobile (`apps/ios`) | In development and unreleased | Adapts the global system to touch and native iOS conventions               |
| Future product apps | Not defined yet               | Start from this file and the desktop reference, then adapt to the platform |
| Landing             | Separate brand surface        | Shares the Memry brand, but does not define product UI                     |

When sources disagree, use this order:

1. `PRODUCT.md` and `DESIGN.md`.
2. The working desktop product for product hierarchy, semantics, and visual character.
3. Platform accessibility and native interaction conventions.
4. The platform's shared theme and component library.
5. Platform Figma files, feature specs, and unfinished screens.

Fix a conflict instead of documenting two approved answers.

## Product and interface context

Memry is an offline-first, end-to-end-encrypted workspace for notes, tasks, projects, journal, calendar, and Agent Chat. People leave it open for hours. The interface must help them keep their thread without competing with their work.

The Memry product character is calm, private, and crafted:

- Calm means a clear focal task, quiet resting states, and depth revealed on demand.
- Private means honest local and sync states, no fake urgency, and no patterns that imply data leaves the device without explanation.
- Crafted means exact typography, alignment, interaction feedback, and state handling. It does not mean decoration.

Memry is a serious personal tool. It must not read as a cold enterprise dashboard, a gamified consumer app, or a crowded productivity suite.

## Use this priority order

When requirements compete, protect them in this order:

1. Preserve user data, platform behavior, accessibility, localization, and backward compatibility.
2. Preserve the user's choices that the platform supports, including theme, accent, font size, font, and density.
3. Make the current task and primary action clear without exposing every feature at once.
4. Reuse the platform's app shell, semantic tokens, and shared UI components.
5. Keep content readable across window sizes, device classes, RTL, larger text, and reduced-motion modes.
6. Add surface-specific character only after the shared hierarchy works.
7. Prefer the smallest visual change that solves the problem.

## Read the sources in authority order

Read these files before changing product UI:

- `PRODUCT.md` for product intent and anti-references.
- `DESIGN.md` for global product design policy.

For desktop work, also read:

- `apps/desktop/src/renderer/src/assets/base.css` for live themes, tokens, editor rules, motion, and surface-specific CSS.
- `apps/desktop/src/renderer/src/assets/main.css` for window chrome, tab sizing, focus reset, and RTL direction.
- `packages/contracts/src/settings-schemas.ts` for current appearance defaults.
- `apps/desktop/src/renderer/src/hooks/use-theme-sync.ts` for runtime theme, font, and accent behavior.
- `apps/desktop/src/renderer/src/hooks/use-display-density.ts` for comfortable and compact density values.
- `apps/desktop/src/renderer/src/components/ui/` for component primitives.
- The closest existing page or feature component for local composition.

For mobile work, also read:

- `apps/ios/Memry/Design/` for the iOS token implementation.
- `apps/ios/Memry/Features/` for the shipped screen structure.
- The iOS Human Interface Guidelines for the version in `apps/ios/Memry.xcodeproj` (deployment target iOS 26).

`base.css` remains the exact desktop code source. Mobile owns its exact values under `apps/ios/Memry/Design/`, but those values must implement the meanings in this file.

Do not begin from `apps/landing/src/index.css`, `assets/brand/memry/DESIGN.md`, a generic shadcn example, or a new visual framework.

## Work in four passes

### Frame the user's job

Name the one thing the user is trying to do on the surface. Identify the information and controls required for that job. Remove controls that belong in a menu, a detail panel, or a later state.

Account for feature toggles. A disabled calendar, journal, Agent Chat, or project module must disappear cleanly. Do not leave a dead navigation item, empty frame, or unexplained gap.

### Fit the platform shell

Place the work in the platform's current navigation and content structure. On desktop, preserve sidebars, tabs, split panes, page chrome, drag regions, and native window controls. On mobile, preserve stack navigation, tabs, sheets, safe areas, touch behavior, and system gestures.

Choose the correct density. Use compact rows for scanning and data-heavy views. Use comfortable spacing for reading, composing, onboarding, and low-volume settings.

### Build with the shared system

Use the platform's semantic tokens and shared components. Desktop uses Tailwind utilities and CSS variables. Mobile uses `Tokens` and the shared SwiftUI views in `apps/ios/Memry/Design/`. Keep local styling for geometry or behavior unique to one feature.

### Inspect the real states

Inspect the feature with realistic content, not only an empty state. Check every supported color mode, a non-default accent, larger text, long translated copy, platform focus or press states, constrained layouts, and reduced motion. Fix the largest hierarchy or usability problem first.

## Authoritative Memry visual system

### Visual character

The default Memry experience is clean white with warm gray ink and surfaces. The paper theme adds beige warmth. Dark mode uses neutral charcoal, not blue-black. Editorial type appears in selected moments, while the working interface stays compact and direct.

The interface is quiet at rest:

- One continuous canvas before a collection of cards.
- One-pixel boundaries before heavy shadows.
- Neutral controls before colored controls.
- Text labels before decorative icons.
- Progressive disclosure before persistent toolbars.
- Strong state changes only where the user acted or must act.

Warmth comes from neutral color, type contrast, spacing, and the orange default accent. Do not add texture, illustration, or brown tint merely to make a screen feel warm.

### Themes and semantic color

Desktop supports four stored theme choices. The table below is the current reference palette. Mobile and future product apps keep the same semantic roles and visual relationships. Add platform-specific color handling without replacing Memry's canvas, text, tint, or status meanings with an unrelated system palette.

| Choice         | Selector            | Canvas         | Primary ink    | Secondary surface |
| -------------- | ------------------- | -------------- | -------------- | ----------------- |
| Light paper    | root or `.light`    | `#f6f5f0`      | `#1a1a1a`      | `#efefe9`         |
| White, default | `.white`            | `#ffffff`      | `#37352f`      | `#f7f6f3`         |
| Dark           | `.dark`             | `#121212`      | `#bcbab6`      | `#202020`         |
| System         | `.light` or `.dark` | Follows the OS | Follows the OS | Follows the OS    |

Use semantic tokens, not these hex values, in components. Desktop exposes these names:

- Canvas: `--background`, `--foreground`, `--surface`, `--surface-active`.
- Text: `--text-primary`, `--text-secondary`, `--text-tertiary`, `--text-bright`.
- Components: `--card`, `--popover`, `--muted`, `--primary`, `--secondary`, `--accent` and their foreground pairs.
- Boundaries: `--border`, `--input`, `--ring`.
- Destructive state: `--destructive` and `--destructive-foreground`.

Use the Tailwind mappings such as `bg-background`, `text-foreground`, `bg-surface`, `text-text-tertiary`, and `border-border` where they exist.

Mobile maps the same meanings through the `Canvas`, `Text`, `Line`, `Interaction`, and `Tint` groups of `Tokens`, plus domain groups such as `Task`, `Inbox`, and `Palette`. A platform may change representation, but not the meaning or hierarchy of a color role.

#### The user accent owns interaction

The default accent is orange `#f97316`, but the user can select any valid six-digit hex color. Runtime code exposes it as `--tint` and derives:

- `--tint-hover`
- `--tint-light`
- `--tint-lighter`
- `--tint-muted`
- `--tint-ring`
- `--tint-border`
- `--tint-foreground`

Use the tint for selection, active tabs, checked controls, drag placeholders, primary creation actions, and links inside editable content. Never hardcode indigo, orange, or brand terracotta for those states.

**The tint fills; it does not carry contrast.** This rule used to name "focus emphasis" in the list above, and that was a contradiction with the accessibility floor this document also sets. The default tint `#f97316` is **2.80:1** against the white canvas. WCAG SC 1.4.11 requires **3:1** for a non-text boundary that carries state, so a tint-coloured focus ring fails AA on the default theme — measured, not estimated, while implementing iOS.

The general form matters more than the instance: **a colour the user chooses can never be the thing a contrast requirement rests on.** Any hex is selectable, so some user will pick one that fails against some surface, and no amount of derivation from `--tint` repairs that. A state that must be perceivable is carried by an ink-derived value; the tint may accompany it as a fill.

So:

- **Focus rings, focus outlines and any state-bearing boundary derive from ink**, not from `--tint`, and must clear 3:1 against every surface they can appear on — including the pressed and selected fills, which are the hardest backgrounds and the ones most often forgotten.
- The tint remains correct for **fills** — selection backgrounds, active-tab underlines, checked controls, drag placeholders — where the information is also carried by position, shape or an accompanying label.
- `--tint-foreground` must be computed against the resolved tint rather than assumed white. White on `#f97316` is 2.80:1; the default's correct foreground is ink.

**Desktop is affected too and has not been fixed.** `--tint-ring` and `--tint-border` exist precisely to paint boundaries from the tint, and the active-tab underline at line 234 is a `2px` tint rule. On iOS this is resolved — `Tint.base` is fill-only and `Line.focus` is ink-derived — and the same split is owed to the desktop implementation.

The product accent is not the landing brand token. `#ff671a` belongs to brand assets, splash screens, and marketing. Interactive product controls use the tint role; the default resolves to `#f97316`.

#### Domain color carries domain meaning

Specialized colors are allowed when they encode a stable domain distinction:

- Task priority, due-date, completion, progress, repeat, and token colors use the desktop `--task-*` family or the matching platform theme roles.
- Graph nodes and edges use the desktop `--graph-*` family or the matching platform theme roles.
- Calendar item types use the centralized calendar hue mapping (`--cal-<hue>-*` in `base.css`, one hue per type). Colour paints the chip's rail and surface; the title keeps `--cal-ink` and the time uses the hue's meta shade, so a chip reads the same on every theme. Only the chip whose card is open goes solid. An event with a Google Calendar colour (its own, or its Google calendar's) uses that colour instead, from Google's palette in `@memry/contracts/calendar-colors`, through the same rail/surface/meta shape.
- Inbox types and Agent Chat mentions use their centralized type mappings.
- User-created tags may use the user's chosen tag color.

Do not reuse these colors as general decoration. Pair color with text, an icon, position, or shape. Red means destructive, failed, urgent, or overdue. It does not mean emphasis.

### Typography

Desktop lets the user control the base UI font. Its default is the operating system sans stack. Desktop also supports serif, sans-serif, monospace, Gelasio, Geist, Inter, and a locally installed custom font. Desktop components inherit `--font-sans` unless a semantic role calls for another family.

The desktop root font size is also user-controlled:

| Setting         | Root size |
| --------------- | --------- |
| Small           | `14px`    |
| Medium, default | `16px`    |
| Large           | `20px`    |

Use the font roles already defined in `base.css`:

- `--font-sans`: application chrome, controls, lists, body text, and the BlockNote editor.
- `--font-serif`: editorial moments such as the Home greeting, selected card titles, journal copy, and restrained empty-state text.
- `--font-display`: rare large journal or atmospheric display text. It uses Playfair Display.
- `--font-heading`: note titles and structural display headings. It uses Space Grotesk.
- `--font-mono`: code, keyboard shortcuts, tokens, timers, paths, and aligned numeric readouts.

Do not force a fixed font on ordinary controls. A user who selects Geist, Gelasio, monospace, or a custom family expects the working interface to honor that choice.

Mobile preserves the same roles instead of copying desktop pixels:

- Working sans: mobile body, controls, navigation, and editor chrome. iOS uses SF.
- Structural display: note titles and important product headings. iOS uses SF at a semibold weight.
- Editorial serif: journal, reflective copy, and selected content titles. iOS uses New York.
- Mono: code, recovery material, keyboard-like tokens, paths, and aligned technical values. iOS uses SF Mono.

Mobile uses its named type ramp under `apps/ios/Memry/Design/`. Respect Dynamic Type and platform text metrics. Do not scale desktop sizes mechanically or invent screen-local font sizes.

The mobile ramp carries a dedicated run for the six heading levels a note body can hold, named `Typography.bodyHeadings`. They descend across six distinct Dynamic Type steps and sit **below** the screen title, because the note title is the dominant read on a note screen and a body heading that matched it would give the screen two. Extend this run rather than clamping heading levels onto fewer roles: a level four and a level six that render alike lose structure the note really carries.

A note's own text and blocks can also carry one of nine named colours — gray, brown, red, orange, yellow, green, blue, purple, pink — for both ink and background fill. Mobile maps those **names** onto verified adaptive pairs in `Tokens.Content` and does not transcribe the editor's hex values, several of which fall below 4.5:1 on a light canvas. Every ink is measured against every surface and every fill, in both interface styles. An unrecognized colour name resolves to nothing and leaves the text in the ordinary ink rather than guessing.

Desktop base headings use weight `600`, line height `1.3`, and letter spacing `-0.01em`. Use the desktop scale below before inventing a desktop value:

- `9px` to `11px`: counts, tiny status labels, and dense metadata.
- `12px`: toolbar text, section labels, and secondary metadata.
- `13px`: compact rows, menus, tabs, and settings labels.
- `14px`: normal body and comfortable rows.
- `16px` to `18px`: settings headings and card titles.
- `34px`: Home greeting.
- `42px`: note title.

Uppercase tracking is limited to short utility labels such as sidebar sections, widget headings, settings groups, and compact badges. Use sentence case for page titles, dialogs, actions, and explanatory copy.

Use `text-foreground` or `text-text-primary` for the main read, `text-text-secondary` for supporting content, and `text-text-tertiary` for metadata and inactive icons. Small informative text must meet a 4.5:1 contrast ratio in every theme and interaction state.

### Platform shells and layout

#### Desktop reference shell

The desktop shell is a workspace, not a web page:

- Native window controls occupy a fixed `180px` chrome region at the inline start.
- The sidebar defaults to `256px`, resizes from `171px` to the smaller of `480px` and half the window, and collapses off-canvas. The desktop renderer's narrow responsive sheet is `18rem`.
- The tab bar is `36px` high. Regular tabs share available width from `52px` to `240px`. Pinned tabs are `36px` square.
- Active tabs keep the canvas background and a `2px` tint underline. Inactive tabs remain transparent with a quiet hover fill.
- The main content uses `bg-background` and fills the remaining pane. Split panes reuse the same canvas instead of introducing nested app frames.
- The fixed Day Panel and other side rails reserve real space. Content must not slide underneath them.

Do not hardcode the old `240px` sidebar token into page layout. The sidebar provider writes the live width at runtime.

#### Page chrome

Inbox, Tasks, notes, and similar pages use compact chrome near `38px` high. The note chrome is `36px`. Floating chrome blends `65%` of `--background` with transparency and uses `16px` blur. A hairline and soft falloff appear only after content scrolls underneath.

This material is a functional scroll-edge treatment. Do not turn every toolbar or card into translucent glass. Under `prefers-reduced-transparency`, use the solid background and remove blur.

#### Content geometry

- Normal note content resolves to a `64rem` canvas. Full-width editor mode keeps the pane width.
- A note review or outline rail uses a `20rem` track with a `3rem` gap. The rail hides below `920px` when the content can no longer support it.
- Home keeps an eight-column board with a `640px` width floor. Narrow panes scroll the board rather than crushing widgets below a readable width.
- Settings use a `15rem` section rail and a centered content column capped at `48rem`.
- Data tables, calendars, kanban boards, graphs, and canvases may use the full pane. Reading and composing surfaces keep a bounded measure.

Every object aligns to a shared edge, baseline, grid track, or deliberate optical center. Do not center a whole page by habit. Center only content that benefits from a reading column or a true empty state.

#### Mobile and future platform mapping

At compact width (every iPhone, and iPad windows narrow enough to be compact), mobile does not reproduce the desktop sidebar, tab strip, hover states, or multi-pane geometry. At regular width, an iPad follows [Tablet (iPad, regular width)](#tablet-ipad-regular-width) instead. Both widths carry the same information hierarchy through native structures:

- Use stack titles, native tabs, sheets, menus, safe-area handling, and system back behavior.
- At compact width, keep primary content on the screen and move secondary desktop rails or inspectors into a pushed screen or sheet.
- On touch, replace hover with pressed, selected, focus, and long-press states. When a pointer is present, hover effects are allowed as well, as the tablet subsection describes. Hover never carries the only path to an action. Add haptics only when they confirm a real action.
- Reading and composing surfaces keep the `720pt` reading measure at every width, iPhone landscape included.
- Keep touch targets at least `44pt`. Density may reduce visual padding, but not the hit area.
- Let platform controls remain native when they preserve Memry's semantic color, hierarchy, and copy.
- Use SwiftUI's native controls. Use `List` or a lazy stack for large data sets.
- Account for top and bottom safe areas, the keyboard, larger text, and system gestures.

A future watch app starts from the same semantics, not from a scaled-down phone screen. It keeps Memry's color roles, status meanings, typography character, copy, and restraint while reducing each view to glanceable information and one clear action.

#### Tablet (iPad, regular width)

At regular width, an iPad carries desktop's information architecture with native controls. It has desktop's structure (a sidebar of pages, list and detail splits, side rails, and keyboard shortcuts), but it does not copy desktop's pixels or web components.

**Size class decides.** The system horizontal size class picks the layout, not the device model. Compact width keeps the phone mapping above unchanged. This covers every iPhone, including iPhone landscape on most models, and iPad windows narrow enough to be compact. Large iPhones in landscape report regular width but compact height, and keep the phone mapping too: the sidebar needs regular width and regular height. A change at compact width needs a reason of its own, not tablet work. The iPad app is not offered on Apple silicon Macs or Vision Pro. Memry opens one window. Two notes side by side happen inside that window (see below).

**Root navigation.** The root is a `TabView` with `.sidebarAdaptable`. The sidebar lists pages only:

| Position | Row                                                                 |
| -------- | ------------------------------------------------------------------- |
| Header   | Vault name and sync status. A tap opens the vault switcher (`⇧⌘O`). |
| Pages    | Home, Inbox (with its count badge), Journal, Calendar, Tasks, Notes |
| After    | Settings                                                            |
| Last     | **Search**, which opens the search palette                          |

The pages follow desktop's rail order, then Notes. Graph is absent until it exists on iOS. A page turned off in Settings › Features disappears from the sidebar. `⌘1`–`⌘9` follow the visible order, so `⌘1`–`⌘5` match desktop. The notes tree, bookmarks, and tags live in the Notes split view, not in the root sidebar. Home shows its limitation screen with device-neutral copy until the Home board ships.

**Search.** `⌘K` or the Search row opens a palette centered near the top of the window, about `600pt` wide. Arrow keys move the selection, and Return opens the result in the detail column. The `⌘P` command palette belongs to the same visual family.

**Lists and details.**

- Notes splits into a list and a note at every width. The list is the split view's sidebar column, so it stays clear of the tab bar when the page sidebar is hidden. It opens on the folder tree with Bookmarks and Tags, and a folder, tag, or list opened from it pushes inside the column, so Back returns to the tree.
- Inbox, Tasks, and Settings split into a list and a detail column.
- An empty detail column follows the empty-state rules. Notes restores the last opened note, or offers "New note" when no note was opened before. Inbox selects its first item. Tasks shows a plain empty state.
- The floating "+" moves into the list column's toolbar as `square.and.pencil`. A tap creates, and a long press opens the create menu. Compact width keeps the floating "+". The "Hold + for more" tip anchors to whichever control is shown.
- Two notes can open side by side, as with desktop's `⌘\` split. A draggable divider starts at 50/50. Each pane is at least `320pt` wide, and the ratio is saved per device.
- Calendar remembers the last view. The first open shows Week.

**Side rails.** A rail reserves real space, as on desktop. Content never slides underneath a rail.

- The note inspector is a plain `320pt` column beside the note page, not the system `.inspector`: inside the split view's detail column the system inspector closed itself on every push, so its binding never held. It is hidden by default, and its open state is saved per device and never synced.
- The Day Panel (`⇧⌘B`) is a rail about `320pt` wide, matching desktop's default, beside every page. It holds the day with Today and day stepping (left out on the Journal day, whose toolbar has them), a hide button, a mini month calendar (days with content are marked), the day's tasks and events, and "On this day" entries from past years. It shows no statistics and no AI connections. Journal's day rail is now this panel: on the Journal it follows the shown day, and a day picked in it opens that day; a day picked in it on the Journal's month and year opens that day too; elsewhere it shows today until stepped, and a picked day steps the panel. The page's Day Panel button shows only while the panel is closed. Calendar has no Day Panel, since its regular width has its own agenda column, and no page has one while Journal is off in Settings › Features. When the vault's journal cannot be opened, the open panel shows the Journal's error.
- The Day Panel starts open on the Journal, as Journal's day rail did, and closed on every other page, as on desktop. The Journal and the other pages each keep their own open state per device, never synced, so a panel closed on the Journal stays closed there.
- Desktop hides its review rail once the content and the rail no longer fit (around `920px`). The note inspector follows it: it shows only where the split view holds the `720pt` reading measure plus the rail (`1040pt`), so the note keeps its measure. Below that, and at accessibility text sizes, the rail and its toolbar button are hidden, and its properties, backlinks, and review comments sit in the page as on the phone. The page has no outline, so the rail's outline has no inline form. While the rail is open the list column collapses, and it returns when the rail closes. The Day Panel follows the same room rule on every page but the Journal: it and its toolbar button are hidden below `1040pt` and at accessibility text sizes. On the Journal it keeps the day rail's shipped rule: it shows at any regular width, and is hidden only at compact width and at accessibility text sizes.
- A width that cannot hold two rails shows one at a time.

**Measures.** Reading and composing surfaces cap at the `720pt` reading measure. Settings caps its detail column at the same measure. Desktop uses a `15rem` rail and a `48rem` column. Sign-in, onboarding, and other forms sit on a plain background in a centered `560pt` column (`Tokens.Size.form`), with no card or panel. Tables, whiteboards, covers, calendars, and kanban boards use the full pane. Full-width editing follows desktop's per-device editor width, per-note `fullWidth` frontmatter, and per-device journal override. A screen that holds only a wait, a spinner and its caption, centers it in the window instead of hanging it from the top.

**Editor tools.** The note toolbar at the top carries the editor tools: Aa (formatting), checklist, table, insert (+), attach, undo and redo, and more. They stay visible with a hardware keyboard. With the software keyboard, the bottom accessory bar also stays, capped at the reading measure. The hide-keyboard button disappears while a hardware keyboard is attached. Drawing uses the system `PKToolPicker`. Pencil and finger drawings in notes and journal days are stored as Excalidraw `freedraw` elements in the existing whiteboard and canvas format.

**Pointer and keyboard.** When a pointer is present, hover effects are allowed. Every hover-revealed action also stays reachable by touch, through a context menu, swipe, or long press, and through keyboard focus. Touch targets stay at least `44pt`, even when a pointer is present. Shortcuts start from desktop's defaults in the command catalog (`packages/contracts/src/commands/`). Keys that iPadOS reserves get a substitute:

| Command                      | iPad binding                                                   |
| ---------------------------- | -------------------------------------------------------------- |
| Search                       | `⌘K` everywhere, including the editor                          |
| Insert or edit a link        | `⇧⌘K` in the editor                                            |
| Bold                         | `⌘B` in the editor                                             |
| Toggle the sidebar           | `⌘B` outside the editor. The system `⌃⌘S` also works.          |
| Previous or next journal day | `←` or `→` when no text view has focus. `⌥⌘←` or `⌥⌘→` always. |
| Quick capture                | `⇧⌘N`                                                          |
| New task                     | `⌥⌘N`                                                          |
| Today's journal              | `⌘T`                                                           |
| Command palette              | `⌘P`                                                           |
| Day Panel                    | `⇧⌘B`                                                          |
| Vault switcher               | `⇧⌘O`                                                          |

**Copy.** In the app, copy names the device ("this iPad" or "this iPhone"). `Info.plist` strings say "this device".

### Spacing and density

Memry uses a shared `4px` base and an `8px` grouping rhythm. Each platform exposes that rhythm through its own token API. Small controls may use established half steps.

Desktop uses Tailwind spacing. Mobile uses `Tokens.Space`. Do not copy Tailwind class values into SwiftUI views or scatter numeric equivalents outside `Tokens`.

`useDisplayDensity()` provides two density modes for supported list and page surfaces:

| Property        | Comfortable, default              | Compact                    |
| --------------- | --------------------------------- | -------------------------- |
| Page padding    | `24-32px` inline, `32-48px` block | `16-24px` inline and block |
| Section gap     | `24px`                            | `16px`                     |
| Item padding    | `12px x 10px`                     | `8px x 6px`                |
| Item gap        | `12px`                            | `8px`                      |
| Icon container  | `36px`                            | `28px`                     |
| Inner icon      | `16px`                            | `14px`                     |
| Title           | `14px`                            | `13px`                     |
| Metadata        | `12px`                            | `11px`                     |
| Approximate row | `48px`                            | `36px`                     |

Consume `DENSITY_CONFIG[density]` instead of recreating these values. Density is not a reason to shrink dialog actions, editor text, keyboard focus, or other controls that are not part of the density system.

Mobile does not inherit desktop's compact row height. `Tokens.Size` owns mobile touch targets and control heights, and the system owns navigation and tab bar geometry. The visual density may match desktop's calm hierarchy, but touch geometry remains native and accessible.

### Surfaces, boundaries, and depth

Use one continuous canvas by default. Add a surface only when it communicates grouping, interaction, layering, or a distinct working area. Desktop implements these roles with the utilities below. Other platforms map the same roles through their theme.

- `bg-surface` is for sidebars and secondary panels.
- `bg-surface-active` is for hover, selected-neutral, and grouped settings surfaces.
- `bg-card` is for real cards such as Home widgets, compact composer containers, and content objects.
- `bg-popover` is for floating menus, selects, and pickers.
- A `1px` `border-border` boundary is the normal separator.

Radius follows control size and grouping:

| Radius         | Role                                                   |
| -------------- | ------------------------------------------------------ |
| `5px` to `6px` | Dense toolbar buttons, menu rows, small controls       |
| `7px` to `8px` | Inputs, buttons, list rows, tabs, ordinary groups      |
| `12px`         | Cards and medium panels                                |
| `16px`         | Home widgets, large cards, and the Agent Chat composer |
| `20px`         | Rare large dialog or onboarding container              |
| Full           | Avatars, dots, color swatches, and true pills only     |

Depth is restrained but not absent:

- Desktop uses `--shadow-card` for a quiet resting card.
- Desktop uses `--shadow-card-hover` or `--shadow-dropdown` for floating content.
- Home widgets have a deliberate low resting shadow and lift only while dragged or resized.
- Dialogs and sheets use stronger depth because they sit above the workspace.

Mobile takes depth from native sheets, menus, and overlays. Do not copy desktop CSS shadow strings into SwiftUI.

Do not wrap each section, statistic, or row in a card. Avoid cards inside cards. If spacing and a divider communicate the group, stop there.

#### Controlled effects

Gradients and halos are exceptions with a specific job:

- Mask and fade gradients may preserve legibility at a scroll edge, overflow edge, note margin, graph line, or tab-strip boundary.
- Calendar grids, transparency checkers, preview thumbnails, and custom-color swatches may use gradients because the gradient represents content or a scale.
- Journal, template selection, setup, and recovery may use the existing warm amber-to-orange material to mark a reflective or guided moment.
- A low-opacity radial halo may support a true success state or an otherwise empty pane. The title and next action remain the focal content.

Do not use gradient text. Do not introduce a gradient as a generic page background, card fill, or primary-button style. `PrimaryActionButton` is an existing desktop template-selection exception, not the default product action.

### Components and interaction

Every platform reuses its shared component library and preserves the same semantic contracts: primary, secondary, ghost, destructive, selected, disabled, loading, and error. Exact geometry belongs to the platform.

Desktop reuses components from `apps/desktop/src/renderer/src/components/ui/` and preserves their established geometry.

#### Desktop buttons

`Button` uses an `8px` radius, medium weight, a `0.98` pressed scale, a visible focus ring, and disabled opacity. Standard sizes are:

- Default: `36px` high, `16px` inline padding.
- Small: `32px` high, `12px` inline padding, `12px` text.
- Large: `40px` high, `32px` inline padding.
- Icon: `36px` square. Small icon: `32px` square.

Use `default` for the primary action, `outline` or `secondary` for supporting actions, `ghost` for low-emphasis chrome, `destructive` for irreversible actions, and `link` only when the control should read as a text link.

Tint-filled actions are reserved for user-themed creation or commit moments already established by the surface, such as Agent Chat send and folder creation. Do not make every primary button orange.

#### Desktop fields and selection controls

The shared `Input` is `30px` high with a `7px` radius, `12px` text, a one-pixel input border, and a one-pixel focus ring. Larger fields must earn their height through multiline content or the local task.

Checkboxes and switches use `--tint` when checked. Selects, segmented controls, and pickers expose one obvious selected state. Preserve the typed or selected value when validation fails; show the error without silently resetting the field.

#### Desktop menus, popovers, and tooltips

Menus and popovers use `bg-popover`, a border, an `8px` radius, `4px` internal padding, and the floating shadow. Menu rows are normally `13px`, use a `5px` radius, and have `6px x 8px` padding. Keep destructive menu items red only in text and focused background.

Tooltips use the primary ink surface with primary-foreground text. Add them to unfamiliar icon-only controls. Do not use a tooltip to replace a visible label on a primary action.

#### Desktop dialogs and sheets

Dialogs center in the window, cap ordinary content at `32rem`, use `24px` padding, a border, and strong overlay contrast. Sheets attach to a window edge and keep their source order logical in RTL. A dialog must have a title, a clear action order, a working close path, and content that wraps without widening the dialog.

#### Desktop sidebar

Top-level navigation rows are `28px` high with `13px` medium text, `16px` icons, a `5px` radius, and quiet accent fills. Section headings are `11px`, uppercase, medium weight, and tracked `0.04em`. Counts use tabular numbers.

Hover-only actions must also appear on `focus-within`. Active rows use the sidebar accent surface. The active tab underline and selected controls carry the user tint. Sidebar information at `10px` or `11px` uses `--sidebar-section-heading` where needed to maintain contrast.

#### Desktop tabs and split panes

Tabs compress in stages. First reduce padding, then hide the close button, then hide the title and keep the icon with an accessible name. Scroll the tab strip only after tabs reach the `52px` floor. Keep the active tab visible and respect reduced motion for programmatic scrolling.

Split panes are peer workspaces. Do not make the secondary pane visually disabled or wrap it in a card. Resize handles may become stronger on hover or drag but stay quiet at rest.

#### Mobile component mapping

Mobile reuses the shared views in `apps/ios/Memry/Design/`. A mobile component follows these rules:

- Variants keep the same intent as desktop even when the native control shape differs.
- Sizes come from mobile theme tokens. Interactive controls keep a `44pt` hit area.
- On touch, pressed feedback replaces hover. When a pointer is present, hover may accompany it. Disabled and loading states remain explicit.
- Bottom sheets replace many desktop dialogs and popovers. Destructive confirmation still names the affected item and consequence.
- Use native SwiftUI switches, segmented controls, pickers, menus, and sheets before building a custom control.
- Callers may change layout without changing a component's visual identity.

Do not wrap a native control only to make it look like desktop. Do not create a custom mobile control only because desktop has a custom web component.

### Content surfaces

The sections below describe product behavior and visual character proven on desktop. Mobile carries the same priorities with native navigation and touch geometry. If a feature is intentionally unavailable on mobile, show a clear limitation instead of a dead control or a partial imitation.

#### Notes and editor

The note page is a focused writing canvas. On desktop, the title uses `--font-heading` at `42px`, line height `48px`, and letter spacing `-0.02em`. The BlockNote body inherits the user's `--font-sans` and root font size.

Editor headings use weight `600`, line height `1.3`, and sizes from `1.875em` for level one to `0.875em` for level six. Top spacing descends from `24px` to `8px`. Inline links use the user tint. Code blocks stay dark because syntax highlighting targets a dark code theme.

Keep the editor background equal to its owning surface. A note uses `--background`; a drawer editor inherits the drawer's surface. Toolbars may float near the selection or stick below page chrome, based on the user's editor setting.

Mobile keeps the same title-first hierarchy through its display style and gives the editor the remaining screen. Editor controls move into native navigation or an input accessory instead of reproducing desktop floating chrome.

#### Home

Home is the product's most editorial page. On desktop, its `34px` serif greeting, date, and live counts create the first read. Board controls remain small and pill-shaped.

Widgets are genuine cards: `16px` radius, one-pixel border, quiet shadow, `11px` uppercase header, and a tint-colored `16px` icon. Widget content density follows its grid span. Drag and resize states may lift the widget; resting widgets do not float aggressively.

#### Lists, tables, tasks, and calendar

Scanning surfaces favor compact sans text, aligned values, tabular numbers, and restrained row backgrounds. Use full-width rows before card grids. Keep list action controls quiet until hover, focus, selection, or context demands them.

Task and calendar color encodes status or content type. Preserve a shared baseline and row geometry so color is not doing the layout's job. Tables align text to the inline start and numbers to the inline end. Dense tables may scroll locally after column simplification and reflow have been exhausted.

#### Agent Chat

Agent Chat uses the same background as the workspace. Assistant messages are unboxed and transparent. User messages use the primary ink surface. The composer is a `16px`-radius bordered card with a `102px` minimum height and a tint-filled send or stop action.

Tool activity stays secondary and collapsible. References and mentions may use domain-colored chips because the color identifies the linked Memry object. Do not turn every assistant paragraph, tool call, or source into a separate elevated card.

#### Graph, canvas, and journal exceptions

Graph and canvas views may use more spatial and domain color because relationships are the content. Their controls still use the shared chrome and semantic tokens.

Journal has deliberate atmospheric exceptions: its date watermark, focus-paper treatment, and date fog support the reflective writing context. Do not copy those gradients or drifting effects to Tasks, Inbox, settings, or generic empty states.

### Motion and feedback

Motion explains state, continuity, or direct manipulation. Desktop's default duration tokens are:

| Token                   | Duration | Use                                 |
| ----------------------- | -------- | ----------------------------------- |
| `--duration-instant`    | `100ms`  | Hover and micro-feedback            |
| `--duration-fast`       | `150ms`  | Small control and selection changes |
| `--duration-normal`     | `200ms`  | Most entrances, exits, and reflow   |
| `--duration-slow`       | `300ms`  | Panels and larger movement          |
| `--duration-deliberate` | `400ms`  | Rare significant transitions        |

Use `--ease-out` for entrances, `--ease-in` for exits, and `--ease-in-out` for movement. Existing direct-manipulation exceptions include the Home grid's `320ms` reflow and tab enter and exit at about `160ms` and `130ms`.

Good motion confirms a capture, compresses a removed row, reveals an action, keeps the active tab visible, or shows where a dragged item will land. Outside the documented journal atmosphere, avoid continuous decorative movement, bounce, parallax, scroll-reveal sequences, and motion that delays access to content.

Every animation and programmatic smooth scroll must respect the platform's reduced-motion setting. Keep the final state and remove the movement. Desktop uses `prefers-reduced-motion`; mobile reads the system accessibility setting. Every blur treatment must also provide a solid reduced-transparency result where the platform exposes that preference.

Mobile keeps the same fast, restrained character through SwiftUI animation. It uses pressed feedback, direct-manipulation continuity, and optional haptics instead of desktop hover motion. Mobile timing lives in `Tokens.Motion` and `Tokens.Curve` when the same value has more than one consumer.

### Icons and media

Desktop imports application icons through `@/lib/icons` or its feature-specific maps. Mobile uses SF Symbols. Future platforms add one platform icon adapter. Keep the semantic icon name and meaning stable even when the platform glyph differs.

Desktop interface icons are normally `16px`; dense controls use `12px` to `14px`. Mobile icons use the sizes and stroke rules in its theme and component library. Keep one icon style within a control group.

Use icon-only controls for familiar actions or constrained chrome. Give each one an accessible name and, when useful, a tooltip. Do not place ordinary icons in colored tiles for decoration. A restrained icon container or halo is acceptable in an empty, success, setup, or recovery state when it explains that state.

Product empty states use type, a small icon, and a direct action. Do not bring landing mascots, stock images, brand lockups, or decorative AI art into product UI. Media belongs in the interface when it is user content or explains a real feature.

### Copy and trust

Use concise sentence-case labels. Name the action with a verb. Explain destructive or privacy-sensitive effects before confirmation. Keep sync and local-data language factual.

Do not use hype, celebration, streaks, achievements, fake scarcity, or manufactured urgency. Empty states explain what is absent and give the next useful action. Error copy says what failed and what the user can do next.

#### Error copy, in detail

"What failed and what the user can do next" was the whole of this rule, and it
does not decide the cases that actually come up. These do (spec-defect 94):

- **An error the user cannot act on still gets a second sentence.** Say what
  happens next _without_ them — that the note is safe, that the sync will retry,
  that nothing was lost. Omit the second sentence only when there is genuinely
  neither an action nor a consequence worth stating. "Something went wrong" with
  nothing after it is the failure this rule exists to prevent.
- **Never describe a permanent refusal as a transient one.** A request the
  server will refuse every time must not offer a retry. This is not cosmetic:
  a permanently-rejected record wedges the whole outbox, so a user told to "try
  again" retries forever against a queue that will never drain.
- **An unrecognised error is loud, never blank.** "Could not tell" must not look
  like "nothing is wrong". An error with no mapping still renders a title and an
  identifying code.
- **Copy never contains a payload.** No key material, no token, no note text, no
  recovery-phrase word, and no raw error object (Constitution II, FR-023). A
  sentence can reach a screenshot, a support thread, or a photo library.
  **A recovery-phrase word specifically is not displayable**: it is eleven bits
  of the seed, and an error may say a word is not in the list without repeating
  it. A view may highlight the offending word in the field the user typed it
  into, because that text is already on screen and under their control.
- **Do not render a duration or a byte count the user cannot use.** A rate limit
  says to try again shortly, not that 43 seconds remain; an out-of-space error
  says to free space, not how many bytes.
- **Only these are silent**: the user's own cancellation, and a failure the
  specification explicitly says says nothing. Silent means not alerted, never
  not known — a swallowed error still carries its title and code to the log.
- **A sentence must be true on every screen that can show it** (spec-defect
  111). A mapping keyed only on the error cannot know where it is being read, so
  copy that promises a mechanism — "syncing will resume on its own", "close this
  screen" — is wrong the first time the error surfaces somewhere without that
  mechanism. Say what happened and that nothing is lost; leave the mechanism to
  the screen.
- **Do not promise a channel that does not exist.** No copy tells a user to
  report a problem until there is a place for iOS users to report it.

The vocabulary of degraded states — offline, syncing, locked, read-only,
unentitled — is shared with desktop and is not reinvented per platform.

**Every user-facing string is localizable** (spec-defect 98). RTL is required
(FR-077) and RTL presupposes localization, so a hard-coded literal is a string
someone rewrites later. Anything a user reads goes through the platform's
localization mechanism from the first line, not after a milestone.

## Liquid Glass on iOS

<!-- Filled in by spec 002-native-foundation-ios T228, after the S3 spike's
on-device screenshot of the keyboard toolbar under Reduce Transparency. Until
then: Liquid Glass comes from system components only; the editor keyboard
toolbar is the single hand-applied surface. -->

## Reject product design drift

Do not ship these patterns:

- Landing-page typography, mascot art, hero layouts, or marketing CTA treatment inside product apps.
- Hardcoded `#ff671a`, `#f97316`, or `#6366f1` for selection and focus instead of the platform tint token.
- A mobile or future-platform palette that changes Memry's semantic meanings because a Figma file or starter template used different defaults.
- Treating unfinished mobile screens as evidence that conflicts with the desktop reference.
- Copying desktop navigation or pointer geometry literally onto touch, tablet, or watch.
- A fixed `240px` sidebar assumption.
- A new color, font, radius, shadow, z-index, or motion scale beside the existing tokens.
- Physical Tailwind direction such as `ml-*`, `pr-*`, `left-*`, `right-*`, or `text-left` in new code.
- Generic centered hero copy followed by a grid of cards.
- Cards around every section, metric, row, or assistant message.
- Cards nested inside cards.
- Decorative gradients, glows, glass panels, textures, colored side rails, or ornamental shadows outside the named exceptions.
- Journal atmosphere copied to unrelated pages.
- Large serif text on dense operational screens.
- Uppercase tracked labels used as page headings or ordinary actions.
- Color as the only state cue.
- Hover-only controls that disappear for keyboard focus.
- Tiny low-contrast metadata added for visual quietness.
- Motion without a reduced-motion result.
- Layouts that work only at the default font size, sidebar width, or single-pane width.

## Use one semantic system with platform APIs

The global contract names meaning. Each platform maps that meaning to its own tokens and components. Do not share CSS, pixel values, or rendering components across platforms merely to force visual equality.

### Desktop implementation API

Prefer these token families in page-owned code:

- Canvas and surfaces: `background`, `foreground`, `surface`, `surface-active`, `card`, `popover`, `muted`.
- Text: `text-primary`, `text-secondary`, `text-tertiary`, `text-bright`.
- Interaction: `primary`, `secondary`, `accent`, `destructive`, `ring`, `tint`, and the tint derivatives.
- Structure: `border`, `input`, sidebar tokens, radius tokens, and shadow tokens.
- Domain: task, graph, queue, calendar, inbox type, and tag mappings.
- Motion: duration and easing tokens.

Prefer these shared primitives before local equivalents:

- `Button`, `Input`, `Textarea`, `Checkbox`, `Switch`, `Select`, `RadioGroup`, `Slider`.
- `Dialog`, `AlertDialog`, `Sheet`, `Popover`, `DropdownMenu`, `ContextMenu`, `Tooltip`.
- `Tabs`, `Toggle`, `ToggleGroup`, `Badge`, `Pill`, `Kbd`, `StatusDot`.
- `PageToolbar`, `Picker`, sidebar primitives, and panel resize rails.

Use `cn()` for conditional classes. Use logical properties for direction. Write custom CSS only when a third-party component, editor behavior, data visualization, or unique layout cannot be expressed cleanly with the shared utilities.

```tsx
<button className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--tint-ring)]">
  Action
</button>
```

Do not redeclare semantic variables inside a page. Add a token to `base.css` only when at least two real consumers share a stable meaning. A one-surface visual may stay local if it uses existing semantic inputs.

### Mobile implementation API

New mobile product UI uses:

- `Tokens` (`apps/ios/Memry/Design/Tokens.swift` and its extensions) for semantic colors, spacing, radius, platform sizes, motion, and type roles.
- The shared views in `apps/ios/Memry/Design/` for component structure and states.

Android carries the same `Tokens` and shared Material 3 components under `apps/android/app/src/main/kotlin/com/memrynote/app/design/`.

Screens use those tokens and views. They do not introduce hex colors, repeated spacing values, or private button variants.

The tokens keep the global semantic vocabulary even where Swift names differ from CSS. For example, `Tokens.Canvas.background`, `Tokens.Text.primary`, `Tokens.Line.border`, `Tokens.Interaction.destructive`, and `Tokens.Tint.base` map directly to the meanings documented here.

## Accessibility, localization, and platform behavior

Meet WCAG AA. Use semantic controls, landmarks, ordered headings, dialog titles, table structure, accessible names, and live regions where state changes need announcement.

Desktop's global stylesheet removes browser focus outlines, so every interactive desktop component must paint a visible `focus-visible` state. Do not remove a ring without replacing it with an equally clear cue.

New layout code uses logical Tailwind properties:

- `ms-*` and `me-*`
- `ps-*` and `pe-*`
- `start-*` and `end-*`
- `text-start` and `text-end`
- `border-s` and `border-e`
- logical rounded corners

Mirror only direction-bearing icons with `.mirror-rtl`. Do not mirror media, logos, checkmarks, or neutral symbols.

Mobile uses SwiftUI's logical `.leading` and `.trailing` edges and alignments, which flip under RTL. It accounts for safe areas and preserves native accessibility roles, labels, focus order, font scaling, and reduced-motion settings. Do not encode meaning in a gesture without a visible alternative.

Pointer, keyboard, touch, voice, crown, and assistive input may need different mechanics. They must reach the same product action and expose the same consequence.

Support long translations without shrinking text below the scale. Let labels wrap, truncate only when the full value is available elsewhere, and keep actions reachable. Treat source order as reading order.

Test narrow windows, both sidebar extremes, the Day Panel, split panes, and large font mode. Reflow before adding horizontal scroll. Use local scroll only for genuine wide evidence such as tables, calendars, canvases, and the Home board's documented width floor.

On mobile, test every supported device class with larger text, the software keyboard, safe-area changes, sheets, interrupted gestures, offline state, and screen-reader navigation. Do not claim support for an orientation or device class that the app configuration excludes.

## Inspect and verify before handoff

Review product UI changes in this order:

1. User job: Is the main task obvious, and did optional features disappear cleanly?
2. Hierarchy: Is there one dominant read, with supporting controls quieter?
3. Reference: Does the result still read as the same product as desktop?
4. Themes: Do supported color modes preserve equivalent hierarchy?
5. Personalization: Does a non-orange accent and larger text still work? On desktop, also check custom fonts and compact density.
6. Platform shell: Do desktop workspaces and mobile navigation preserve their platform behavior?
7. Interaction: Are the platform's hover, pressed, focus, active, disabled, loading, empty, error, and destructive states clear?
8. Access: Do keyboard and touch targets work, does small text meet contrast, and is state conveyed without color alone?
9. Motion: Does reduced motion keep the complete result, and does reduced transparency remove blur where used?
10. Localization: Does RTL flip correctly, and do long labels remain usable?
11. Restraint: Can a card, border, shadow, icon, label, color, or animation be removed without losing meaning? If yes, remove it.

Run checks that match the change:

```bash
pnpm --filter @memry/desktop typecheck:web
pnpm --filter @memry/desktop typecheck:test
pnpm --filter @memry/desktop test:renderer
pnpm --filter @memry/desktop i18n:check
npx -y react-doctor@latest .
git diff --check
```

Run only the platform checks that match the change. For a focused component change, run its nearest test first. For iOS, run the `xcodebuild` test plans in `apps/ios/AGENTS.md`. For shell, editor, IPC, or contract changes, also run the repository checks required by the root `AGENTS.md` and the platform's `AGENTS.md`.
