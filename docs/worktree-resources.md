# Worktree resources

In a checkout of Helmor, open the **Run** menu and select **Workspace RAM and disk usage**. This read-only action works before installing dependencies. It uses Python 3 and the system tools on macOS.

- The memory report counts processes whose working directory is inside this checkout. It lists the ten largest and totals all matches. Shared memory can appear more than once. The desktop app and workers running elsewhere may be absent.
- The disk report lists generated directories. Bun can share blocks between checkouts on macOS, so deleting a directory may free less than its displayed size. The Rust incremental cache is included in the target total.

Use **Clear Rust incremental cache** after a build to reclaim space in the current checkout. It skips shared paths and refuses to run while Cargo holds the build lock. It leaves built apps, dependencies, and other worktrees alone. The next Rust build may be slower. For a one-off build with less cache and fewer concurrent compilers, run `CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=2 bun run dev`. Helmor uses sccache for reusable compiler output across worktrees.

## First use

Setup copies an existing main checkout’s `.env.local` only if the destination is missing. It leaves dependencies and bundled binaries out of new worktrees. Run `bun run deps` to install dependencies and initialize Husky before committing. The usual dev, build, test, typecheck, and lint commands check dependencies automatically. A sidecar-only test can install just the sidecar dependencies. Standalone Rust commands need no JavaScript setup.

The helper stores a manifest and lockfile fingerprint in each `node_modules` directory. The first check in an existing worktree without a fingerprint runs the installer once. CI installs explicitly. Set `HELMOR_SKIP_DEPS_CHECK=1` to skip the check when dependencies are managed separately.

## Session memory

Helmor keeps eight recently used inactive chats ready for quick switching. Older chats reload from the local database. Visible, busy, observed, and recently updated chats are protected. A hidden terminal that has exited can redraw from its bounded replay buffer when reopened.

After 15 quiet minutes, Helmor can stop a resumable Codex GUI worker. Its next message starts a new worker and resumes the saved thread. Sessions with pending input, active goals, or known subagents stay open. Live terminal sessions are separate. Set `HELMOR_CODEX_IDLE_RELEASE_MS=0` in the sidecar environment to disable this timer.
