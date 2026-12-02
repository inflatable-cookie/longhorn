# Compatibility And Upgrades

Status: checked private adoption guidance
Updated: 2026-11-29
Governing contracts: [010](../knowledge/contracts/010-rust-typescript-ipc-and-events.md)
and [012](../knowledge/contracts/012-distribution-and-compatibility.md)

## Why This Matters

Before 1.0, Longhorn changes cleanly: no compatibility aliases, no deprecated
stubs, no silent fallbacks. That policy protects consumers — if a package
changes, the upgrade fails loudly and the migration is coordinated — but it
means you must know exactly what is claimed before you build on it. This guide
is the map of those claims, and what an upgrade involves when one arrives.

## Availability

Longhorn releases one coordinated version: Rust crates use `publish = false`
and move by git tag; three npm packages publish under `@inflatable-cookie` at
that version. [`CHANGELOG.md`](../../CHANGELOG.md) lists each release.

Private consumers use exact clean source receipts or produced archives and an
exact lock. Moving branches, dirty unrecorded sources, sibling workspace
resolution, and unpacked source aliases are not compatibility evidence.

## Compatibility Evidence

| Layer | Current checked claim |
| --- | --- |
| Frozen consumer receipt | Card 127 private `0.1.0` candidate: 36 Rust crates across seven consumer graphs; historical evidence only |
| Rust | edition 2024; MSRV 1.97.1 with exact compatible lock |
| TypeScript/Svelte | Svelte 5; exact peer ranges are package-specific in the generated API surface |
| Tauri renderer API | `@inflatable-cookie/longhorn-tauri` peer `^2.13.0` in this checkout (0.6.0 on npm declares `^2.10.1`); greenfield proof resolves 2.13.0 |
| Tauri Rust | historical private migration artifacts prove the exact locked Tauri 2.11.5 graph on Rust 1.95 |
| Poodle | dev and proof installs pin `0.5.0`; consult the published adapter manifest for its peer range |
| protocol | exact v1 negotiation; checked generated TypeScript and cross-language fixtures |

`@inflatable-cookie/longhorn-poodle-svelte` takes `svelte >=5.56.8 <6` in the
release after `0.2.2`, matching Poodle's own Svelte peer. `0.2.2` and earlier
declare `>=5.38.6 <=5.56.8`, which meets Poodle only at `5.56.8`; the new
range drops Svelte below `5.56.8`. From `0.3.0` the adapter also declares optional peers on `poodle-core` and
`poodle-svelte`. For example, npm's Longhorn 0.6.0 adapter declares
`>=0.4.4 <0.5` for each. The [generated API surface](../reference/api-surface.md)
shows the ranges in this checkout. The isolated artifact proofs resolve one runtime at `5.59.2`, and the
packed adapter is typechecked at both the newest and the lowest release each
peer range admits.

The checkout declares these framework peers for the Svelte adapter:

```json
{
  "peerDependencies": {
    "@inflatable-cookie/poodle-core": ">=0.5.0 <0.6",
    "@inflatable-cookie/poodle-svelte": ">=0.5.0 <0.6",
    "svelte": ">=5.56.8 <6"
  }
}  // @inflatable-cookie/longhorn-poodle-svelte
```

The Svelte peer is required, not optional. An application that does not use
Svelte omits the adapter rather than its peer; an application that mounts it
supplies one Svelte runtime inside the declared range. The Poodle peers stay
optional: an application that selects no Poodle shell resolves none of them.

The frozen Card 127
[private `0.1.0` candidate](../reference/private-0-1-candidate.md) binds the
exact five-package Poodle set, all Longhorn packages, and two reproducible
production runs. It does not claim compatibility with the current `0.3.3`
candidate or every future Poodle `0.1.0` source state.

## Git workspace migration

`GitWorkspaceState` no longer carries `branches` in Rust or serialized output.
Call `Git::list_branches(&state)` only where a catalog is needed, and propagate
`git.output_too_large` if it exceeds the bound. Handle `AttachReading::Failed`
as an operational error, separately from `NotRepository`. See the
[Git workspace API](../../crates/longhorn-git-workspace/README.md) and
[contract 029](../knowledge/contracts/029-git-workspace.md).

## Protocol Compatibility

Rust serialized types are authoritative. Generated TypeScript stays checked
in with its owning package and must regenerate at zero diff.

- additive optional fields may remain within a compatible protocol line
- removed fields, renamed serialized keys, changed enum/field meaning, or
  incompatible required fields are breaking
- unknown future enum variants return explicit incompatibility
- v1 negotiates exact protocol version; ranges wait for rolling-upgrade evidence
- request id is correlation, not replay permission
- capability and domain authority remain separate from protocol compatibility
- serialized-loopback parity proves codecs, not production network transport

A compatibility failure names package, local version, remote protocol,
supported version/range, failed feature, and recovery/upgrade route. It never
falls back to an unchecked local DTO or generic command bus.

## Platform Claims

Pure config, geometry, layout, protocol, history, operation, and notification
mechanisms are platform-neutral at their injected boundaries. A packaged host
claim requires target evidence.

| Host mechanism | macOS | Windows | Linux |
| --- | --- | --- | --- |
| Tauri window/transfer proofs | packaged macOS evidence | no packaged claim in current guide set | no packaged claim in current guide set |
| child view | packaged proof plus the bundled-local native proof (`proof:native-content:local`; carried by 0.5.0); live scale switch unavailable; focus/visibility may be unknown | unproved | unproved |
| isolated native window | packaged proof pass | unsupported | unsupported |
| backing surface | packaged proof with live scale transition unmet | unsupported | unsupported |

Cross-platform storage path resolution is deterministic for injected macOS,
Windows, and Linux facts. That does not convert a macOS-only native mechanism
into a portable host.

## Upgrade Procedure

1. Freeze current source, locks, artifact checksums, protocol fixtures, storage
   locator, and consumer behavior.
2. Produce the candidate packages; do not resolve against sibling workspaces.
3. Regenerate Rust-owned TypeScript and fail on drift.
4. Build the exact selected graph with the declared MSRV and peers.
5. Run direct, serialized, Tauri, mounted lifecycle, capability, and optional-
   edge conformance required by that consumer.
6. Inspect storage/profile/domain schema changes. Plan any migration backup-
   first and commit selectors last.
7. Run fresh start, existing-state restart, corrupt/future input, teardown,
   previous-build readback, and rollback.
8. Switch one bootstrap authority only after the candidate passes.
9. Retain previous source and durable state until explicit cleanup evidence.

An unconstrained fresh Cargo resolution is not MSRV proof; transitive crates
may raise their toolchain floor. Peer compatibility is proved by isolated
installation and one-runtime audit, not by a permissive manifest string alone.

## Versioning

Before 1.0, make clean coordinated changes. Do not add compatibility aliases,
deprecated stubs, re-export shims, or silent fallbacks. Coordinate material
consumer breaks and migrate call sites in the bounded lane.

First public publication must verify registry ownership, normalized package
artifacts, public names, final ranges, checksums, licensing, release notes, and
hosted surfaces. Card 127 produces a deterministic private candidate and runs
read-only gates only; it performs none of those publication actions.
