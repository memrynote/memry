# Local-owner handoff (2026-12-17)

These are inert prototypes on a handoff branch, not app source, CI inputs, proof of completion, or a branch to merge. Preserve the normal Tauri integration process.

- #3949: presentation-only config reader/scheduling drafts. Three reducer checks passed independently; native observer and live sidebar are not integrated or proved. Verify atomic external flag toggle, vault switch, and same-path reopen. Do not apply exclusions or other settings through this observer.
- #6842: test-only integrity correction and synthetic native preflight. One local include path was made repository-relative for portability; the draft is not a regular test target. No Release timing result or change to the 40 ms budget. Recheck exact current base, then prove the actual Release binary with one controlled run.
- #1726: renderer-only area/comment/canvas experiments. They are not production-enabled; some use older unpublished PDF viewer interfaces, so do not apply them blindly to feat/tauri-v2. Area base `03f28198e387e5683a6f3a2d2f1296b1907c1f2a`; canvas base `c3467b00f9706334e92576a7cf2d9a9a5af12abf`. Canvas 90 controlled renderer cases passed, native and prior-client behavior unrun. No rejected storage/sync code is included. Published fixture only: #7811 (#6322). Keep PDF bytes unchanged.
