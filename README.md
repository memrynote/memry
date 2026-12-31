# Android note connections (#4570)

These screenshots use synthetic records in the staging account on the authorized API 31 phone. The desktop image is cropped to the editor line. The template image masks unrelated templates and excludes the notes behind the sheet. No staging records from this run remain active.

## Read a note

| Light                                               | Dark                                         | 2× font scale                                      |
| --------------------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| ![Review marks and Readwise dividers](01-light.png) | ![The same review in dark mode](02-dark.png) | ![Connections at twice the text size](13-zoom.png) |

The Markdown comment covers **bright** sky after Japanese text and an emoji. The insertion, deletion and replacement each keep their own style. The review list includes the comment and the old replacement text.

## Follow connections

| One card                                          | Change order                              | Backlinks sheet                            | Open linked task                   |
| ------------------------------------------------- | ----------------------------------------- | ------------------------------------------ | ---------------------------------- |
| ![Links, task and reminder together](03-card.png) | ![Recent, Title and Oldest](04-order.png) | ![Journal and note rows](09-backlinks.png) | ![Opened task detail](14-task.png) |

| No groups                                             | Empty sheet                                  |
| ----------------------------------------------------- | -------------------------------------------- |
| ![No connection card on the empty note](11-empty.png) | ![Backlinks empty state](12-empty-sheet.png) |

## Link only the second occurrence

| Before                                            | After                                                   | Source on Android                                 |
| ------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------- |
| ![Two matching Cyrillic aliases](05-mentions.png) | ![The source becomes the third backlink](06-linked.png) | ![Only the second alias is linked](10-source.png) |

The staging desktop editor received one wiki link. Its live DOM had one `data-wiki-link` with the target title in `data-target` and the lower-case mention in `data-alias`. The first occurrence was still plain text.

![Desktop editor after Android sync](15-desktop.png)

## Add a link from desktop

With the same note open and ordered by Oldest, desktop created the Peer note linking to it. Foreground sync on Android added the fourth row without reopening the note.

| Before                                 | After                                             |
| -------------------------------------- | ------------------------------------------------- |
| ![Three backlinks](07-before-peer.png) | ![Peer is the fourth backlink](08-after-peer.png) |

## Create from a template

| Select the agenda                                            | Open the result                                                      |
| ------------------------------------------------------------ | -------------------------------------------------------------------- |
| ![Template sheet with other records masked](16-template.png) | ![New note with the entered title and template body](17-created.png) |
