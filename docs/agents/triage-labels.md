# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the right-hand column to match whatever vocabulary you actually use.

## Epic labels

A step issue carries its epic label, one `area:*` label, and one triage label. The `Area:` word in the step's first line names the area label: `Area: sync` is `area:sync`.

| Label     | Epic                                                 |
| --------- | ---------------------------------------------------- |
| `tauri`   | #3517, desktop on Tauri v2 and memry-core            |
| `android` | #4550, Android app on Jetpack Compose and memry-core |
