# Markdown Fuzzing

`crates/memry-core/fuzz` holds the libFuzzer targets that exercise the Rust markdown parser, serializer, and roundtrip invariants (`markdown-fuzz.yml` runs them nightly on CI).

## Historical differential fuzzing against Electron

Differential tests (`markdown_differential`, `markdown_link_mention_differential`, `markdown_url_differential`) compared the Rust converter against the TypeScript BlockNote oracle that shipped in the Electron app. That oracle was removed in the Tauri cutover (`#3560`), and its vectors are frozen in `packages/contracts/test-vectors/FROZEN.json`.

To re-run differential fuzzing against the final Electron oracle, check out the `electron-final` tag in a temporary worktree and run the ignored differential test targets there:

```bash
git worktree add /tmp/memry-electron-final electron-final
cd /tmp/memry-electron-final/crates
cargo test -p memry-core --features markdown --release --test markdown_differential -- --ignored --nocapture
```
