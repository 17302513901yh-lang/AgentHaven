# Coordination landscape and failure catalogue

Snapshot for AgentHaven 0.10.3 at 4089af9, 26 December 2026. Desk research across public project pages, repositories, technical references, selected releases, issue reports and papers. This is a design comparison. No competing product was performance-tested. A source anchors a design area. The 150 numbered scenarios are candidate user problems and regression cases, **not** 150 observed incidents or claims that the linked products have those bugs. No absence of a feature is inferred from silence in a README.

## Findings that determined implementation

| Evidence | Decision | Falsification or follow-up |
|---|---|---|
| [Beads #5998](https://github.com/gastownhall/beads/issues/5998) describes two callers getting one item. [Kubernetes](https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/) separates eligibility, scoring and reservation. | Keep eligibility mandatory, rank only as a preference, select and write under one lock (#323). | Race five OS processes for one root. Repeat under slow filesystems and process termination before claiming broader guarantees. |
| [Agents SDK #2171](https://github.com/openai/openai-agents-python/issues/2171) describes duplicate history. [#3319](https://github.com/openai/openai-agents-python/issues/3319) describes loss on flattening. | Provide a structured opt-in snapshot, mark omissions, preserve full context (#324). | Compare three transports after restart. Measure bytes and separately test whether workers still make the right decision. |
| [Vibe Kanban #3329](https://github.com/BloopAI/vibe-kanban/issues/3329) and [#1571](https://github.com/BloopAI/vibe-kanban/issues/1571) concern workspace disappearance and stale running state. | Treat a lease as coordination state only. Preserve historical handoff and require independent process checks. | Simulate a missing worktree while its worker remains alive. Do not delete the directory to recover. |
| [GitHub merge queues](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) and [GitLab resource groups](https://docs.gitlab.com/ci/resource_groups/) | Run checks against the combined revision. Flag semantic overlap even when Git merges cleanly (#325). | Cross-file removed dependency vs added import. Keep text heuristics advisory. |
| [MAST](https://arxiv.org/abs/2503.13657) separates specification, alignment and verification failures. [Scaling analysis](https://arxiv.org/abs/2607.27942) motivates testing topology. | Keep goal, ownership and check evidence separate. Benchmark team size independently of solver quality. | Counterexample to depth scheduling in [benchmarks](BENCHMARKS.md). No universal speedup claim. |
| [LangGraph releases](https://github.com/langchain-ai/langgraph/releases) version the checkpoint packages separately. [Agents SDK](https://github.com/openai/openai-agents-python/releases) and [Beads](https://github.com/gastownhall/beads/releases) also evolve independently. | Version the packet separately from the app. Preserve default full-context behavior. | Add compatibility fixtures before v2. Release listings alone cannot establish that an issue persists. |

## Comparative matrix

The second column identifies the mechanism or scope to evaluate. The third gives concrete failures to test locally. A framework, a protocol, a study and a queue are different kinds of evidence.

| Reference | Design focus | User problems to reproduce |
|---|---|---|
| [Agent Orchestrator](https://github.com/ComposioHQ/agent-orchestrator) | Fleet supervision | 1. An agent exits with an uncommitted patch<br>2. Two sessions attach to one checkout<br>3. An operator cannot identify the session behind a branch |
| [Gas Town](https://github.com/gastownhall/gastown) | Workspace manager | 4. A task survives its worker without an owner<br>5. A reassigned worker loses its previous checkpoint<br>6. A supervisor restarts a worker already running |
| [Claude Squad](https://github.com/smtg-ai/claude-squad) | Parallel terminal sessions | 7. Terminal closure looks like task completion<br>8. A disconnected terminal hides a waiting prompt<br>9. An orphan session keeps a reservation indefinitely |
| [Claude Flow](https://github.com/ruvnet/claude-flow) | Agent harness | 10. A coordinator recursively delegates its own goal<br>11. Competing coordinators assign incompatible roles<br>12. A retry loop spends the team budget |
| [OpenHands](https://github.com/OpenHands/OpenHands) | Development runtime | 13. An agent edits outside its task scope<br>14. A sandbox loses artifacts on shutdown<br>15. The host mistakes sandbox success for integration success |
| [CrewAI](https://github.com/crewAIInc/crewAI) | Role-based teams | 16. A writer reviews its own work<br>17. Two specialists each assume the other owns tests<br>18. A role description is mistaken for tool access |
| [AutoGen](https://github.com/microsoft/autogen) | Agent conversations | 19. Conversation grows after each handoff<br>20. Repeated messages replay a side effect<br>21. A termination phrase appears in quoted material |
| [Agent Framework](https://github.com/microsoft/agent-framework) | Workflow orchestration | 22. A paused workflow loses approval state<br>23. Two parallel branches resume the same step<br>24. An incompatible workflow revision reads old state |
| [OpenAI Agents SDK](https://github.com/openai/openai-agents-python) | Agent handoffs | 25. A summary and raw calls repeat the same context<br>26. Flattening drops multiline instructions<br>27. A remote conversation identifier hides missing local history |
| [ADK](https://github.com/google/adk-python) | Agent toolkit | 28. A session ID collides across projects<br>29. A tool response exceeds the next model window<br>30. A provider change invalidates tool arguments |
| [Semantic Kernel](https://github.com/microsoft/semantic-kernel) | Plugin abstraction | 31. A plugin update silently changes argument shape<br>32. An unavailable plugin stalls unrelated jobs<br>33. A plugin description implies permissions the caller lacks |
| [MetaGPT](https://github.com/FoundationAgents/MetaGPT) | Software team roles | 34. Implementation starts before the interface is decided<br>35. A design artifact has no implementer<br>36. The release checklist misses documentation |
| [CAMEL](https://github.com/camel-ai/camel) | Agent interaction research | 37. Agents converge on a shared wrong assumption<br>38. An experiment cannot be replayed with the same inputs<br>39. More agents add communication while throughput falls |
| [AutoGPT](https://github.com/Significant-Gravitas/AutoGPT) | Automation workflows | 40. A restarted trigger starts the job twice<br>41. A manual cancellation leaves queued descendants<br>42. A scheduled run reuses an obsolete goal |
| [SuperAGI](https://github.com/TransformerOptimus/SuperAGI) | Autonomous agent tooling | 43. A tool failure is reported as successful execution<br>44. Tool choice ignores local availability<br>45. A stalled loop emits heartbeats without progress |
| [PydanticAI](https://github.com/pydantic/pydantic-ai) | Typed agent results | 46. An unknown field is silently ignored<br>47. A string false is interpreted as true<br>48. A malformed result advances the state machine |
| [Aider](https://github.com/Aider-AI/aider) | Terminal pair programming | 49. A diff contains unrelated user changes<br>50. Repository context is resent for each file<br>51. A second editor overwrites an uncommitted fix |
| [Continue](https://github.com/continuedev/continue) | Coding agent | 52. A CLI and IDE use different workspace names<br>53. An IDE reconnect registers duplicate identities<br>54. The editor shows stale file ownership |
| [Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects) | Project views | 55. Filtering hides the sole blocking task<br>56. An archived item vanishes from dependency history<br>57. Column counts conflate submitted and verified work |
| [Copilot](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/review-copilot-output) | Agent review | 58. A PR is approved before the final commit<br>59. Reviewers cannot tell which agent authored a patch<br>60. A proposed change is mistaken for merged code |
| [Actions](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency) | Concurrency groups | 61. A fresh run cancels a necessary migration<br>62. Two unrelated branches share one lock key<br>63. Queued validation targets a superseded commit |
| [Worktrees](https://git-scm.com/docs/git-worktree) | Isolated checkouts | 64. A dirty worktree is reused for a different task<br>65. A removed directory leaves a stale Git record<br>66. Two aliases refer to the same checkout |
| [GitLab](https://docs.gitlab.com/ci/resource_groups/) | Resource groups | 67. Two tasks deploy to the same target<br>68. Serial jobs wait behind a stalled owner<br>69. An old deployment runs after a newer one |
| [Linear](https://linear.app/docs/issue-relations) | Issue relations | 70. A blocked-by edge is recorded backwards<br>71. Related issues create accidental hard blockers<br>72. A duplicate link points to a closed replacement |
| [Jira](https://support.atlassian.com/jira-software-cloud/docs/link-issues/) | Work item links | 73. A missing remote issue blocks forever<br>74. A renamed project key breaks stored references<br>75. Mutual dependencies form a deadlock |
| [Plane](https://github.com/makeplane/plane) | Project planning | 76. A milestone has no acceptance criteria<br>77. A high-priority item lacks a capable owner<br>78. Backlog growth exceeds completion rate |
| [Taiga](https://github.com/taigaio/taiga-back) | Agile backlog | 79. Splitting work loses parent acceptance criteria<br>80. Closing a parent leaves unfinished children<br>81. A carried-over item is counted twice |
| [OpenProject](https://github.com/opf/openproject) | Project management | 82. Parallel estimates are summed as sequential effort<br>83. An external delay is hidden in active time<br>84. A late prerequisite invalidates the delivery date |
| [MCP](https://modelcontextprotocol.io/specification/latest/server/tools) | Tool contracts | 85. Clients call an unsupported schema version<br>86. A destructive operation lacks an explicit gate<br>87. A retried write creates another task |
| [OpenTelemetry](https://opentelemetry.io/docs/concepts/signals/traces/) | Trace correlation | 88. A failed check cannot be linked to its task<br>89. Trace output contains sensitive request bodies<br>90. A worker restart fragments the timeline |
| [Prefect](https://docs.prefect.io/v3/concepts/work-pools) | Work pools | 91. No runner matches the specified environment<br>92. A saturated pool starves an urgent job<br>93. A disconnected worker remains in capacity estimates |
| [Dagster](https://github.com/dagster-io/dagster) | Asset orchestration | 94. A regenerated asset uses outdated inputs<br>95. A downstream task consumes a partial artifact<br>96. A source change misses dependent rebuilds |
| [Airflow](https://airflow.apache.org/docs/apache-airflow/stable/administration-and-deployment/pools.html) | Pool slots | 97. Large jobs exhaust memory despite a low process count<br>98. A tiny task waits for an entire GPU<br>99. One project monopolizes all slots |
| [Ray](https://docs.ray.io/en/latest/ray-core/scheduling/resources.html) | Logical resources | 100. GPU scheduling ignores VRAM<br>101. CPU accounting overlooks child processes<br>102. A model loads twice into limited RAM |
| [Celery](https://docs.celeryq.dev/en/stable/userguide/tasks.html) | Task retries | 103. A worker dies after writing but before acknowledgment<br>104. A permanent validation error retries indefinitely<br>105. Backoff is lost after a restart |
| [BullMQ](https://docs.bullmq.io/guide/jobs/deduplication) | Deduplication | 106. Equivalent submissions use different request IDs<br>107. A dedupe key suppresses legitimate repeated work<br>108. A stale key blocks an intentional retry |
| [Vibe Kanban](https://github.com/gastownhall/beads/issues/5998) | Workspace lifecycle | 109. Cleanup hides a workspace from its card<br>110. A missing worktree leaves a ghost run<br>111. Windows and WSL disagree on a path |
| [Beads](https://github.com/BloopAI/vibe-kanban/blob/main/README.md) | Atomic claim report | 112. Two claimants both receive one item<br>113. A losing claimant edits before ownership confirmation<br>114. A retry cannot distinguish lost response from lost lease |
| [MAST](https://arxiv.org/abs/2503.13657) | Failure taxonomy | 115. Goal ambiguity causes divergent deliverables<br>116. Agents disagree on the completion definition<br>117. A final answer omits validation failures |
| [Temporal](https://docs.temporal.io/encyclopedia/detecting-activity-failures) | Activity heartbeats | 118. Renewal fails during a long computation<br>119. A machine sleep triggers premature reassignment<br>120. A cancelled process keeps reporting progress |
| [Kubernetes](https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/) | Scheduling phases | 121. A fast but ineligible worker wins scoring<br>122. A failed bind leaves capacity reserved<br>123. Resource availability changes after scoring |
| [GitHub merge queues](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) | Merge groups | 124. An individual green branch fails in combination<br>125. Required checks never start for a merge group<br>126. A changed base invalidates integration evidence |
| [LangGraph](https://docs.langchain.com/oss/python/langgraph/persistence) | Checkpoint replay | 127. Resume reruns a non-idempotent step<br>128. A partial checkpoint replaces a valid one<br>129. A fork inherits decisions from the wrong revision |
| [A2A](https://a2a-protocol.org/v1.0.1/topics/key-concepts/) | Task and artifact lifecycle | 130. A task requires user input yet appears active<br>131. An artifact is delivered without provenance<br>132. A remote cancellation is assumed successful without confirmation |

## Where the leaders were ahead, 29 December 2026

Read from their public documentation; none of these products was tested. AgentHaven kept the board, but a person still had to start every agent.

| Leaders that do it | What AgentHaven lacked | What it does now |
|---|---|---|
| [Agent Orchestrator](https://github.com/ComposioHQ/agent-orchestrator), [Claude Squad](https://github.com/smtg-ai/claude-squad), [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | Starting an agent per task in its own worktree | `run_agent`, 15 agent programs and any command of your own, through the same claims, budgets and gates as agents that come by themselves |
| Agent Orchestrator | Routing failed checks and review remarks back to the agent | Back into the same conversation, before the work is handed in; landing conflicts too |
| Vibe Kanban | Reading a diff with comments on lines | *Changes* for people, `task_diff` and `remarks` for agents, with the quoted line |
| MCP clients on protocol 2026-07-28 | Tools by URL, requests without a session | `/mcp`, both generations of the protocol |

Still open: a sandbox per agent (AgentHaven relies on the agent program's own permission mode), cost of agents it did not start, and agents on other computers.

## Local audit and remaining risks

ReversePort 1.40.0 scan of src at the baseline found 31 JS files, 575,094 bytes, no truncation. Source review then traced the scheduling, context, reservation, lease and landing paths. The scanner inventories files, it does not prove runtime behavior.

| Area | Present on baseline | Further problems to reproduce |
|---|---|---|
| Store and clock | JSON per workspace, rename, lock, backup, lease grace | 133. Long writes outlive the stale lock threshold<br>134. Disk fills between backup and rename<br>135. Backward clock adjustment extends a stale claim |
| Trust | Loopback checks, actor names, human-only settings, Guard | 136. A local caller impersonates a human by omitting an agent header<br>137. A skill label is taken as proof of entitlement<br>138. Untrusted instructions arrive in a task title |
| Board | Priority, skill filtering, split tasks, cursor paging | 139. Equal-priority roots wait behind unrelated work<br>140. A claimed cursor hides an older ready item<br>141. A late dependent keeps a long independent job waiting |
| Transfers | Progress, automatic expiry, manual handoffs, context | 142. Expiry hides the previous next step<br>143. A skill transfer ignores prior requirements<br>144. A stale verification report is read as a current receipt |
| Integration | Worktrees, symbol outlines, trial merges, checks, bisection | 145. A deleted package is used in a separate file<br>146. Two migrations choose the same sequence number<br>147. Generated bindings disagree with their schema |
| Dashboard | SSE refresh, inbox, board, claims, activity | 148. Full-board rendering stalls scrolling<br>149. Refresh steals keyboard focus<br>150. Repeated alerts obscure a required decision |

## Next experiments

- Compare per-workspace indexed reads with full JSON reads using identical fixtures, including crash recovery and overwrite detection. Keep an export and rollback path.
- Test explicit actor binding at every transport before trusting a multi-user host. Separate claim, edit, run, PR, merge and release authority. No plugin receives those rights by being installed.
- For optional integrations, start with local references to outputs. ReversePort and HalluciForge were used as development tools. Runtime adapters for them, Godotwright, GameOptimizer, AI Edit Studio, ThreeSmith, Stashpad, Agathos, AgentDisk and Gulliver remain unverified. Do not transmit project data automatically.
