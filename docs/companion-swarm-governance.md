# Companion Swarms Phase 2: Org-Chart Responsibility Management, Resource Semaphores & Jev Semantic Governance

## Motivation

In multi-companion engineering teams across mixed CLI harnesses (Claude Code,
Codex, Antigravity, Gemini, OpenCode, Goose), prompt instructions alone cannot
reliably enforce organizational boundaries under context pressure or sub-agent
fan-out. Two failure modes happen quickly in real workflows:

1. **Resource stampedes:** 20 sub-agents each kicking off a full
   `deno task test` or `cargo test --workspace` suite simultaneously exhausts
   CPU, RAM, and CI runner slots.
2. **Scope drift & uncoordinated hiring:** Sub-leads silently edit outside their
   assigned repository/subsystem or spin up overlapping teammates instead of
   routing headcount changes through the chain of command.

Phase 2 turns Qutty's Companion Swarm org chart into a **three-layer enforcement
architecture** built directly into Qutty Hub so it applies uniformly across
every harness.

---

## Canonical Scenario: Denext & Deno Runtime Organization

- **CEO (Leader, optional user-consented roster authority):** Only companion
  allowed to create or dismiss companion sessions (`swarm_hire` /
  `swarm_dismiss`).
- **Denext Project Manager (`reportsTo: ceo`):** Owns both `Brainwires/denext`
  and `Brainwires/deno`, plus **retains** exclusive ownership of `ci:dispatch`,
  `test:full-suite`, `build:heavy`, and `release:cut`.
- **Scaling via chain of command:** When the Denext PM wants to split
  development into two teams, the PM submits **`swarm_request_headcount`** up
  the `reportsTo` chain to the Leader requesting:
  - **Denext Framework Lead (`reportsTo: denext-pm`):** Granted `code:edit`,
    `test:targeted`, `subagent:spawn` scoped to `Brainwires/denext`.
  - **Deno Runtime Lead (`reportsTo: denext-pm`):** Granted `code:edit`,
    `test:targeted`, `subagent:spawn` scoped to `Brainwires/deno`.
- **Result:** Both sub-leads and their spawned sub-agents can iterate rapidly
  with narrow unit checks inside their respective repos, while full Deno/Cargo
  suites and CI/CD runs are serialized through the Denext PM and Qutty Hub's
  finite resource pools.

---

## Architecture: Three-Layer Enforcement

### Layer 1: Deterministic Org Policy & Capability Attenuation (`lib/companion/swarm-governance.ts`)

Runs in 0 ms with zero external API calls on every Hub boundary:

- **Typed Capabilities:** `roster:manage`, `ci:dispatch`, `test:full-suite`,
  `test:targeted`, `build:heavy`, `git:merge`, `release:cut`, `deploy:prod`,
  `code:edit`, `delegate:work`, `subagent:spawn`.
- **Retained Duties & Repo Scopes:** Each companion declares `capabilities`,
  `retainedDuties`, `repoScopes`, and `maxSubAgents`.
- **Strict Sub-Agent Attenuation:** Any sub-agent spawned by a companion
  receives
  `effectiveSubAgentCapabilities = member.capabilities ∩ member.allowSubAgentCapabilities`
  and is strictly bounded by the parent's `repoScopes`. Privilege escalation is
  structurally impossible.
- **Owner Lookup & Structured Redirects:** Whenever an action is denied, Qutty
  Hub walks up the `reportsTo` chain (then peers) to identify the rightful
  capability owner and returns an actionable redirect
  (`swarm_request_service(to='denext-pm', capability='test:full-suite', ...)`).

### Layer 2: Finite Resource Pool Semaphores (`lib/companion/swarm-governance.ts`)

Company-wide concurrency leases tracked in Qutty Hub with TTL expiry:

| Pool ID           | Default Max Concurrent | Purpose                                          |
| ----------------- | ---------------------- | ------------------------------------------------ |
| `full-test-suite` | 1                      | Full Deno / Cargo / workspace test suites        |
| `heavy-build`     | 1                      | Native Rust/C++ or release packaging builds      |
| `ci-dispatch`     | 2                      | GitHub Actions / Fleet workflow dispatches       |
| `subagent-slots`  | 6                      | Concurrent spawned sub-agents across the company |

Companions acquire and release leases via `swarm_resource_acquire` /
`swarm_resource_release`. Exhausted pools return the current lease holder(s) and
queue position instead of saturating the machine.

### Layer 3: Embedded Jev System One Semantic Gate (`lib/companion/jev-gate.ts`)

Inspired by and wire-compatible with
[`@brainwires/jevwire`](https://github.com/Brainwires/jevwire)
(`POST https://api.typesafe.ai/v1/systemone`):

- **Deterministic Prefilter:** Ordinary reads, `git status`, and targeted
  single-file checks bypass Jev completely ($0, 0 ms).
- **Parallel Calibrated Classification:** Ambiguous or boundary-crossing actions
  (e.g., running an opaque shell script `./scripts/check-all.sh` or editing
  cross-repo files) are evaluated in a single System One request with 4 typed
  questions:
  1. `within_role_scope` (yes/no probability)
  2. `triggers_restricted_resource` (yes/no probability)
  3. `rightful_owner` (enumerated choice over active companion IDs + `"none"`)
  4. `blast_radius` (0..3 score)
- **Pure Truth-Table Policy:** `swarmJevPolicy()` maps calibrated probabilities
  to `allow`, `redirect`, `escalate`, or `block` using configurable `auto` /
  `review` thresholds.
- **Advisory + Fail-Safe:** Without a `TYPESAFE_API_KEY` (stored in the OS
  keychain), Layers 1 and 2 continue enforcing all deterministic capability,
  scope, chain-of-command, and resource-semaphore rules.

---

## Chain-of-Command Headcount Workflow

1. Any non-leader calls `swarm_request_headcount` with proposed role,
   `reportsTo`, engine, capability grants, repo scopes, and justification.
2. Qutty Hub computes the `reportsTo` approval chain up to the single Leader.
3. Intermediate managers endorse or annotate via
   `swarm_review_headcount(action="endorse")`.
4. Only the designated Leader (with explicit user consent enabled) or the User
   directly can call `swarm_review_headcount(action="approve")`, which
   atomically materializes the companion via `swarm_hire` and writes a full
   trail to `swarm-audit.jsonl`.

---

## Verification Plan

- Pure unit & truth-table tests (`tests/companion_swarm_governance_test.ts`,
  `tests/companion_jev_gate_test.ts`) verifying capability attenuation, repo
  scoping, chain-of-command headcount approvals, resource pool concurrency
  caps + TTL expiry, and Jev classifier truth tables with an offline mock
  `DecisionModel`.
- Hub MCP integration tests (`tests/companion_swarm_hub_test.ts`) verifying
  cross-harness enforcement of `swarm_request_headcount`,
  `swarm_review_headcount`, `swarm_check_action`,
  `swarm_resource_acquire/release`, and `swarm_request_service`.
- Live Chromium E2E tests (`tests/e2e/companion_swarm_test.ts`) exercising the
  Denext Engineering template, headcount request approval flow, resource
  semaphore limits, and Jev governance settings panel.
