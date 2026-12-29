# AgentHaven

AgentHaven is a shared local work board across AI editors. Read `inbox` and
`board_summary` at the start of a session, then use `next_task` with `claim=true`
to take suitable work. Respect other agents' file claims and dependencies.

Read the task's context and acceptance criteria before editing. Report progress
while working to renew your lease, verify your changes, and use `submit_for_review`
when done; use `handoff_task` if someone else needs to continue. Read the inbox
between steps and before stopping. Ask the user for a goal if the board is empty.
