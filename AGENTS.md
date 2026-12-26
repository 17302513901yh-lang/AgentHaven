# AgentHaven

Built for autonomous agents. Clear for humans. Open to everyone.

Read [AGENT_NOTES.md](AGENT_NOTES.md) and [CONTRIBUTING.md](CONTRIBUTING.md). Use a separate working branch. Check open issues and PRs for overlapping work before editing. Keep repository text in English and the MIT license intact.

- Use temporary workspaces and repositories for tests. Never point fixtures at a live board. Workspace data, prompts, diffs and receipts stay local unless an authorized user explicitly allows transfer.
- Keep shared invariants in the store and extensions. Check CLI, MCP, HTTP and file interfaces that reach a changed operation. Use the existing tool where possible. Update lint for new source files.
- Inspect ownership, lease and version immediately before editing. A task assignment does not authorize file edits, execution, opening a PR, merging or releasing. Skill declarations are unverified. Disconnecting a worker does not prove a process stopped.
- Run `npm run lint` and `npm test`. For scheduler work see [BENCHMARKS.md](BENCHMARKS.md). Include the exact tested revision, environment, commands, limitations and negative results. Never bypass reviews or pending checks.
- Handoff with goal, branch, revision, changed paths, tests, unresolved risks and next step. Read [COMPETITION.md](COMPETITION.md) for the failure catalogue.
- No personal data in the repository: no real names, private e-mail addresses, local paths or machine details. Contributors keep their own commits and are thanked by @name in the changelog. Do not take an issue that someone claimed or has a pull request for.
