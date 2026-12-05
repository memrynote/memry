# Docs guide

This directory owns the VitePress docs site (`@memry/docs`). A push to `main` that touches `apps/docs/` deploys the site to Vercel production.

## Layout

- `src/guide` and `src/user-guide` explain how to use Memry, `src/architecture` explains how it works, and `src/contribute` explains how to work on it. `src/features.md` and `src/roadmap.md` cover what exists and what is planned. `src/public` holds static assets.
- `src/.vitepress/config.ts` owns the nav and the sidebar. Give a new page a sidebar entry.
- Agents read `src/contribute/` for tests, gotchas, workflow, and releases, so keep its commands runnable.

## Commands

Run `pnpm docs:dev` or `pnpm docs:build` from the repo root. A docs change is done when `pnpm docs:build` passes. VitePress fails the build on a dead internal link.

## Writing

- Document what ships today, in the present tense. Planned work goes only in `src/roadmap.md`. Leave out undocumented flags and screenshots of UI that no longer exists.
- Explain as the problem, then a concrete example or short trace, then the solution.
- Define jargon before using it. Assume the reader knows their computer, not our codebase.
- Use short sentences and plain language, with no emojis. Marketing voice belongs to `apps/landing`.
- Call a workaround a workaround, never a feature. When the honest answer is a known limitation, write that.

## Accuracy

- Before editing a page, check that the behavior it describes is still true. Polishing a paragraph around a stale claim keeps the stale claim.
- Link to code paths instead of pasting code that will rot.
