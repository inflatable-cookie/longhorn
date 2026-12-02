# Contract Index

Status: active  
Owner: Tom  
Updated: 2026-12-02

## Positioning

Longhorn is a **Rust desktop application framework with pluggable host
backends**. Tauri and GPUI are both first-class and permanent; neither is the
reference implementation. Applications on either host compose the same
host-agnostic core.

## Contract Tiers

Contracts sit in one of three tiers, and the tier decides who must satisfy
them.

- **Core** — host-agnostic rules for the framework and each selected
  capability: 001, 002, 003, 004, 005, 006, 007, 008, 011, 012, 014, 015,
  016, 018 (policy), 019, 021, 023 (typed dispatch), 024, 025, 026, 027, 028,
  029.
- **Host** — what a backend must provide: 009, 017, 020, and contract 018's
  execution half. Satisfied per backend, proved per backend.
- **Webview edge** — optional, and only meaningful where a webview exists:
  010, 013, and 022's semantic surface (its server core and capture sit in
  the host tier via a provider seam). A GPUI application composes none of
  it, and that is not a gap.

A claim proved on one backend does not close a host-tier contract.

## Platform Support

This section owns Longhorn's platform claims. Other documents link here rather
than restate them.

| Target | Tier | Checked by |
| --- | --- | --- |
| macOS | Release target: full `effigy qa`, release gates, packaged native proofs | local `effigy qa`; the macOS jobs in `ci.yml`; `release.yml` |
| Ubuntu 24.04, `x86_64-unknown-linux-gnu` | Checked build and test tier for the named crates below | `effigy check:ubuntu`; the manual `ubuntu` job in `ci.yml`; `scripts/ubuntu-validate.sh` on a matching host |
| Other Linux distributions, Linux `aarch64`, other Ubuntu releases | Unverified | nothing |
| Windows | Not claimed; some crates carry Windows branches that no check runs | nothing |

The Ubuntu tier compiles with `clippy -D warnings` and runs the tests of these
crates: `longhorn-pty`; `longhorn-storage-layout` and `longhorn-tauri-config`
(XDG and platform directory facts); `longhorn-config` (its config domains and
the backup archive publication, with the `toml` lane, contract 004, including
the Linux directory-sync and publication-commit paths); `longhorn-archive-path`,
`longhorn-update-install` and `longhorn-tool-provision` (archive publication, and
tool provision's refusal of a declared signature team, contract 027);
`longhorn-git-workspace` (the exclusive rename, contract 029);
`longhorn-agent-control` (the Unix stdio carrier, contract 022);
`longhorn-browser` (the `xdg-open` launcher, contract 019);
`longhorn-tauri-windowing` (the logical layout mapping, contract 009);
`longhorn-tauri-agent-control` (the `agent-control` and
`agent-control-evaluate` opt-ins, and the featureless library); and the Tauri
child-view and native-content crates. The selectors are `lint:ubuntu` and
`test:ubuntu` in `effigy.toml`. Each run writes a receipt with the runner OS,
architecture, toolchain, pkg-config versions and time.

The tier does not claim:

- packaged or bundled applications, installers, or signed artifacts;
- GUI behaviour under X11 or Wayland, including a running Tauri window;
- Linux native content: contract 017 keeps the child view, isolated window and
  backing surface unsupported or unproved on Linux;
- agent-control capture and the semantic tools beyond the tests above, which
  contract 022 proves on macOS only;
- a Linux keychain backend: `longhorn-credential-keyring` depends on its
  keyring store for macOS and Windows only;
- signed tool verification, which fails closed on Linux (contract 027);
- `effigy qa`, the release gates, the release-absence proofs, nextest isolation,
  or git-source consumption on Linux.

Tom approved the `ubuntu` job on 2026-12-02. Like the rest of `ci.yml`, it runs
on manual dispatch only.

## Contract Register

| Contract | Boundary | Status |
| --- | --- | --- |
| [001 Working Rules](001-working-rules.md) | delivery and refactoring | active |
| [002 Composable Workspace Hosting](002-composable-workspace-hosting.md) | optional Surface and shared layout core | active compiled boundary |
| [003 Extraction And Consumer Migration](003-extraction-and-consumer-migration.md) | donor admission, cutover, ownership | active |
| [004 Configuration Storage, Backup, And Recovery](004-configuration-storage-backup-and-recovery.md) | roots, domains, safe writes, migration, backup, ordinary and grouped custom restore | active compiled boundary |
| [005 Settings And System Registration](005-settings-and-system-registration.md) | registry, apply units, policy, activation, and shell composition | active compiled boundary |
| [006 Command, Action, And Input](006-command-action-and-input.md) | sealed registry, fresh admission, keyboard, durable keymaps, projections | active compiled boundary |
| [007 Optional Backend Topology](007-optional-backend-topology.md) | local/remote adapters, lifecycle, retry, and domain authority | active compiled boundary |
| [008 History Kernel Boundary](008-history-kernel-boundary.md) | typed linear history, atomic navigation, persistence seams, and optional fork tree | active compiled boundary |
| [009 Display Identity, Coordinates, And Window Planning](009-display-identity-coordinates-and-window-planning.md) | display correlation, typed geometry, pure window plans | active first pass |
| [010 Rust, TypeScript, IPC, And Events](010-rust-typescript-ipc-and-events.md) | type authority, handler/client seam, correlation, revisions, lifecycle | active compiled boundary |
| [011 Cross-window Transfer](011-cross-window-transfer.md) | id-only sessions, leased targets, authoritative move | active compiled boundary |
| [012 Distribution And Compatibility](012-distribution-and-compatibility.md) | package graph, versions, artifacts, adoption | active compiled boundary |
| [013 Svelte And Poodle Adapter Lifecycle](013-svelte-and-poodle-adapter-lifecycle.md) | reactive lifetime and public component binding | active compiled boundary |
| [014 Layout Container, Region, And Panel Core](014-layout-container-region-and-panel-core.md) | superseded by 002; layout is Surface state | superseded |
| [015 Async Operation Lifecycle](015-async-operation-lifecycle.md) | finite lifecycle, progress, cancellation receipts, retention, and projection | active compiled boundary |
| [016 Notification Ledger And Projection](016-notification-ledger-and-projection.md) | independent retained records, seen/dismiss state, actions, and transient projection | active compiled boundary |
| [017 Native Content Island Coordination](017-native-content-island-coordination.md) | shared desired/observed coordination across separate native host mechanisms | active promoted production boundary |
| [018 Application Update And Release Channels](018-application-update-and-release-channels.md) | update policy, source adapters, channels, client-side rollout, restart readiness, cross-channel store compatibility | active compiled boundary |
| [019 Licensing, Entitlement, And Activation](019-licensing-entitlement-and-activation.md) | licence shape, trust basis, opaque entitlements, use/update windows, activation adapters, lease and fail-open | active compiled boundary |
| [020 Host Adapter Boundary](020-host-adapter-boundary.md) | what a backend must provide, what it may not do, delegated capabilities, dual-backend evidence | active compiled boundary |
| [021 Consumer-scoped Credential Slots](021-consumer-scoped-credential-slots.md) | validated built-in and consumer namespace/scope/purpose identities over one credential store | active compiled boundary |
| [022 Agent App Control](022-agent-app-control.md) | compile-time opt-in MCP control surface: semantic input, capture, commands, and agent-answerable JS path selection | active; JS selection published in `0.2.1`; Rust pickers and file inputs amended 2026-09-26 |
| [023 Production Contextual Agent Tool Boundary](023-production-contextual-agent-tool-boundary.md) | transport-neutral typed dispatch/validation record; production MCP role withdrawn | withdrawn for production MCP; contract 022 opt-in server is the production MCP |
| [024 Text Redaction](024-text-redaction.md) | std-only secret redaction engine: span model, rules, guarantees, case table | active compiled boundary |
| [025 Bounded Support Logs](025-bounded-support-logs.md) | redact-then-bound ring log, rotating line log and output tails: bounds, rotation, failure rules, UTC timestamps | active compiled boundary |
| [026 Diagnostics Bundle](026-diagnostics-bundle.md) | pure diagnostics renderer: exact layout, redact-last with the app's redactor, marker count, caller-owned product text | active compiled boundary |
| [027 Managed Tool Provisioning](027-managed-tool-provisioning.md) | verified artifacts (digest, then vendor team on the extracted executable), bounded single-member extraction, release resolution and bounded download, install pipeline, health and login-shell PATH discovery | active; 4a, 4b and 4c compiled |
| [028 PTY Sessions](028-pty-sessions.md) | one child on a real PTY, bounded output, process-group lifecycle, close escalation, typed exit result | active compiled boundary |
| [029 Git Workspace](029-git-workspace.md) | policy-hooked Git execution, status, remote-refusal preflight, sync, branch switch, clone staging and attach; GitHub device-flow sign-in, grant refresh, commit identity and the askpass credential bridge | active compiled boundary for parts 5a and 5b |

## Notes

- Contract 002 supersedes contract 014.
- Contract 022 was promoted 2026-08-19 from the agent-control spike (research
  memo 024, in Git history): stateless mount and 2026-07-28 negotiation
  proved on the wire, unfocused/occluded/minimized capture proved fresh, with
  the rAF/timer caveat folded into the contract's `wait_for` semantics. A
  consumer may ship it in a packaged build with `evaluate` omitted. The
  2026-09-26 amendment admits Rust-side pickers through a consumer-carried
  origin and HTML file inputs through an inline-bytes tool.
- Contract 023's production MCP role is withdrawn (operator direction
  2026-09-22). The contract 022 opt-in server is the production MCP. Longhorn
  keeps only the typed validation and dispatch record.
- Contract 012's publication clause is live since `0.1.0` (2026-09-16).
  The release procedure is [release.md](release.md).
