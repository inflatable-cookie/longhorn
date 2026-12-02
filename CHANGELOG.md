# Changelog

All notable Longhorn changes are recorded here. A release tags the repository
and publishes the three TypeScript packages to npm; consumers take the Rust
crates by git tag and the packages by version.

## [Unreleased]

## [0.8.0] - 2026-12-02

### Changed
- **Rust dependency locks.** Updated `pin-project-lite` from yanked 0.2.18 to 0.2.19 in the workspace and affected prototype locks. Consumers with their own lockfiles must update their resolution separately.
- **Rust dependency locks.** Updated `sha2` from yanked 0.11.2 to 0.11.3 in the workspace and affected prototype locks. Consumers with their own lockfiles must update their resolution separately.
- **Release authorization.** Tom approved preparing and publishing 0.8.0 after the gates pass on 2026-12-02 (Nucleus decision `d-e5822d504ccb9cab426fffe47dc255db`, option `approve`), shipping `longhorn#231` (PR #251, merge `a466f2f4`). Bovine's planner reviewed and accepted the migration. The planner owns exact-main CI, rehearsal, release gates, dry run, tagging, publication verification and Bovine notification after this PR merges.
- **Breaking, Rust, `longhorn-git-workspace`:** `GitWorkspaceState` removes the `branches` field and `has_named_ref`, so `Git::inspect_worktree` no longer enumerates branches. Call `Git::list_branches(&state)` explicitly where a branch catalog is needed (bounded to 64 KiB per Git output, returning `GitFailureCode::OutputTooLarge` / `git.output_too_large` with no partial catalog); `Git::switch_branch` reads that bounded catalog before selecting the branch id. `Git::read_attach` checks exact local and `origin` tracking refs without enumerating branches and adds `AttachReading::Failed { error }` to separate typed operational read failures from `AttachReading::NotRepository`.
- **Breaking, Wire, `longhorn-git-workspace`:** Serialized `GitWorkspaceState` payloads no longer include the `branches` field; callers project branch listings separately from `Git::list_branches`.

## [0.7.1] - 2026-11-30

### Fixed
- Longhorn 0.7.1 npm packages publish compiled JavaScript and `.d.ts` declarations from `dist/` instead of raw TypeScript, so the Vite dev server can pre-bundle them. Rune modules ship as `.svelte.js`, and export subpaths, names and types are unchanged. A sibling path or `file:` directory source now needs `effigy build:packages` in the Longhorn checkout.

## [0.7.0] - 2026-11-29

### Added
- **Support log (`longhorn-support-log`).** `RotatingLog::degraded_rotations()` counts rotations where a step failed other than on a missing path. `RotatingLog::rejected_records()` counts JSON records dropped because two keys became equal after redaction and bounding. `LogStats` is unchanged, and contract 025 matches.
- **Receipts (`longhorn-bridge`, `@inflatable-cookie/longhorn`).** The connection receipt exposes `at()` and `previous()`. The service receipt exposes `generation()`, `ownership()`, `action()` and `previous()`.
- **Redaction (`longhorn-redact`).** `Redactor::with_secret` returns a redactor with one more exact secret under the same rules. The original is unchanged.
- **Update progress (`@inflatable-cookie/longhorn`).** Scoped update ports may implement the optional `prepareWithProgress`, which delivers one prepare's live reports. Ports without it keep the legacy path under Fixed.
- **Notifications (`@inflatable-cookie/longhorn`).** The controller exposes `pagination` (`idle`, `loading` or `failed`) so a renderer can show pending and failed page loads.
- **Bridge jobs (`longhorn-bridge`, `@inflatable-cookie/longhorn`).** `BridgeJobTracker` gains `admits`, beside its existing exports.
- **Settings (`@inflatable-cookie/longhorn`).** `isNewerScope` is exported from `@inflatable-cookie/longhorn/settings`, so adapters can use the same snapshot freshness check as scope subscriptions.
- **Commands (`@inflatable-cookie/longhorn`, `longhorn-command`).** `searchCommandSettings` is exported. The argument depth, keyword, diagnostic and availability limits are public in `longhorn-command`.
- **Sessions (`@inflatable-cookie/longhorn-poodle-svelte`).** Operation, history and fork-history Svelte sessions expose change observers.
- **Controllers (`@inflatable-cookie/longhorn`).** Controllers can restart failed snapshot subscriptions explicitly.
- **Updates.** Homebrew formula installations are detected, and their updates go through `brew upgrade`.
- **Conformance.** Renderer conformance checks every generated incompatibility case and config inventory state. The Rust-generated fork-history golden is decoded by the renderer conformance suite.

### Changed

- **Release authorization.** Tom chose 0.7.0 for the level-up release (T3 planning thread, 2026-11-24): "Let's go for 0.7.0 then. Let's make sure it's really tight, all level-up rounds are complete and it's a really solid release". The gate evidence is the round 7 re-rate (#221, level-up v55, at `a70ddae8`), which put every part at 8 or above, and the planner's full `effigy qa` on `main` at `f630265e`, which passed 32 of 32 steps with `proof:artifacts` at 14 of 14. The planner tags after this entry's PR merges and the dry run passes.

- **Breaking, Rust, `longhorn-agent-control`:** `SelectionRegistry` rejections take a reason, and `SelectionOutcome::Rejected` carries it; match `Rejected { reason }`. The MCP `reject_selection` payload is unchanged.
- **Breaking, Rust, `longhorn-agent-control`:** `ControlHandler` gains `read_page_events`, and `ToolError` gains `HostFailure`. Move page-event reads out of `evaluate`, reset the cursor when the document epoch changes, and handle `HostFailure` in exhaustive matches.
- **Breaking, Rust, `longhorn-agent-control`:** `BeginSelectionArgs` is defined here, not in `longhorn-tauri-agent-control`. Import it from this crate and depend on `longhorn-agent-control` directly.
- **Breaking, Rust, `longhorn-agent-control`:** `TokenError::EntropyUnavailable` and `BeginSelectionError::EntropyUnavailable` carry the `getrandom` 0.4 error. `BeginSelectionError` gains `InvalidId` and `InvalidSaveOptions`; add arms.
- **Breaking, Rust, `longhorn-agent-control` carrier:** `CarrierError::Exchange` is replaced by `HttpClient` and `Input`. `Discovery` and `OutputClosed` carry typed errors. Enable Tokio's `process` feature directly if your application needs it.
- **Breaking, Rust, `longhorn-agent-tool-dispatch`:** `DispatchBounds::new` drops `max_progress_item_bytes` and `max_queued_progress_items`. Enforce progress limits at your own progress boundary.
- **Breaking, Rust, `longhorn-agent-tool-dispatch`:** `DispatchOutcome::permits_automatic_replay` is removed, so every retry is a fresh attempt with a fresh operation generation. `DispatchErrorKind::TimerUnavailable` is new; treat it as an unexecuted execution failure.
- **Breaking, Rust, `longhorn-bindings`:** `generation::apply` drops its task argument. `field_map` returns `String`. `tagged_variants` drops `tag`. Per-domain `run` becomes `render`; call `longhorn_bindings::run_domain(domain, mode)`.
- **Breaking, Rust, `longhorn-bridge`:** `BridgeSupervisionError` gains `StaleObservation`, and `BridgeSnapshotDecision` gains `StaleSnapshot`. Add arms; treat a stale snapshot like `SupersededSession`, as a refused snapshot that keeps the current baseline.
- **Breaking, Rust, `longhorn-command`:** `AdmittedCommandInvocation` no longer implements `Deserialize`. Pass `CommandExecutionRequest` across serialization boundaries and admit it through `CommandAdmissionEngine::admit`.
- **Breaking, Rust, `longhorn-command-config`:** `CommandKeymapPreview`, `CommandKeymapCommit` and `CommandKeymapReset` carry `protocol_version`. `CommandKeymapServiceError::Recovery` and `Unavailable` wrap typed values, not strings. Pass `CommandKeymapProtocolVersion::CURRENT` (Rust) or `COMMAND_KEYMAP_PROTOCOL_VERSION` (TypeScript) when constructing these requests.
- **Breaking, Rust, `longhorn-operation`:** `execute_protocol_cancellation` requires a `QueuedCancellationConfirmation`. Pass `Unconfirmed` to keep the previous behaviour.
- **Breaking, Rust, `longhorn-settings`:** `SettingsRegistryGeneration` and `SettingsScopeRevision` are `WireCounter` newtypes capped at 2^53 − 1. `checked_next` returns `Result`. Keep a larger counter in host-owned state that never crosses the wire. Use `?` or `map_err` where a host advances a generation, or `.ok()` where only advanced-or-not mattered.
- **Breaking, Rust, `longhorn-settings`:** `SettingsRegistryErrorCode` gains `DuplicateItem` and `InvalidPageFeatures`; add arms. A page with duplicate search keywords fails seal, and reset without a reset-capable unit reports `InvalidPageFeatures` instead of `MissingReference`.
- **Breaking, Rust, `longhorn-config`:** `StorageProfileLocator::new` returns `Result`. Handle `InvalidApplicationId` and `InvalidTransitionId`, and rename registered paths that differ only by ASCII case or require another registered file to be a directory.
- **Breaking, Rust, `longhorn-config`:** `BackupCaptureError` and `StorageTransitionError` gain `RestoreUnavailable`. `RestoreAdapterError` gains `Coordination`. Restore execution uses typed stage, terminal, outcome and recovery enums.
- **Breaking, Rust, `longhorn-config`:** `BackupPublicationOptions` gains `mode`. Removable volumes without atomic no-replace rename return `AtomicNoReplaceUnsupported` unless you select `PortableExclusiveCopy` with a fresh file name. `BackupPublicationStage` gains variants. Consumers exporting to removable volumes select `PortableExclusiveCopy` with a fresh file name; the copy can be visible before it completes. Handle the `BackupPublicationDurability` receipt (`portableFileAndDirectorySynced` on the wire), and pass a publication mode for encrypted operational publication. Restore safety backups opt in with `with_portable_publication`.
- **Breaking, Rust, `longhorn-config`:** Config operations use closed enums for backup kind, consistency mode, storage class and source state.
- **Breaking, Rust, `longhorn-surfaces-config`:** `load_or_default` returns `LayoutLoadError` (`Restore` while a restore is pending, `Store` in place of `StoreError`). Resolve the restore with `ConfigStore::recover_restore`, then load again.
- **Breaking, Rust, `longhorn-windowing-config`:** `ConfigWindowPlacementSink::domain` is no longer `const fn`. `request_flush` no longer writes on the caller's thread. The consumer domain must be `'static`, and a publication is refused while four are in flight. Migration: wait for the flush through `flush_window_placements`, or on the ticket. Dropping the ticket does not wait for or confirm publication; the publication may still complete afterwards.
- **Breaking, Rust, `longhorn-surfaces-config`:** `LayoutPresentationIntent::new` takes `(LayoutRequestId, LayoutMutationCommand)`, and `requests()` returns `LayoutPresentationRequest`.
- **Breaking, Rust, `longhorn-surfaces`:** `RegisteredSurfaceDomain::new` refuses a non-canonical default with `NonCanonicalDocument` instead of re-sorting it.
- **Breaking, Rust, `longhorn-surface-transfer`:** Surface abort decoding requires `surface_code`; send `null` when no code applies. `AmbiguousEmptyDisplayTarget` is removed, and enabled provisioning needs at least one non-overlapping display target. Migration: use `Disabled` when no targets are available, and resolve overlapping displays before constructing `SurfaceTransferPolicy::new`.
- **Breaking, Rust, `longhorn-tauri-transfer`:** `TransferRuntimeError::HostCall` takes a typed `TransferHostOperation`. Transfer commands return typed `TransferHostError` payloads with `TransferHostErrorCode`, not strings.
- **Breaking, Rust, `longhorn-tauri-agent-control`:** `AgentControlMountError::Path` takes a typed `AgentControlPathOperation`; match the enum, using a wildcard arm.
- **Breaking, Rust, `longhorn-git-workspace`:** `GitWorkspaceState.root` is a `PathBuf`. The `sync_workspace` and `switch_branch` reload closures take `&Path`. Status counts are read through `staged()`, `modified()`, `untracked()`, `conflicted()` and `clean()`. `CloneFailure::TimedOut` is new. Migration: use `state.root.to_string_lossy()` where a display string is needed and `&state.root` where a path is needed, and change the reload closure to `|root| git.inspect_worktree(root)`.
- **Breaking, Rust, `longhorn-history` and `longhorn-history-tree`:** `ForkHistoryError` gains two variants. `ForkRecord` rejects no-op payloads (`NoOpPayload`) and group metadata (`GroupRequiresLifecycle`). Tagged unit variants are now empty struct variants: write `Variant {}`.
- **Breaking, Rust, `longhorn-update`:** `evaluate` takes the installation target. `UpdateAvailability::UnavailableForTarget` is new; show the release as unavailable rather than offering install.
- **Breaking, Rust, `longhorn-update-install`:** `PrivilegedReplace::replace` returns `Result<(), InstallFailure>`. Wrap a declined escalation as `InstallFailure::NotWritable { detail }`, and return `MalformedArtifact` or `Failed` where the port knows better.
- **Breaking, Rust, native content and its adapters:** runtime errors take `IsolatedWindowRuntimeOperation`, `BackingSurfaceRuntimeOperation` or `ChildViewNativeOperation`, with `Other` for a custom label. `IsolatedWindowError` gains `TeardownTimedOut`; handle `TeardownTimedOut` and `DetachInProgress` in exhaustive matches. `HelperMessageKind::Acknowledged` takes an outcome enum. `take_requests` returns `AdmittedIsolatedContentRequest`. `IsolatedWindowStartupPhase::new` is required for phases.
- **Breaking, Rust, `longhorn-native-content`:** protocol v2 (see Wire) requires the `authority_epoch` from connect on custom requests. A replacement host needs a fresh, increasing epoch.
- **Breaking, Rust, `longhorn-gpui-windowing`:** `execute_gpui_window_apply` takes a fifth argument, `observer: &mut impl GpuiApplyObserver`. `GpuiRetagError` and the `LifecycleBookkeeping` and `Lifecycle` variants are new. Lifecycle ports return typed service errors, and unproducible GPUI error and display-fact variants are removed. Lifecycle installation rejects duplicate window IDs, and Tauri shutdown receipts expose per-window failures beside the aggregate flush. Migration: pass the `GpuiWindowLifecycleHost` that sees the window events, since it implements the trait. A harness with no lifecycle host passes its own observer and says so.
- **Breaking, Rust, `longhorn-windowing` and `longhorn-windowing-config`:** placement captures record a possibly unknown normal content size. Pass a retained size to GPUI capture, a consumer default to restore planning, and handle unknown sizes in persisted records.
- **Breaking, Rust, `longhorn-core`:** `PlainHostServices` no longer implements `Display`. Use `{:?}` or an explicit label at the call site.
- **Breaking, Rust, `longhorn-tauri-bridge`:** `longhorn_bridge_*` commands take `tauri::Webview<R>`. Child webviews are refused with `invalidSession`, and the crate enables Tauri's `unstable` feature, under which each window's own webview is a child view. Check window resize and focus behaviour after upgrading.
- **Breaking, Rust, `longhorn-tauri-bridge` job events:** `publish_progress` and `publish_terminal` fail with `readDenied` for a session without read authority for the domain. Grant `projection` or `authoritative` to sessions that must receive job events.
- **Breaking, Rust, Tauri command adapters (`longhorn-tauri-command`, `-config`, `-history`, `-history-tree`, `-licence`, `-notifications`, `-operation`, `-settings`, `-transfer`, `-update`):** commands take `tauri::Webview<R>`, so they work in windows that host native-content islands. From native code holding a `WebviewWindow<R>`, pass `window.as_ref().clone()`. Renderer names and payloads are unchanged.
- **Breaking, Rust, `longhorn-tauri-transfer`:** panel and Surface transfer adapters take `&self`. Implementations in Tauri state must be `Send + Sync`; move mutable state behind narrow synchronization.
- **Breaking, Rust, `longhorn-tauri-update`:** `UPDATE_PROGRESS_EVENT` is removed. Prepare progress is delivered on the prepare's own Tauri channel (see TypeScript).
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** the root entrypoint is removed. Import from `@inflatable-cookie/longhorn/core`.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `BRIDGE_`, `CONFIG_`, `HISTORY_` and `NATIVE_CONTENT_MAXIMUM_OPAQUE_ID_BYTES` are replaced by one generated `OPAQUE_ID_RULE`. Read `OPAQUE_ID_RULE.maximumBytes` or call `isOpaqueId` from `/core`.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `listenProgress` is removed from `UpdatePort`, `CheckedUpdatePort`, `UpdateClient` and `SerializedUpdatePort`. A port that reports live bytes implements `prepareWithProgress`.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** history, fork-history, notification and operation sessions are read-only. Change state through session commands such as `setFilter`, `setPage`, `setPageSize` and `select`. `NotificationSession.controller` is removed, and `unobserve` is replaced by the unsubscribe function returned by `session.observe(observer)`.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `NotificationController` state is private. Read projections through getters, copy `records` or `toasts` before editing, and use constructor options for `pageSize`, toast selection and action execution.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `LicenceController` and `UpdateController` need `start()` before `refresh()` or any command. Unstarted commands resolve `failed` with `LicenceControllerUnavailableError` or `UpdateControllerUnavailableError`, and `apply` of an unstaged version resolves `failed` with `UpdateNotStagedError`.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `stop()` on commands, history and history-tree rejects with the first unlisten failure after every listener has been tried. `loadBranches()` rejects if the controller stops or history advances before the page arrives.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `projectCommandSurfaces` requires availability for every catalogue command. Validate inputs with `joinCommandState` first.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `BridgeOperationError` is thrown from `acceptTerminal()` for failed or cancelled terminals. Reconcile an indeterminate mutation before retrying.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `BridgeSupervisionError.code` gains `invalid_ownership`, and `BridgeSnapshotDecision` gains `"staleSnapshot"`. Handle the latter beside `"supersededSession"` and `"wrongDomain"`.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `ForkHistorySession.deleteContinuation` returns `ForkDeleteResult` (`deleted` or `rejected`), and prune can return `rejected`. Refresh when a rejection asks for it.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `SurfaceClient.mutate` rejects a reply whose `request_id` differs from the one it dispatched, with `uncorrelated_response`. Custom transports must echo the request id.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** validators now refuse what Rust refuses: sparse arrays, out-of-range integers, unknown fields, nested members outside their generated shape and oversized identifiers. Host adapters and test doubles must supply every generated field as an own enumerable property.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** `SemanticNode.name`, `SemanticNode.value` and `FileInputFile.mediaType` are required and nullable. Pass `null` when there is none.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn`:** Surface mutation feedback retains pending requests and the 32 most recently settled operations. Migration: if you need older results, retain them from your `mutate` calls.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn-tauri`:** `UPDATE_PROGRESS_EVENT` is removed, and snapshots drop `includeProgressCapabilities` and `scopedPrepareProgress`. Use `TauriTransport` with `createTauriUpdatePort`, or pass an `onProgress` Tauri channel to prepare.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn-tauri`:** bridge events leave Tauri `listen` for local DOM `CustomEvent`s on `window`, read through `detail`. Use `listenTauriBridgeJob` and `TauriBridgeStreamSource`, and remove Tauri event grants used only for the bridge.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn-tauri`:** raw `TauriEventTransport` callers listening to transfer client changes pass `{ scope: "current-webview" }`. `TransferClient.connect()` applies it automatically.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn-tauri`:** a failed `TauriTransport.invoke` rejects with `TauriHostError` (`message`, `code`, `retryable`). Migrate checks that expect a plain rejection object.
- **Breaking, TypeScript, `@inflatable-cookie/longhorn-poodle-svelte`:** update channel, storage profile and backup archive controls generate IDs per settings panel instance. Query them by their label.
- **Breaking, Wire, fork history:** `FORK_HISTORY_PROTOCOL_VERSION` is 2 (metadata protocol v2). Upgrade host authorities and clients together. Delete and prune results carry `deleted`, `rejected` and the `ForkDeleteResult` shape.
- **Breaking, Wire, native content:** `NATIVE_CONTENT_PROTOCOL_VERSION` is 2. Upgrade the Rust host and the generated TypeScript client together. Handle the new `AuthorityEpochMismatch` rejection by reconnecting.
- **Breaking, Wire, history:** tagged fork and linear history wire types (navigation targets and results, path targets and floors, delete and prune results) reject unknown fields, as contract 010 requires. Accepted shapes are unchanged.
- **Breaking, Wire, settings:** `SettingsLimits` rejects unknown fields. Registry generations and scope revisions are at most 2^53 − 1. Settings renderer, scope, capability and durability definitions refuse unknown fields.
- **Breaking, Wire, identifiers:** opaque IDs are 1–128 characters from `a-z`, `0-9`, `.`, `_`, `:` and `-`. Command ids still need only be non-empty.
- **Breaking, Wire, licence:** the signed licence `payload` and `signature` are padded standard base64 strings, not byte arrays. Licence-file credentials require canonical base64. Handle the new `seatReleased` event.
- **Breaking, Wire, update:** `malformedArtifact` replaces `installFailed` for malformed or signature-rejected artifacts, and `unavailableForTarget` is new. Rejections carry a nullable `detail`. Malformed and signature-rejected staged artifacts are discarded; obtain a corrected artifact before retrying.
- **Breaking, Wire, config:** config operation values are kebab-case, for example `coordinated-bounded`, `external-snapshot` and `source-preserved`.
- **Breaking, Wire, command keymap:** `protocolVersion` is required on preview, commit and reset requests.
- **Breaking, Wire, Surface transfer:** abort payloads require `surface_code` (explicit `null` when none applies).
- **Breaking, Wire, bridge:** `staleSnapshot` is a snapshot decision on the wire.
- **Breaking, Peer, `@inflatable-cookie/longhorn-poodle-svelte`:** `@inflatable-cookie/poodle-core` and `@inflatable-cookie/poodle-svelte` peers move to `>=0.5.0 <0.6`, from `>=0.4.4 <0.5`. Consumers move to Poodle 0.5; see the Poodle 0.5.0 release notes. Rust consumers that share Poodle types use Poodle tag `v0.5.1`.
- **Breaking, Peer, `@inflatable-cookie/longhorn-tauri`:** `@tauri-apps/api` peer is `^2.13.0`, from `^2.10.1`. Upgrade `@tauri-apps/api` to 2.13 or later with Longhorn.
- **Breaking, Toolchain, TypeScript:** the packages build with TypeScript 6.0.3, from 5.9.3. Consumers that typecheck against the packages' TypeScript sources need TypeScript 6.
- **Breaking, Toolchain, Rust:** the library MSRV stays 1.97.1. The two standalone GPUI prototypes need Rust 1.98, because their GPUI backend uses the 1.30.2 line.
- **Breaking, Toolchain, Tauri capabilities:** Tauri 2.13 adds path and tray commands to its default capability set. Review app capabilities after upgrading.

- **Agent-control (`longhorn-agent-control`).** Picker answers require absolute paths. Resolve relative paths on the caller side, and omit `multiple` and `directory` from save requests.
- **Child views (`longhorn-tauri-native-content-child-view`).** Focus is explicit. For a Tauri child view that needs focus, call `ChildViewAdapter::request_focus(generation)` after attach and submit `FocusIntent::Unchanged` in the plan. Confirmed detach retires the generation; a same-generation present returns `TerminalGeneration`.
- **Update decisions (`longhorn-update`, `@inflatable-cookie/longhorn`).** Update policy ignores build metadata for semver precedence and refuses to apply a withdrawn offer. Renderers defer only the currently offered version with `userPostponed`; hosts that send another cause or version receive `NoOffer`. Quiescence is checked under the admission lease.
- **Command search (`@inflatable-cookie/longhorn`, Svelte).** The command palette and keybinding settings search share Longhorn's case-insensitive command ID matching. Keybinding settings match each term against the label, keywords, category path, ID or description. Dispatch still uses the original ID.
- **Bridge connection (`@inflatable-cookie/longhorn`).** The connection state-to-state table is declared once as `BridgeConnectionState::ADMITTED_TRANSITIONS` and generated as `BRIDGE_ADMITTED_CONNECTION_TRANSITIONS`. The TypeScript runtime reads it in place of its hand-written copy.
- **Surface transfer (`longhorn-surface-transfer`).** Surface transfer aborts report whether the coordinator consumed the terminal session when target resolution fails.
- **Bindings (`longhorn-bindings`).** Domain boilerplate is replaced by `DomainArtifacts` and one `DOMAINS` table. `effigy check:bindings` and `generate:bindings` call `longhorn-bindings all <check|write>`.
- **Repository checks and tooling.** `effigy check:ci-static-parity` fails when the hosted clients job's TypeScript steps drift from the TypeScript family of `qa`. The retired `scan attention-markers` and `scan generated-in-src` rules are ported as `effigy check:markers` and `effigy check:generated-sources`, and their `effigy.toml` tables are removed. `effigy test:release-tooling` runs every `scripts/**/*.test.ts` file on disk. The release contract records v0.6.0 publication and artifact verification. The Tauri bridge lifecycle test uses a neutral domain identifier, so the bridge artifact neutrality proof scans all Rust source.
- **Proofs (`effigy proof:artifacts`).** Every member runs after a failure, and every failing proof is reported. A proof that stages a Rust workspace takes its staging root from external build scratch.
- **Dependencies.** Rust dependency floors move to Tauri 2.13, tauri-build 2.8, rmcp 3.12, reqwest 0.13.5, minisign-verify 0.3 and sysinfo 0.40. Archive handling requires flate2 1.1.11, tar 0.4.46 and zip 9.8.2. Workspaces that run Longhorn's SQLite backup tests must resolve rusqlite 0.43, or another line compatible with libsqlite3-sys 0.40.

### Removed
- **Effigy scan tables.** The retired `[scan.attention_markers]` and `[scan.generated_in_src]` tables are removed from `effigy.toml`. The history composition proof names the live route, `effigy proof:artifacts`.
- **Nucleus worktree hooks.** The Nucleus worktree hooks are retired. The dependency bootstrap for Paseo worktrees is kept.

### Fixed
- **Source-consumer release route.** The private scratch directory is created under runner-owned temporary storage on hosted CI without requiring Bun.
- **Config restore (`longhorn-config`).** Ordinary and grouped restore reserve space for every journal phase before applying any target. Grouped apply and recovery bound staged-file reads by the recorded lengths and verify the digests. Transition and ordinary rollback reads are bounded, and staged copy evidence is verified before publication. Mismatched grouped rollback payload names are rejected.
- **Restore journals (`longhorn-config`).** Backup capture and storage transitions are refused while a relevant store has an unresolved restore journal, and the transition journal is checked again under the store guards.
- **Config recovery and archives (`longhorn-config`).** Bootstrap authority survives storage-transition cleanup, restores recover with absent nested paths, and backups are encoded and published within the verified archive limits. Encrypted operational backups can be published and pruned with an authenticated age identity provider.
- **Support log (`longhorn-support-log`).** Rotation degradation is reported separately from successful appends. JSON records whose keys collide after redaction are dropped whole, not written ambiguously. `RotatingLog` refuses unsafe file names before joining them onto its directory.
- **Redaction (`longhorn-redact`).** `Redactor`, `RedactionRules` and `MemoryCredentialStore` print counts and flags under `Debug`, not seeded secrets, rules or stored values. JSON-quoted assignment keys are matched, and escaped quotes and backslashes inside quoted values are honoured.
- **Bridge supervision (`longhorn-bridge`, `@inflatable-cookie/longhorn`).** An observation is bound to the service incarnation that admitted it. A readiness probe can no longer report ready for a restarted service. `BridgeServiceMachine` and `BridgeServiceRuntime` gain `begin` and `commit` beside `execute` and `observe`; a superseded incarnation is rejected as `StaleObservation`.
- **Bridge connection (`longhorn-bridge`, `@inflatable-cookie/longhorn`).** A connection that went offline with `retryForbidden` cannot reconnect with a retrying class; the reconnect is an invalid transition. A stale same-session snapshot no longer replaces a newer baseline, and a stale resync reply is dropped.
- **Bridge streams (`@inflatable-cookie/longhorn`).** A stream whose snapshot is behind an event it already saw loads again instead of staying stale.
- **Bridge job events (`@inflatable-cookie/longhorn-tauri`).** Job progress and terminal listeners check the request and job identifiers before decoding. Another job's event on the shared channel is dropped without failing the current job, and input after a job's terminal is not decoded. A malformed event under the job's own request still ends the job.
- **Bridge job events (`longhorn-tauri-bridge`).** A `hello` whose negotiation finishes after its caller window was destroyed fails with `invalidSession` and cannot insert a stale session entry. Route echo is limited to well-formed routes of at most 128 bytes. The bridge works from a window that hosts a child webview, such as a native-content island.
- **Bridge artifacts (`effigy proof:bridge-topology-artifacts`).** The bridge artifact audit checks every file the packed bridge archives carry, and rejects consumer repository names as well as topology shape names. The `longhorn-bridge-topology-conformance` QA group runs the audit with the conformance proof.
- **Agent-control selection (`longhorn-agent-control`).** `SelectionRegistry::begin` no longer panics without a Tokio runtime or leaves a pending selection with no waiter. The TTL timer starts on the waiter's first poll.
- **Agent-control shutdown (`longhorn-tauri-agent-control`).** `AgentControlHandle::shutdown` always joins the server thread, so a startup failure such as a port already in use is reported as `AgentControlShutdownError::Serve`. Shutdown cancels open MCP streams and pending Tauri webview calls, so the app can quit and remove its discovery file.
- **Agent-control page tools (`longhorn-tauri-agent-control`).** Page tools report an evaluation failure after five seconds, page-event listeners keep their original webview, and mounting rejects an invalid app id before installing the plugin.
- **Agent-control events (`longhorn-agent-control`).** Event subscriptions preserve human picker origin, macOS evaluation preserves booleans, and the stdio client accepts lone `--help` and `-h`.
- **Agent-control page input (`@inflatable-cookie/longhorn`, agent-control shim).** `type` no longer throws on email, number and date inputs; it honours a cancelled `keydown`, answers `unsupported` for file inputs, and treats `contenteditable="false"` as not editable. `drag` uses the page's `DataTransfer`, and logging an unprintable value no longer throws.
- **Agent-tool dispatch (`longhorn-agent-tool-dispatch`).** Pre-cancelled calls are rejected with `Cancelled` before callback entry, without consuming call budget. Repeated refusals after the per-binding budget is exhausted share one payload-free evidence event, and `DispatchMetrics::rejections` still counts every refusal.
- **Git workspace (`longhorn-git-workspace`).** The branch distance parser reads ahead and behind counts only from Git's trailing bracketed status summary, so branch names starting with `ahead`, `behind` or `gone` no longer mask the real fields. Legacy Sync stops only on tracked, staged or conflicted work, as contract 029 states.
- **Git processes (`longhorn-git-workspace`).** Every Git failure detail goes through the caller's redactor. A bounded Git call and a clone cancellation end the child's process group before reaping. Clone standard-error reader failures are reported, and a clone destination lookup timeout keeps its timeout class. Git children are reaped if an output reader cannot start, and identity caches recover after poisoning.
- **Git credentials (`longhorn-git-workspace`).** Credential refreshes for different slots run concurrently.
- **Git remotes (`longhorn-git-workspace`).** A wrong-remote display keeps `@` in a remote URL path.
- **Tool provisioning (`longhorn-tool-provision`).** Version admission decides from the raw probe output, not the redacted, field-truncated diagnostic string. Receipts are read through one bounded reader with distinct missing, invalid and oversized outcomes. Receipt reads in rollback and health paths use the same reader.
- **Update installs (`longhorn-update-install`).** A swap that publishes the new bundle reports it as applied even if removing the displaced bundle fails; the next apply reclaims the leftover. A bundle a failed rollback retained is never reclaimed automatically.
- **Update archives (`longhorn-update`).** A signed archive that will not decompress or unpack is refused as `MalformedArtifact`, not a retryable `Failed`. Pax size overrides count against the byte quota.
- **Update progress (`@inflatable-cookie/longhorn`).** Progress publication is ordered with cancel, replacement and channel switches, and scoped ports correlate live bytes to the current prepare. Event-only ports and older hosts keep live progress during a matching-epoch prepare. They cannot distinguish queued reports from a cancelled transfer from those of its same-epoch replacement, so strict correlation for all hosts is follow-up for the next minor release.
- **Update progress (`longhorn-update`, `@inflatable-cookie/longhorn`).** A malformed progress report ends that prepare's delivery instead of throwing into the port, and the controller reports it in `status`. Preserved download progress survives a deferral, and request secrets and verified artifact bytes are redacted from debug output.
- **Update and licence controllers (`@inflatable-cookie/longhorn`).** Controllers attempt all listener cleanup and discard stale refreshes.
- **Agent-control and bridge validators (`@inflatable-cookie/longhorn`).** Agent-control matches DOM refs and label IDs literally. Bridge validators use the generated domain ID rule and report service failure codes.
- **Notifications (`@inflatable-cookie/longhorn`).** A page that resolves after a newer update, a stop or a restart is discarded. A page from a moved ledger resyncs the first page. Command listener registration and disposal survive synchronous throws, and a registration failure keeps its original error.
- **Notifications (`@inflatable-cookie/longhorn-poodle-svelte`).** The notification panel shows progress while loading older notifications and a retryable error when pagination fails. Toasts follow their current session.
- **Notifications (`@inflatable-cookie/longhorn`).** Notification mutations that settle after a stop leave the renderer empty.
- **Fork history (`longhorn-history`, `longhorn-history-tree`).** Redo and checkout of a continuation follow a parent's only child when no preference was recorded. Pruning a branch tip keeps its surviving continuation and branch reference. Checking out a different branch at a shared node commits a stationary navigation.
- **Fork history controller (`@inflatable-cookie/longhorn`).** Controller errors carry a name and message, a failed navigation sets `status` to `failed`, and a continuation load overtaken by a restart or newer revision is rejected.
- **Command keymap (`@inflatable-cookie/longhorn`).** Keymap commit and reset settle even when their own change event arrives before the reply.
- **History and history-tree (`@inflatable-cookie/longhorn`).** Malformed history, history-tree, licence and update events close the affected subscription and give the controller a failed status until restart.
- **Command controllers (`@inflatable-cookie/longhorn`).** A failing consumer command search no longer marks a valid `CommandController` load `failed`; it reports `searchFailure`.
- **Keyboard (`@inflatable-cookie/longhorn`).** Equivalent shortcut bindings and invocations are chosen by Rust's UTF-8 byte order.
- **Command keymap (`longhorn-command`).** `CommandKeymapService` preview and commit rejections emit explicit `command-keymap-*` codes. `CommandKeymapDiagnostic::from(&LoadDiagnostic)` matches every code explicitly, and `source()` exposes the underlying `longhorn_config` error.
- **Settings (`@inflatable-cookie/longhorn`).** Settings validators admit exactly the identifiers Rust admits. An identifier starting with `.`, `_`, `:` or `-` no longer fails the whole snapshot, and one with `/` or longer than 128 bytes is refused. Settings search selects a matching page and restores the prior page when cleared.
- **Settings controllers (`@inflatable-cookie/longhorn-poodle-svelte`).** Keep stopped layout projections cleared, preserve edits made during a settings save, ignore stale scope results, show one retryable error on a failed configuration read, and confirm keybinding resets.
- **Surface (`longhorn-surfaces`, `@inflatable-cookie/longhorn`).** Surface transfer aborts preserve the original rejection code and diagnostic when cleanup fails. Surface drag preparation survives option updates for the same state.
- **Display identity (`longhorn-display`).** A monitor with a different hardware UUID cannot take over a known display identity through a weaker correlation tier. Retained evidence keeps only non-conflicting strong keys. Contract 009 records the veto.
- **GPUI windowing (`longhorn-gpui-windowing`).** Apply refuses to report desired state reached while readback still has an operation or diagnostic. A fullscreen window is not persisted as a windowed placement. A retag publishes the old identity's staged placements first, and is refused if that fails.
- **Window placement (`longhorn-windowing`, `longhorn-windowing-config`).** Explicit flushes are bounded: `flush_window_placements` reports `TimedOut` when a publication outlasts the request, and new publications are refused once four are in flight. A timed-out publication may still complete, and its placements stay staged until one succeeds. Programmatic resizes that an apply makes are attributed to the apply.
- **Native content (`longhorn-native-content`).** Detach targets the observed generation and settles a failed predecessor after desired state advances. A detached generation cannot attach again. Decoded plans validate their step count, order and dependencies. Failed isolated owners stop admitting runtime events. A replacement isolated window waits for bounded teardown of its failed predecessor. Isolated-window and child-view callbacks report `ForeignIsland` for a mismatched island.
- **Native content (`longhorn-tauri-native-content-child-view`).** Tauri closes a new child when its initial hide fails. Backing surfaces release handles returned after host destruction or retain them for teardown retry.
- **Native content islands (`@inflatable-cookie/longhorn`).** The native-content client refuses a host reply that describes another island, with `NativeContentIslandCorrelationError`.
- **Native content fixtures.** A stale native-content incompatibility fixture import is repaired, and its five cases continue to check the v2 fixture.
- **PTY (`longhorn-pty`).** PTY sessions on macOS recover from transient master allocation races, while persistent failures still report the raw OS error. A completed input write succeeds when the child exits immediately after accepting it. PTY exit is not withheld by a background child that keeps writing; the post-exit drain reads at most 1 MiB.
- **Operations (`longhorn-operation`, `@inflatable-cookie/longhorn`).** Lifecycle transition edges are enforced during `OperationCatalogue::teardown`, so an illegal edge such as `Queued -> Succeeded` returns `InvalidTransition`.
- **Bindings (`longhorn-bindings`).** Stale artifact scanning uses canonical directory slugs for `surfaces` and `surface-transfer`. Drift failures point to `effigy generate:bindings`.
- **Bindings (`longhorn-bindings`) and fixtures.** The bindings generator validates every artifact path stays under its domain's `generated/` or `fixtures/` directory, and fixture decoding in renderer conformance covers the generated golden.
- **Svelte adapter (`@inflatable-cookie/longhorn-poodle-svelte`).** Teardown supersedes queued starts and releases transfer listeners when host cleanup fails. Surface drop acceptance, settings session and focus races, transfer and panel retry, and operator-facing settings states are fixed. Settings and keybinding messages use readable labels.
- **Tauri host diagnostics (`longhorn-tauri-*`, `@inflatable-cookie/longhorn-tauri`).** Tauri host failures display their diagnostic message in Longhorn panels. Domain protocols export generated host error types, and bridge domain, progress and terminal events stay in the webview that owns the session.
- **Proof tooling (`effigy`).** `verify-config-age-security.ts` validates Cargo's `--locked` refusal reason and reports the full MSRV patch version. `verify-host-protocol.ts` restricts Rust scans to `src/` and no longer swallows example permission or capability read errors.
- **Source-consumer and static gates (`effigy`).** Static gates reach files they used to skip: `fmt:rust` format-checks every Rust source under `examples/`; `check:markers` scans `.svelte`, `.mjs`, `.cjs`, `.mts` and `.cts`; `lint:ts` and `fmt:ts` cover `skills/agent-control/scripts` and the bridge topology proof sources.
- **Release gates (`effigy check:release-gates`, `check:runner-tools`).** Gates read `[release.gates]`, `[tasks].release:gates` and `[tasks].qa` as TOML. `check:runner-tools` follows each release gate through the Effigy task and the shell scripts it invokes, and fails a task form it cannot read or a task that calls itself.
- **Finder discovery (`scripts/find-instance`).** A live instance's discovery file is not unlinked. A port that is not an integer from 1 to 65535 is unreadable, not a live instance.
- **Adoption guides.** The guides use published npm packages and matching Rust Git tags, and the guide check rejects unpublished package names and mismatched release pins.

### Security

- **Dependency gate (`deny.toml`).** RUSTSEC-2026-0620 is ignored with its reason and removal condition. `age` 0.11.5 carries `curve25519-dalek` 4.1.3 through `x25519-dalek` 2.0.1 in `longhorn-config-age`. Longhorn is not exposed: x25519-dalek uses x-only multiplication, which the advisory says is unaffected, and Longhorn pins stable Rust, where the AVX-512 backend is unavailable. The removal condition is `age` on `curve25519-dalek` 5.1 or later. Accepted by Tom on 2026-11-29.
- **Licence (`longhorn-licence`).** `ActivationRequest` no longer prints its body or header values under `Debug`. Its manual `Debug` output shows the URL, the body length and the header names, so `{:?}` on a request or on `Activation::Exchange` cannot carry a licence key or account token.
- **Licence (`longhorn-licence`, `@inflatable-cookie/longhorn`).** Licence keys, credentials, OAuth callback state and authorization codes are redacted from `Debug` output.

## [0.6.0] - 2026-11-23

### Breaking
- **Tauri adapters: one authority trait per adapter (`longhorn-tauri-*`).**
  The mirroring `*Service` traits are removed: `BridgeCommandService`,
  `CommandHostService`, `ConfigOperationsCommandService`,
  `ForkHistoryHostService`, `HistoryHostService`, `LicenceHostService`,
  `NotificationHostService`, `OperationHostService`,
  `SettingsCommandService`, `UpdateHostService`, `TransferCommandService` and
  `SurfaceTransferCommandService`. Authorities are named `<Domain>HostAuthority`:
  `ConfigOperationsAuthority` becomes `ConfigOperationsHostAuthority` and
  `SettingsAuthority` becomes `SettingsHostAuthority`. `Tauri*State::new` takes
  the handler assembly directly. Migration for config: replace
  `ConfigOperationsCommandService` with `ConfigOperationsHostAuthority`
  (changing `&self` receivers to `&mut self`, or wrapping the state in
  `ConfigOperationsHandlerAssembly::new(authority)`), pass
  `Arc::new(ConfigOperationsHandlerAssembly::new(authority))` to
  `TauriConfigOperationsState::new`, and rename the `*Authority` references.
  Transfer: `PanelTransferAdapter` and `SurfaceTransferAdapter` no longer
  receive `&mut TransferCoordinator`. Create sessions in `start_*` through
  `TransferSessionRegistrar::create_session`, with
  `prepare_panel_session_source` or `prepare_surface_session_source`, and accept
  `TerminalTransferAttempt` / `TerminalTransferResolution` in `commit_*`, with
  `commit_resolved_panel_transfer` or `commit_resolved_surface_transfer`.
  `TransferHandlerError::Projection` is removed, and transfer commands return
  typed `TransferHostError` payloads instead of `String`.
  `BridgeHandlerAssembly::teardown` returns `Result<(), BridgeHostError>`
  instead of silently skipping on a poisoned mutex, so callers must handle the
  result. `TransferHandlerAssembly::project_selector` is now `pub(crate)` and
  has no public replacement.
- **Licence: product binding is required (`longhorn-licence`).** `verify`,
  `SignedFileSource::new` and `TokenRedemptionSource::new` take the expected
  product, and a mismatch returns `VerificationError::ProductMismatch`. The
  `asserted_remotely` alias is removed: use
  `VerifiedLicence::from_remote_assertion`. Contract 019 documents the binding.
- **Surface: one validator, one limits type, one config stack
  (`longhorn-surfaces`, `longhorn-surfaces-config`).**
  - `LayoutLimits` is replaced by `SurfaceLimits`, built with
    `SurfaceLimits::builder()`. `RegisteredLayoutDomain` and its sibling
    duplicates are removed; use `RegisteredSurfaceDomain`,
    `PersistedSurfaceDocument`, `SurfaceMigration`,
    `LegacySurfaceFormatMigration` and `SurfaceBackupPolicy`.
  - `validate_document`, `normalize_document`,
    `validate_normalized_document`, `validate_normalized_layout`,
    `resolve_surfaces`, `compose_surface_window_plan`,
    `SurfaceMutationEngine::new` and `RegisteredSurfaceDomain::new` bind
    `&LayoutDefinitionRegistry`.
  - `PersistedSurfaceDocument` carries `registryDigest`. Consumers with
    pre-unification digest-less Surface files, or layout files written under an
    earlier digest, bump their `DomainDescriptor` schema version, attach
    `LegacySurfaceFormatMigration::digestless` or
    `LegacySurfaceFormatMigration::with_expected_digest` (or a custom
    `SurfaceMigration`), and rewrite through
    `ConfigStore::rewrite_migrated_domain` after a pre-migration safety backup.
  - `debounced_layout_presentation` binds presentation debounce lanes to their
    `RegisteredSurfaceDomain`'s registry. It replaces
    `LayoutPresentationStrategy::new`.
  - `publish_surface_mutation` and `commit_surface_transfer` drop their
    per-call registry argument. `admit_panel_session` and
    `commit_panel_transfer` take `&RegisteredSurfaceDomain<M>`.
  - `PanelInstancePolicy::OnePerContainer` is renamed
    `PanelInstancePolicy::OnePerSurface` (`"one_per_surface"` on the wire)
    across Rust, the generated TypeScript bindings and
    `@inflatable-cookie/longhorn-poodle-svelte`.
  - Behaviour changes that callers see: `CloseSurface` removes the closed
    Surface's regions, sizing slots and placed panel instances in the same
    commit; `DuplicateSurface` preserves `SurfacePresentation`; the
    `MoveSurface` active-Surface fallback uses the primary-member index.
- **History, operation and notification kernels.**
  `ForkHistory::record_applied` derives encoded weight from `HistoryPolicy`:
  `ForkRecord` drops `encoded_weight`, and `ForkHistoryError::Policy` is new.
  `ForkLoadError` splits `PayloadMigration` from `Payload`.
  `NotificationLedger::dismiss` takes `NotificationDismiss`, and
  `NotificationPublishOutcome::AlreadyPublished` carries `notification_id` and
  `record: Option<NotificationRecord>`. `observe_terminal_operation` and
  `observe_terminal_receipt` accept `OperationTerminalEvidence`.
  `OperationCatalogue::request_cancellation` moves queued work to `Cancelling`
  for executor dispatch unless `QueuedCancellationConfirmation::ConfirmedUnstarted`
  is supplied.
- **Update native content (`longhorn-update`).** `PreparedTransfer::new`
  allocates a transfer identity and is no longer callable in a `const` context;
  call it at runtime. `StagedArtifact::new` takes the channel and the verified
  artifact, and derives its version from the artifact. Apply commands require
  the observed staged digest.
- **PTY `Failure` (`longhorn-pty`).** OS-backed `Failure` variants are now struct
  variants carrying `raw_os_error`. Match the struct form, or read the code
  through `Failure::raw_os_error()`.
- **Core bridge command bindings.** Plain host services are no longer `Copy`,
  `Clone` or comparable; each issues a unique request ID. Share a service by
  reference or behind an `Arc`. Command revision and registry generation
  advances, and bridge stream sequence advances, return a typed overflow error
  that callers must handle. Shared core revisions and counters reject values
  outside JavaScript's safe-integer range.
- **Transfer and surface transfer (`longhorn-transfer`,
  `longhorn-surface-transfer`).** `TransferClientSnapshot` removes the always-`None`
  `current_lease_generation` field; use `TransferCoordinator::current_lease_generation`.
  `DropZone` and `ClientDropZone` derive `accepted_capability()` from
  `target.capability()` and no longer store a duplicate field. `TransferAbort`
  gains `layout_code` and getters, including `retryable()`, on both
  `TransferAbort` and `SurfaceTransferAbort`. Code that builds either struct
  literally must supply the new field.
- **Git staging (`longhorn-git-workspace`).** `remove_owned_staging` is removed,
  and `create_owned_staging` returns an `OwnedStaging` handle instead of a
  `PathBuf`. Hold the handle and pass `staging.path()` where the staging path
  was passed, then call `staging.remove()` where `remove_owned_staging(&staging)`
  was called. `OwnedStaging::remove` returns the operating system's error
  instead of dropping it. Contract 029 matches.
- **Git credentials (`longhorn-git-workspace`).** `credential_bridge_configured`
  is removed; use `credential.is_some()`. Apps that apply `env_vars()` to their
  own Git commands must clear configured credential helpers in their isolation
  block. Corrupt, unsupported and legacy plain-text grants need a new GitHub
  sign-in.
- **Settings.** Settings loads and scope connections
  require the requesting page ID; request IDs provide correlation only. Command
  and config operations registration takes consumer-supplied labels, keywords
  and order.
- **Shared windowing (`longhorn-windowing`).**
  `execute_tauri_window_apply_in_place` replaces the removed Tauri dispatch and
  owning apply APIs. Import shared clocks, close handlers, capture records and
  flush ports from `longhorn-windowing`. The Tauri lifecycle services and default
  capture constructors no longer take a mapper; explicit capture and readback
  mapper constructors validate host support. Custom capture backends return
  `TauriWindowCaptureError`. GPUI user-close handlers take `&self`.
- **Agent-control discovery (`longhorn-agent-control`).** `DiscoveryRecord::is_stale`
  and `HOST_SELECTION_ENTRY` are removed; the release names no replacement.
  `DispatchMetrics::mutation_replays`, which was hard-coded to zero, is removed.
- **Desktop support installs (`longhorn-tool-provision`, `longhorn-config`).**
  `CommandRunner` is a struct built with `CommandRunner::default()` or
  `CommandRunner::with_timeout`, and the `From<RunnerError>` conversion into
  `InstallError` is removed. `InstallError` and `InstallFault` report their cause
  through `Error::source`. `encode_locator` returns a `Result` and refuses a
  non-UTF-8 explicit root; `locator_matches` returns the new
  `StorageLocatorError`, which `longhorn-config` maps.
- **Config correctness (`longhorn-config`, `longhorn-tauri-config`).**
  `ConfigStore::load` is strictly read-only: a terminal restore journal now
  needs an explicit `recover_restore`, a coordinated load-set, or a mutation.
  `RecheckCurrent` is distinct from `CaptureRollback` for stale restore targets.
  `StorageTransitionAction::Conflict` is new. `AgeInspectionOutcome::ProviderFailed`
  and `AgeReencryptionError::SourceProviderFailed` separate provider failures
  from `Locked`. `TauriDirectorySnapshot::Linux.runtime_dir` is
  `Option<PathBuf>`. The unused `longhorn-tauri-config` `ports` traits and
  `RestoreUnlockState` are removed.
- **Support log (`longhorn-support-log`).** `LogStats` gains
  `repair_required: bool`, which latches and defaults to `false`. Code that builds
  or exhaustively destructures `LogStats` must handle the field. Contract 025
  matches.
- **Settings search (`@inflatable-cookie/longhorn`, Svelte).**
  `searchSettingsRegistry` takes a third `services: SettingsSearchHostServices`
  argument, and `SettingsSession` requires `searchHostServices` in its options.
  Each Svelte consumer passes a `foldCase` that follows its host's locale; there
  is no default. Rust callers are unchanged.
- **SQLite engine: rusqlite 0.40.2 to 0.41.0.** libsqlite3-sys moves 0.38.2 to 0.39.0, which clears RUSTSEC-2026-0459 (SQLite CVE-2026-119375). `bundled` and `backup` stay on. rusqlite is a dev-dependency of `longhorn-config`, so no shipped Longhorn code or Rust signature changes; consumers see the move only through the lock. A consumer that depends on rusqlite 0.40.x itself must move to 0.41.x in the same update, because libsqlite3-sys declares `links = "sqlite3"` and cargo resolves one copy per graph. Tom's decision 28232532 (2026-11-23) takes this as a Breaking change.

### Added
- **`longhorn-git-workspace`: exact worktree identity.**
  `Git::worktree_identity(&self, root: &Path) -> Result<WorktreeIdentity, GitFailure>`
  reads the worktree and repository identity without redaction: canonical root,
  canonical `--git-common-dir`, Unix device and inode metadata, the exact branch
  short name (or `None` when detached), and the full `HEAD` object ID. It
  compares with `same_repository` and `same_worktree`, and `Debug` formatting
  is opaque. `WorktreeIdentity` and `FilesystemIdentity` are new public types.
  The worktree root and Git common directory are read as exact bytes: the
  runner drops only Git's single trailing record terminator (one `\n`) and
  builds the path with no trim and no lossy decode (`OsStr::from_bytes` on
  Unix). Sibling repositories such as `repository` and `repository ` (or a
  non-UTF-8 name and its lossy twin) therefore no longer resolve to one identity.
  The `HEAD` object ID and the `symbolic-ref` branch keep their existing handling.

### Changed
- **Toolchain and MSRV.** The workspace pins Rust 1.100.0. The declared MSRV is
  1.97.1, including the release floor and compatibility guidance.
- **Effigy.** `[bootstrap].setup` uses the plain selector string
  `"bootstrap:deps"`, which is Effigy v0.15 strict manifest syntax.
- **Tauri adapters (`longhorn-tauri-*`).** Sync `#[tauri::command]` handlers in
  `longhorn-tauri-bridge`, `longhorn-tauri-history`,
  `longhorn-tauri-history-tree`, `longhorn-tauri-licence`,
  `longhorn-tauri-notifications`, `longhorn-tauri-operation`,
  `longhorn-tauri-transfer` and `longhorn-tauri-update` run off the main thread
  through `tauri::async_runtime::spawn_blocking`. Poisoned mutexes and
  `spawn_blocking` join failures report `retryable: false` across the adapters,
  and `longhorn-core::MemoryCredentialStore` returns
  `CredentialError::Unavailable` on poison instead of recovering with
  `into_inner`. `longhorn-tauri-bridge` adds `bridge_plugin`, which installs
  `TauriBridgeState` and wires window-destroyed teardown by default, and
  collapses the duplicate `authorize_*` helpers. `longhorn-tauri-settings`
  accepts an optional `ConsumerSettingsTransactionAuthority` through
  `SettingsHandlerAssembly::with_transaction_authority` and
  `SettingsHostAuthority::authorize_transaction`. `longhorn-tauri-notifications`
  scopes command-triggered change hints to the invoking `WebviewWindow`
  (`window.emit`) rather than the whole app. `longhorn-tauri-transfer` drops its
  shadow client map for `TransferCoordinator::current_client` and releases the
  coordinator mutex before calling the panel and Surface transfer adapters.
- **Tauri and GPUI windowing.** Ordered window apply, dependency skips,
  convergence readback and lifecycle ports are shared. A native window whose
  admission fails is discarded or tracked for cleanup retry. GPUI close flushes
  pending captures, and shutdown receipts expose per-window failures. Tauri
  capture and event translation use the platform desktop mapper. Restore keeps
  the saved home through fallback, and the config sink serialises overlapping
  flushes.
- **Settings registry replacement (`longhorn-poodle-svelte`).** One settings
  registry replacement installs at a time, and each turn installs the newest
  queued generation. A replacement turn belongs to the session that started it.
  The update centre and compact status share the check, stage-or-apply and
  "not now" commands with the sampled projection.
- **History, operation and notification kernels.** `ForkHistory` fork pruning
  and branch-page projection are bounded without full-lineage materialisation.
  `NotificationLedger::publish_once` remembers producer tokens across dismissal
  and pruning in a bounded FIFO ring of up to 4,096 distinct tokens. A no-op
  `change_retention` preserves the revision. Terminal events stay observable
  under zero terminal retention, through post-commit `operation()` accessors on
  receipts and `OperationTeardownOutcome::Completed`. `retry_of` no longer
  requires the source operation to remain retained.
- **Agent-control tool dispatch.** `listen` tracks a per-document epoch across
  page reloads, so events starting at seq 1 are not dropped by a stale cursor.
  It records a full-document load as a `navigation` event at seq 1 and keeps the
  64-event ring. Selection updates go over a `watch` channel without resetting
  the 50 ms page-event poll interval or its 2 s per-eval bound.
  `wait_for` timeouts are bounded
  (`MAX_WAIT_TIMEOUT_MS = 300_000`, advertised in the MCP schema). Selection
  tombstones are bounded at 300 s and 256 entries. Discovery refuses to write
  tokens when `0o600` permissions cannot be enforced. `RecordingDispatcher`
  wakes idle callbacks at their deadline through a pure-`std` timer reactor,
  holds `max_outstanding_calls` occupancy until the callback future finishes or
  drops, and handles unrepresentable durations through `Instant::checked_add`.
  The agent-control shim bundle is regenerated for these source changes.
- **Update installs (`longhorn-update-install`).** Native installs stage per
  target and clean up only the current attempt's files. Unix directory locks
  protect live workspaces from updates to ancestor bundles, and serialise updates
  that share a parent, including privileged replacements. Platforms without
  these locks refuse native bundle replacement. Install targets inside the
  reserved workspace namespace are refused. If publishing and rollback both
  fail, the error reports both faults and the preserved bundle's path. The next
  apply verifies the backup's filesystem identity before restoring it.
  Unverified and legacy backups remain available for manual recovery.
- **Update native content.** Snapshots report `notChecked` before a channel
  check. Superseded or cancelled transfers cannot stage bytes. Tauri emits change
  hints for checks, channel selection and deferrals. Bundle installation rejects
  extra archive roots and uses the executable's location to corroborate package
  provenance. Child-view sources require HTTPS or loopback HTTP. Isolated-window
  requests refused at capacity can retry with the same ID. Replay history and
  teardown reports are bounded. Generation gates return the admitted attachment,
  and equal generations compare successfully.
- **Desktop support installs (`longhorn-tool-provision`).** Managed-tool installs
  publish a raw asset named like its binary. Probes and login-shell runs get no
  standard input and stop after 30 seconds by default. Release listings are read
  to 4 MiB, and a zip's declared entry count is refused before its directory is
  parsed. The install swap renames the verified candidate into place. Tool,
  binary and PATH lookup names follow the managed-name rule (ASCII letters,
  digits, `.`, `_`, `-`, `+`, no leading dot). Browser URL error indices are
  offsets into the whole URL for `http://` and `https://`, and a backslash ends
  the host for `https` as it does for loopback, so a backslash cannot hide
  credentials from the `@` rule. The browser callback survives a
  closed tab after a valid redirect. The real-keychain credential tests run only
  with the `real-keychain-tests` feature. `longhorn_support_log::single_line` is
  public, and the diagnostics bundle uses it.
- **Transfer snapshots.**
  Snapshots probe windows independently and issue epochs without retaining
  destroyed window IDs. Client-change hints are ordered per webview, and each
  renderer subscribes to its own webview.
- **Windowing scheduler.** Lifecycle wake queues stay
  bounded during rescheduling.
- **Bindings (`longhorn-bindings`).** Generated tagged-union output and its
  fixtures cover nested tagged unions.
- **Repository checks and tooling.**
  - `scripts/rust-command.sh` is executable and has direct-invocation tests.
    `proof:artifacts` runs `check:bun-deps` before starting proofs and keeps
    failing member stdout. `fmt:rust` checks prototype workspaces and staged
    example crates through `scripts/fmt-rust.ts`. `check:prototypes` runs
    Clippy with `--all-targets --locked -- -D warnings`. `scripts/msrv.ts` reads
    `[workspace.package].rust-version` as TOML.
  - `qa:docs:changelog` parses a staged minimal copy, so checkout release
    journals do not affect it. The `longhorn-docs` QA group covers
    `changelog.d` fragments, so docs-touching tasks no longer hit
    `needs_planner` on a fragment scope token. Stale `doctor`, greenfield and
    MSRV knowledge facts are updated.
  - Consolidated runner-tool checks and shared proof helpers across artifact
    verifiers. `effigy proof:guide-corpus` runs the guide proof. Bridge
    neutrality markers match whole words.
  - Local private-output Rust routes take their default scratch root from
    Oxide's registered removable build pool (`oxide pool describe --json`).
    `OXIDE_TASK_SCRATCH_ROOT` still wins, and a missing pool or root fails
    closed, naming that variable. The internal-drive refusal is judged by volume,
    not `TMPDIR`. `scripts/external-scratch.sh` runs the same TypeScript rule.
    `scripts/private-cargo.sh --build-dir` and the `buildDir` option of
    `privateCargoCommand` are removed. Build scratch allocation is hardened
    against redirected bases, and Rust lint coverage is widened.
  - TypeScript and Svelte selectors install missing Bun dependencies with the
    frozen lockfile and verify the required markers before continuing. Papercut
    8ae3913b is closed.
  - TypeScript and Svelte QA check strict package and script types, Svelte
    warnings, type-aware lint, formatting and unused code. The published adapter
    has no wildcard Svelte declaration. Rust QA adds a local unused-dependency
    check, and the release flow checks dependency licences, sources and bans
    alongside advisories.
  - `docs/reference/held-surface.md` records every public item a quality pass
    kept, in a checked `Assessed And Retained` table. The `held-surface` gate
    fails when a listed item disappears without its row being removed.
    `AGENTS.md` records that having no callers is not grounds for removal.

### Fixed
- **Licence (`longhorn-licence`).** Check-only symbols (`*~$=U`) are rejected in
  the key body. A `TrustBasis::RemoteAssertion` with no `lease_until` reports
  `Usability::LeaseLapsed`. `TokenRedemptionSource::renew` and `release` return
  `ActivationError::MissingActivationId` when `activation_id` is absent or
  empty. `constant_time_eq` aligns with `longhorn-agent-control`. Contract 019
  documents product binding, no-lease remote assertions and the consumer-integrated
  Contract 018 update-window boundary.
- **Config (`longhorn-config`).** Backup archive inspection enforces real
  inflated-byte and ratio bounds. First writes sync every created ancestor
  directory. Domain-file reads are bounded. `SourceRetained` storage-transition
  recovery cleans partial ordinary target copies.
- **Settings (`longhorn-settings`).** Rust enforces readable scopes and reset
  authorisation. Seal checks that pages can read the scopes of their writable
  units. Config refusals stay typed, revision exhaustion is checked before
  publication, and Rust and TypeScript reject contradictory snapshots. Settings
  scope connections record accepted snapshots after acceptance, not inside the
  predicate. Settings shell apply, guard and reset failures show on the page.
  Config pages show a restore refusal's detail, not its protocol code, with
  archive timestamps localised.
- **Agent-control.** `set_file_input` validation streams without allocating
  decoded buffers, runs once on the MCP-to-Tauri path, and maps to
  `ToolError::InvalidArgument`. Individual `poll_until` checks are bounded.
  Selection expiry runs through one shared-clock sweep with atomic outcome
  delivery. Cancelled and shutdown waits map to `ToolError::CancelledSelection`.
  The stdio carrier disables HTTP proxies and keeps `InstanceToken`'s
  `SecretString` posture.
- **PTY (`longhorn-pty`).** Every OS-backed `Failure` carries `raw_os_error`, and
  `Failure::raw_os_error()` reads it; `Display` shows `(os error <code>)`. `CLOEXEC`
  is set atomically on slave opens, descriptor duplications and master opens on
  Linux, FreeBSD, macOS and illumos. An output reader blocked on a full queue
  wakes when `close()` runs, including after the child has exited, so descriptors
  are released even if the consumer stops reading. Contract 028 matches.
- **Transfer (`longhorn-transfer`, `longhorn-surface-transfer`).** Underlying
  `TransferErrorCode` rejections promote, and `TransferAbort::from_panel`
  preserves `layout_code`. Expired leases are reclaimed before `maximum_leases`
  capacity is enforced. Empty-display target windows are validated against
  `allowed_target_windows` in `SurfaceTransferPolicy::new`. Non-test panics in ID
  conversions, session consumption and post-commit Surface checks become total
  conversions and `HostReconciliationRequired`. `map_mutation_error` matches
  `LayoutMutationRejectionCode` and `SurfaceMutationRejectionCode` exhaustively.
  Host-binding indexing and registered Surface document loading are shared.
  Contract 011 matches.
- **Transport and subscriptions (`@inflatable-cookie/longhorn`,
  `longhorn-poodle-svelte`).** A throwing consumer callback in
  `listenTauriBridgeJob` no longer ends the job or reports a malformed event. A
  malformed progress event during terminal registration releases the terminal
  listener. Renderer subscriptions stay active when a consumer callback throws.
  Malformed events are reported separately. Teardown releases every job listener,
  and a failed port operation keeps its original rejection. Native-content
  connections share the snapshot connection lifecycle: an invalid request no
  longer leaks its pending slot, and `dispose()` finishes cleanup before it rejects
  with an unlisten failure. A start failure, already in `failures()`, still does
  not reject `dispose()`. Shared `CheckedSnapshotConnection` gains `offer()`.
- **Svelte.** The operation panel closes its cancel dialog when the request fails,
  and the failure shows on the page. Window drag ignores tab, link, menu-item,
  label, summary and editable targets. A rejected settings rail navigation takes
  the shell's action-failure path. The failure callout sits above the page region,
  so it survives a session failure, and focus moves only after the route commits.
- **Support log (`longhorn-support-log`).** A failed append truncates the live
  file to its pre-append length, so a later line cannot join a partial JSON
  record. If truncation fails too, the log latches `repair_required` in
  `stats()` until the operator repairs the file. Contract 025 whole-line
  promise holds.
- **Deadlines and loopback limits.** Unrepresentable browser and process
  deadlines are rejected before waiting or spawning. The loopback request-head
  limit is enforced before its terminator is parsed.
- **Bindings (`longhorn-bindings`).** Tagged-union arms are scanned in one
  depth- and string-literal-aware pass, so quoted delimiters and nested tagged
  unions are no longer mistaken for outer tags.
- **Core bridge.** Bridge reconnect and negotiation apply state only after a valid
  receipt is prepared. A forbidden reconnect reports `retryForbidden`. Keymap
  loads reuse compiled state and expose stable unavailable and validation codes.
  Bridge and command host errors have generated TypeScript bindings. Restore
  identity labels have shared Rust and TypeScript parity coverage.
- **Shared windowing scheduler.** Accepted wakes are preserved when timer startup
  fails.
- **Git workspace device flow (`longhorn-git-workspace`).** A `slow_down` answer
  only lengthens the poll interval: the server's suggestion is adopted when it is
  longer than the interval in force, and the 5 s step applies otherwise, so a
  shorter suggestion can no longer shorten the wait.
- **Tauri operation adapter (`longhorn-tauri-operation`).** A poisoned executor
  derives its dispatch code from
  `OperationHostErrorCode::ExecutorStateUnavailable::as_str()` with
  `retryable: false`, instead of a string literal with `retryable: true`.
- **Settings search (`@inflatable-cookie/longhorn`,
  `longhorn-poodle-svelte`).** Case folding follows the host on both routes. The
  Svelte route lowercased with a fixed en-US policy, so Turkish dotted and
  dotless `i` could disagree with Rust.

### Security
- **Git workspace credentials (`longhorn-git-workspace`).** Credentials stay
  scoped to the resolved HTTPS destination. Git skips ambient credential helpers
  even when the app supplies no credential. Askpass credentials own their helper.
  The migration steps are under Breaking.
- **Clear RustSec advisories in the lock (RUSTSEC-2026-0457, -0459, -0461, -0462, -0486, -0592, -0594).** `rmcp` moves to 3.9.0, `cookie` to 0.18.3, `rustix` to 1.1.6, `url` to 2.5.9, and `libsqlite3-sys` to 0.39.0 through rusqlite 0.41.0 (see the Breaking entry above). The chrono unmaintained advisory (RUSTSEC-2026-0543) is allowed in `deny.toml` because no safe upgrade exists. The evidence below records the exact lock resolution.

- **Dependency resolution evidence.** The 0.6.0 advisory update is a bounded lock change. Tom approved it on
  2026-11-23 in the T3 planning thread ("Approve"): targeted updates of rmcp,
  cookie, rustix, url and libsqlite3-sys, plus a documented chrono allowance, to
  clear the RustSec advisories that block the release gate. Operator decision
  28232532 (2026-11-23, option A) takes the libsqlite3-sys move through a rusqlite
  0.41 raise, recorded as a Breaking change.

  Root `Cargo.lock`: eight package versions moved. cookie 0.18.2 → 0.18.3
  (RUSTSEC-2026-0594); form_urlencoded 1.2.2 → 1.2.3 (url 2.5.9's dependency);
  libsqlite3-sys 0.38.2 → 0.39.0 (RUSTSEC-2026-0459), the lowest release the 0.41
  line accepts; rmcp 3.4.1 → 3.9.0 (RUSTSEC-2026-0457, -0461, -0462; 3.9.0 is the
  lowest release that clears all three); rmcp-macros 3.4.1 → 3.9.0 (rmcp 3.9.0
  requires `^3.9.0`); rusqlite 0.40.2 → 0.41.0 (manifest requirement, with
  `bundled` and `backup` kept); rustix 1.1.5 → 1.1.6 (RUSTSEC-2026-0486); url
  2.5.8 → 2.5.9 (RUSTSEC-2026-0592). No package is added or removed. The only
  dependency edges that change are rmcp 3.9.0's new edges to `libc` and `sha2`
  0.11.0, both already locked. rustix 1.1.6 keeps its base `windows-sys` 0.52.0
  edge, which its requirement still accepts.

  Prototype locks. agent-control moves cookie, form_urlencoded, rmcp, rmcp-macros
  and url the same way, and adds block-buffer 0.12.1, const-oid 0.10.3,
  crypto-common 0.2.2, digest 0.11.3, hybrid-array 0.4.15 and sha2 0.11.1 (rmcp
  3.9.0 requires `sha2 ^0.11`). Its rmcp edge gains `libc` and `sha2 0.11.1`. The
  digest, sha2, tauri-codegen and wry edges change only by version qualifier,
  because two versions of each now coexist. gpui-composition and gpui-windowing
  move form_urlencoded, rustix and url. They also drop the `longhorn-licence` →
  `longhorn-core` edge: the base lock predates that crate's current manifest, and
  `--locked` refused it. This is a Longhorn path edge, not third-party movement.
  native-content-backing-surface, native-content-child-webview and
  native-content-isolated-window move cookie, form_urlencoded and url, with no
  edge change.

  The targeted updates also re-derived unrelated `windows-sys`, `getrandom` and
  `syn` edges. Each was reverted to its base edge, so none appears in this diff.

  The chrono allowance is RUSTSEC-2026-0543 (chrono 0.4.45, unmaintained, all
  versions affected). chrono is reached through rmcp 3.9.0 and schemars 1.2.2
  under longhorn-agent-control, and no safe upgrade exists. Follow-up: prefer
  jiff or time once rmcp and schemars move off chrono upstream.

  rusqlite is a dev-dependency of `longhorn-config` only, so the bundled engine
  serves the test suites and ships in no Longhorn runtime code. rusqlite 0.41
  can no longer infer the `backup` progress callback's type from `None`, so two
  test call sites (`transition_sqlite.rs` in the storage_layout tests and
  `support.rs` in the domain_store backup tests) name it. No Longhorn source
  changed. The frozen native-snapshot, grouped-restore, WAL and storage-transition
  suites pass on 0.41.0: `cargo test -p longhorn-config --locked` runs 149 tests
  with none failing, including 4 snapshot, 12 grouped-restore, 5 WAL and 16
  storage-transition cases. A consumer that depends on rusqlite 0.40.x directly
  must move to 0.41.x as well, because libsqlite3-sys declares
  `links = "sqlite3"` and cargo resolves one copy.

- **Publication evidence.** Tom authorized one release tag cut from `main` after longhorn#128 (relayed by
  the Nucleus planner, 2026-11-23), then chose v0.6.0 over a patch because
  `main` carries public-API breaks. He approved the bounded dependency update,
  including rusqlite 0.41 (operator decision `28232532`).

  The annotated `v0.6.0` tag (tag object
  `62c1186c956cceb9739bdfe067e5c6d78abd86f2`) dereferences to exact commit
  `a4c2a9f146d024631db0b0ee7e7cd91cdbbd88c4`. That commit qualified with all
  jobs green in [CI run 45300067522](https://github.com/inflatable-cookie/longhorn/actions/runs/45300067522),
  the [release dry run 45300071256](https://github.com/inflatable-cookie/longhorn/actions/runs/45300071256)
  (full QA, gates, and pack-and-verify), a passing local `effigy ci:rehearse`,
  and all seven gates certified by `effigy release status --check-gates`.

  The [tagged release workflow run 45351234438](https://github.com/inflatable-cookie/longhorn/actions/runs/45351234438)
  published all three npm packages at 0.6.0 with signed provenance. For each
  package, registry `dist.integrity` matches the workflow's packed artifact
  byte for byte:

  - `@inflatable-cookie/longhorn` — `sha512-2Fv3comkbKXBv+0Er9dAOgLMEsbXXvG0b/v+BqgoHkm085ia+aRDdIbQ9xwBYcuH2ecgjpH64x8yf5ZniagegQ==`
  - `@inflatable-cookie/longhorn-tauri` — `sha512-u9UYReBBukKwgag7SAKp+7ROzx/zRA7PU0+JjpPo7B5NR0JY9olqNLbcxVNmwpJiT8tCbzxuYvAKjcliopTHNg==`
  - `@inflatable-cookie/longhorn-poodle-svelte` — `sha512-v3xP7wbr6bu4RlzoX0Ksc03wRBC6Rii9fZMACQpRj6zjg3GPeYnhCdaibvCffBc1pc4JispVf2iUlZMu/ocgug==`

  Both adapters peer on `@inflatable-cookie/longhorn` at exactly 0.6.0. The
  `#133` source-consumer scratch fragment merged after the release bump had
  folded the fragments, so its code is in the tag but its note is deferred to
  0.6.1. The fragment remains in place.

## [0.5.0] - 2026-11-02

### Breaking
- **`longhorn-tauri-native-content-child-view`: `ChildViewSpec::new` takes a
  `ChildViewSource` instead of a bare `Url`, and `source()` returns the typed
  carrier.** Remote callers migrate the one constructor argument:
  `ChildViewSource::external(url)` keeps the historical behavior exactly —
  HTTP and HTTPS with a host, re-checked at construction, every other scheme
  still refused with `ChildViewError::InvalidContentSource` — and
  `ChildViewSource::bundled(path)` names a bundled local document (next
  entry). New public types `ChildViewSource` and `BundledLocalDocument`; new
  `ChildViewError::InvalidBundledContentSource` (wire code
  `child:invalid-bundled-source`). This is the release's one coordinated
  pre-1.0 source break; contract 017 owns the carrier and its guarantees.

### Added
- **`longhorn-tauri-native-content-child-view`: a bounded bundled local
  document source.** `ChildViewSource::bundled` carries one validated relative
  path inside the application bundle: at most 512 UTF-8 bytes of ASCII
  alphanumerics plus `-`, `_`, `.`, `/`, with no absolute, empty, `.` or `..`
  component, no backslash, and no URL syntax, so the path can neither escape
  the bundled asset root nor inject a scheme. At attach the runtime maps it to
  the application's own asset protocol (Tauri `WebviewUrl::App`): no local
  server, no arbitrary filesystem URL, and no other scheme ever enters the
  adapter. The concrete app-scheme URL is Tauri-owned, observable through
  `ChildViewAdapter::current_url`, and never promised by name. The host
  application keeps bundled-document identity, path authority, CSP, capability
  scope, and injected-script policy; a bundled child deliberately shares the
  app's local capability scope, remote capabilities stay excluded unless the
  consumer grants them, and the consumer navigation policy remains the sole
  admission path for every navigation, including the initial document's
  origin. Evidence: `proof:native-content:local` runs a real macOS WKWebView
  from a staged product-free consumer through the public API, proving observed
  asset-protocol source identity, scoped IPC with an initialization-script
  nonce round-trip through exactly one permitted command, an unpermitted
  command denied by capability scope, the page's explicit CSP, denied popup
  and navigation escapes with the adapter-typed denial, and truthful detach,
  post-detach, and idempotent-teardown receipts. Limits: Windows and Linux
  are unproved, hosts without a GUI session cannot run the proof, and the
  evidence carries no signed-product or data-store isolation claim beyond the
  app-owned policy.

### Changed
- **Local Cargo routes run through Oxide.** `scripts/rust-command.sh` is the
  one switch point: locally every ordinary Cargo command runs as `oxide` (or
  `oxide exec` for a leased tool) and build output stays on Oxide-managed
  roots, with private directories refused on the internal drive, the account
  home, and volume roots; with `GITHUB_ACTIONS=true` the same routes keep
  plain Cargo, so hosted CI is unchanged. The published crates and packages
  are unchanged.

### Security
- **Move the pinned `age` line from 0.12.1 to 0.11.5 (RUSTSEC-2026-0387).**
  crypto-bigint 0.5.5, reached only through age 0.12.1's mandatory
  hpke → p256 → elliptic-curve path (present even with
  `default-features = false`), has constant-time execution issues patched
  only in crypto-bigint ≥ 0.7.6, and no published 0.12.x release drops the
  path. age 0.11.5 carries no mandatory p256 or hpke dependency at all, and
  `longhorn-config-age` uses only the X25519 and scrypt recipients both
  lines implement, so the public API is unchanged. The compatibility
  contract is the age v1 file format (contract 004), not a crate line:
  retained ciphertext captured through the public API on 0.12.1 — the line
  0.4.3 shipped — still restores (fixtures/config-age-compat;
  `test:config-age:security` decrypts, inspects, rotates and retains it for
  the X25519 recipient and human passphrase envelopes, wrong keys stay
  `Locked`, tampering still reports `Corrupt`). `check:config-age:security`
  proves a public Git-dependency consumer at the exact tree resolves age
  0.11.5 with no vulnerable chain and compiles, that a consumer lock
  resolved on the old line is refused under `--locked` and one re-lock lands
  clean, and the release advisories gate runs green with no new `deny.toml`
  allowance. The lock delta removes twenty packages (the whole hpke chain,
  including crypto-bigint, ml-kem and sha3) and moves only age, age-core,
  bech32, nom and the i18n-embed/fluent line age 0.11 requires; no prototype
  lock carries age, so no prototype lock moves. The downgrade first resolved
  i18n-embed-fl 0.9.4, whose proc-macro-error2 dependency is unmaintained
  with no patched release (RUSTSEC-2026-0173); rather than adding an
  allowance, the lock pins i18n-embed-fl 0.9.1, the newest `^0.9` release
  that still uses the proc-macro-error 1.0.4 the existing RUSTSEC-2024-0370
  allowance already covers through the gtk build chain, so the advisories
  gate is green with no new ignore.

- **Dependency resolution evidence.** `age` moves from 0.12.1 to 0.11.5 for RUSTSEC-2026-0387 (crypto-bigint
  constant-time execution issues; patched only in >= 0.7.6, outside the 0.5
  line age 0.12 reaches). The repair is a manifest requirement change, not a
  lock-only bump: age 0.12.x carries a mandatory hpke → p256 →
  elliptic-curve → crypto-bigint path in every `default-features = false`
  build and no published 0.12.x release drops it, while age 0.11.x has no
  mandatory p256/hpke dependency at all. `longhorn-config-age` uses only the
  X25519 and scrypt recipients both lines implement, so no source change was
  needed; the compatibility contract is the age v1 file format (contract
  004), and retained ciphertext captured through the public API on 0.12.1 —
  the line 0.4.3 shipped — is frozen in `fixtures/config-age-compat` and
  restores under 0.11.5 (`test:config-age:security`). The targeted
  `cargo update -p age --precise 0.11.5` moved: age 0.12.1 → 0.11.5,
  age-core 0.12.0 → 0.11.0, bech32 0.11.1 → 0.9.1, fluent 0.17.0 → 0.16.1,
  fluent-bundle 0.16.0 → 0.15.3, fluent-syntax 0.12.0 → 0.11.1,
  i18n-embed 0.16.0 → 0.15.4, i18n-embed-fl 0.10.1 → 0.9.4, nom 8.0.0 →
  7.1.3; removed twenty packages (aes-gcm, base16ct, crypto-bigint, ctr, der,
  elliptic-curve, ff, ghash, group, hpke, keccak, kem, ml-kem, p256, polyval,
  primeorder, proc-macro-error-attr3, proc-macro-error3, sec1, sha3) and
  added three leaves of the moved lines (minimal-lexical,
  proc-macro-error-attr2, proc-macro-error2). No unrelated edge moved — in
  particular none of the pre-existing `windows-sys`/`syn` qualifier edges.
  No prototype lock carries age, so no prototype lock moves.

  The advisories gate then failed on a new error the downgrade exposed:
  i18n-embed-fl 0.9.4 — the newest release satisfying age 0.11.5's `0.9`
  requirement — depends on `proc-macro-error2`, unmaintained with no patched
  release (RUSTSEC-2026-0173). The repair does not add an allowance for it;
  it pins i18n-embed-fl to 0.9.1, the newest `^0.9` release that still uses
  the original `proc-macro-error` 1.0.4 already locked through the
  glib/gtk build chain and already covered by the existing RUSTSEC-2024-0370
  allowance. That second targeted update (`cargo update -p i18n-embed-fl
  --precise 0.9.1`) moves only i18n-embed-fl 0.9.4 → 0.9.1, removes
  proc-macro-error2 and proc-macro-error-attr2, and adds dashmap 6.2.1 and
  hashbrown 0.14.5 (i18n-embed-fl 0.9.1's own leaves; hashbrown joins three
  pre-existing copies under `multiple-versions = "warn"`). `basic-toml`
  stays reachable through `i18n-config`, so the RUSTSEC-2026-0374 allowance
  keeps matching. The gate runs green with no new advisory ignore, no
  removed gate, and no manifest change beyond the age line. The
  `rustc-hash` 1.1.0 and `self_cell` 0.10.3 duplicate copies the moved fluent
  line adds sit under the existing `multiple-versions = "warn"` posture; no
  new `deny.toml` allowance. The workspace `rust-version` 1.97.1 floor is
  preserved (age 0.11.5 declares 1.65). Consumers taking the crates by git
  get the repaired requirement from the manifest, so their own fresh
  resolution lands on 0.11.x with no vulnerable chain; a consumer lock
  resolved against the old line is refused under `--locked` and re-locks
  clean (`check:config-age:security` proves both). A consumer that pins its
  own separate age 0.12.x direct dependency keeps that copy as a
  semver-incompatible duplicate for its own use — no manifest requirement
  can prevent that, and Longhorn's guarantee covers the resolution it
  participates in.

  Both repairs touch only Longhorn's own locks. The Rust crates are
  `publish = false` and consumers take them by git tag, so the tag carries
  the requirement, not the
  resolution: a consumer's own `Cargo.lock` keeps whatever Tokio it already
  resolved until that consumer updates it, and it needs a patched Tokio
  resolution (`>= 1.53.3`, or `>= 1.51.6, < 1.52.0`) there too. Longhorn neither
  writes consumer repositories nor raises the `1.45.1` manifest requirement to
  force that upgrade.

  A bare `cargo update` on this workspace also rewrites 11 pre-existing
  `windows-sys`/`syn` dependency-qualifier edges in the root lock (and two in
  four of the affected prototype locks): on rewrite Cargo re-derives each edge
  from the registry and picks a different version that is already locked. No
  package version, checksum or package set changes, but the rewrite is unrelated
  to the advisory, so a lock-only security patch keeps the edges the version
  bump wrote instead of folding an unrelated re-resolution into its diff.

- **Publication evidence.** Tom approved the annotated `v0.5.0` tag and publication of all three npm
  packages from exact commit `a3e627f37b218de8d832e26f3fd84424d1f0096a`
  on 2026-11-03 (decision `eb76d858-b844-4cf6-907e-abc7dd5ca352`,
  "Tag and publish v0.5.0"). The approval follows exact-commit qualification
  and the successful hosted release dry run; it does not cover a different
  commit or a change to release policy.

  The annotated tag and all three npm `0.5.0` packages were published on
  2026-11-03 by the [tagged release workflow](https://github.com/inflatable-cookie/longhorn/actions/runs/41721811199).
  Registry tarballs match the workflow's packed artifacts byte for byte;
  registry source metadata and provenance statements name the approved commit,
  tag and workflow run. The repository lock pins `i18n-embed-fl` to `0.9.1`;
  unlocked consumers can still resolve `0.9.4` and its unmaintained
  `proc-macro-error2` dependency. That downstream-resolution follow-up remains
  separate from the repaired vulnerable age dependency chain.

  Tom authorized preparing the 0.5.0 candidate on 2026-11-02 (decision
  `cc2087bb`): the reviewed bump-preparation slice only. That decision never
  authorizes workflow dispatch, tagging, or publication; those stay gated by
  the steps above. The release carries one coordinated pre-1.0 source break:
  `ChildViewSpec::new` takes a `ChildViewSource` instead of a bare `Url`, and
  `ChildViewSpec::source` returns the typed carrier (contract 017). External
  callers migrate through `ChildViewSource::external` — the historical remote
  HTTP/HTTPS behavior — or `ChildViewSource::bundled`, a validated relative
  path inside the application bundle served by the application asset protocol.

## [0.4.3] - 2026-10-23

### Fixed
- **`longhorn-pty`: close and resize no longer report `Failure::Signal` for a process group that has already exited.** macOS and BSDs answer `EPERM`, not `ESRCH`, when a group holds only zombies, and close treated that as a live group that refused the signal. An exited leader is read with `waitid` `WNOWAIT`, so the zombie is not collected during close. A live leader that refuses is still `Signal`. Contract 028 records the rule and its one limit.

### Security
- **Update `tokio` to 1.53.3 (RUSTSEC-2026-0386).** `AsyncFd`'s safe constructors accepted any `AsRawFd`, so safe code could register an arbitrary or closed file descriptor; when the number was reused, dropping the first `AsyncFd` deregistered the reused number and left the original registration in `epoll`, which a readiness event could turn into a use-after-free. This is a lock-only update to a fixed release in the root lock and the six affected prototype locks; the manifests' `1.45.1` requirements and 1.53.3's `rust-version` 1.71 already admit it, and there is no `deny.toml` allowance.

- **Lock resolution evidence.** `tokio` 1.53.1 and 1.53.2 are replaced by 1.53.3 for RUSTSEC-2026-0386
  (`AsyncFd` constructors violated I/O safety) in the root lock and the six
  affected prototype locks: `agent-control`, `gpui-composition`,
  `gpui-windowing`, `native-content-backing-surface`,
  `native-content-child-webview` and `native-content-isolated-window`. The
  manifests' `1.45.1` requirements and 1.53.3's `rust-version` 1.71 already
  admit it, so no manifest changes and no `deny.toml` allowance. Tom approved
  this bounded update for 0.4.3 on 2026-10-23 (decision `e4881db7`): only
  `tokio` changes version and checksum; no package is added or removed and no
  dependency edge moves.

## [0.4.2] - 2026-10-23

### Added
- **`longhorn-git-workspace`: the generic Git workspace mechanism (contract 029, part 5a).** One `Git` handle carries the application's `GitPolicy` and its `longhorn-redact` `Redactor`. It runs `git` as a fixed program with an argument vector, applies the application's isolation before the invocation credential, asks for a credential only for `fetch`, `push` or `ls-remote` on an HTTPS GitHub remote, retries once with a refreshed credential after an authentication refusal, and bounds both captured streams at 64 KiB. Readings cover worktree status, local and remote branch discovery, the upstream and detached state, a read-only remote preflight that classifies five refusal readings, Legacy Sync (clean, upstream-only, `--ff-only`, ahead-only push), an explicit branch switch that treats untracked content as in-progress work, clone into an invocation-owned staging folder with a same-parent exclusive rename, and attach over an explicit expected branch and remote. Successful standard output, `origin_url` and an attach reading's observed remote are redacted with the caller's redactor and the invocation secret before they leave the crate; failure details are Git's own words, run through the same redaction and cut to a 4 KiB / 40-line tail, and failures carry machine facts and wire codes, never product copy. Standard error is captured from its head within 1 MiB and redacted before any cut, so a truncation cannot expose a private-key body whose opening line was removed. A hard wall clock or a clone cancellation kills the child's whole process group on Unix and the wall clock covers the output drain, so a descendant holding a pipe cannot stretch the bound even after Git exits; the synchronous policy hooks run outside that bound, and a hook that overruns makes the call report a timeout as soon as it answers. The tests run real `git` against temporary local repositories and bare remotes with no network. GitHub sign-in is part 5b. Contract 029 owns the API, the guarantees and the deltas from Acowtancy Desktop's `git/mechanism/`.
- **`longhorn-git-workspace`: GitHub device-flow sign-in, grant refresh, commit identity and the askpass credential bridge (contract 029, part 5b).** `run_device_flow` runs GitHub's device and poll protocol against explicit endpoints: a one-time code and GitHub's pinned verification page in progress, a five-second poll floor, a `slow_down` increase, a wait bounded by the shorter of the declared expiry and fifteen minutes, and the caller's cancellation flag. One grant is stored in the caller's contract 021 credential slot as a version 1 JSON document with whole-second expiries; `fresh_access_token` and `force_refresh_token` refresh inside a five-minute skew under one process-wide lock, so concurrent callers cause one exchange, a rotated grant is reused after a rejection, a refused refresh token reports `SignInExpired` while leaving the store untouched, and a refresh writes only over the grant it read, so a concurrent sign-out stays signed out and a newer sign-in is adopted rather than overwritten. `GithubCommitIdentityResolver` derives the operator's name and GitHub noreply address from the profile, cached per account and per token digest. `AskpassConfig` names the token variable and `GitCredentialBridge` writes this crate's own askpass helper into an owner-only temporary folder, so the token reaches Git only as one child environment value, never in an argument, file, log line, error or `Debug` output, and the folder is removed when the bridge is dropped. Tokens use `secrecy`, every store and slot is injected, production endpoints are `https`-only, and the loopback fixture server that proves the flow is behind the off-by-default `fixture-server` feature. Contract 029 owns the behaviour, the failure and progress vocabulary, and the deltas from Acowtancy Desktop's `git/mechanism/auth.rs`.

### Changed
- **Split-shell is retired; its proof compositions are renamed to `minimal-shell`.** The app-shell, settings-composition and bridge-topology proofs keep every assertion under the neutral name. No published API changes.

### Security
- **Update `ctutils` to 0.4.5 (RUSTSEC-2026-0385).** Earlier versions could compile `Choice` mask generation or `u128` comparisons into branches on secret values on some platforms. This is a lock-only update to a fixed release; no `deny.toml` allowance.

## [0.4.1] - 2026-10-22

### Added
- **`longhorn-storage-layout`: resolve one root and read one native directory fact on demand.** `resolve_storage_root` shares the complete resolver's per-root rules and accepts partial platform facts; `native_platform_directory_fact` reads only the environment entries for the requested fact. Complete layout resolution and its digest are unchanged. Contract 004 owns the behavior.

## [0.4.0] - 2026-10-21

### Breaking
- **Storage identity, layout resolution, `StorageRoots`, and the bootstrap locator moved from `longhorn-config` to a new `longhorn-storage-layout` crate.** The moved surface is `StorageIdentity` (with its error types), `resolve_storage_layout`, `StorageLayoutRequest`, `StorageLayoutOverrides`, `ResolvedStorageLayout`, `ResolvedStorageRoot`, `StorageLayoutDiagnostic`, `StorageLayoutError`, `StorageProfile`, `StorageProfileIdError`, `StorageLayoutWarning`, `StorageLeafProvenance`, `StorageRootProvenance`, `PlatformDirectoryFact(s)`, `TargetPlatform`, `RootKind`, `AccessMode`, `StorageRoots`, `StorageRootError`, `root_kind_id`, `resolve_storage_bootstrap_paths`, `inspect_storage_bootstrap`, `StorageBootstrapState`, `StorageBootstrapSelection`, `StorageBootstrapPaths`, `StorageBootstrapOrigin`, `StorageBootstrapRecovery(Kind)`, `StorageProfileLocator`, `StorageProfileSelection(Error)`, and `encode_locator`/`locator_matches`. Imports change from `longhorn_config::…` to `longhorn_storage_layout::…` with no re-export shim (decision 6f239e7b); `longhorn-config` signatures may still take the moved types. The layout digest type is now `StorageLayoutDigest` (same validated lowercase-hex SHA-256 content; `longhorn-config` converts at the transition boundary). `StorageRoots::resolve(&DomainDescriptor)` stays in `longhorn-config` as the `StorageRootsResolve` extension trait. Paths on disk do not change: profiles, profile ids, leaf rules, and the fixed locator path are identical.

### Added
- **`longhorn-config`: read-only human-written TOML domains (contract 004, phase 1).** A domain can declare its file a human-written TOML document, opt-in per domain behind the new `toml` feature (`DomainDescriptor::new_toml`, `.toml` file paths). Longhorn reads the file, maps it to the domain's JSON value model, validates it, and migrates it in memory; the file holds the value only, with the reserved optional `schema_version` key (missing means current). Parse, schema-version and type-mapping refusals are typed recovery states with a one-based line and column. Every write path — mutation, checked mutation, debounced flush, destructive migration rewrite, and restore — refuses with a typed error naming the domain as human-written and read-only, and the file is never touched. Backups record the domain as an explicit exclusion (`human-written, read-only in phase 1`); an explicit catalogue include is refused. Off by default: without the feature no TOML code or dependency compiles and JSON domains are byte-identical. The new `test:config-toml` selector runs the feature-gated suite and joins `qa`.
- **`longhorn-storage-layout`: storage identity, the pure layout resolver, `StorageRoots`, and the fixed locator without the config store.** Depends on `std`, `serde`, `serde_json` (the moved bootstrap locator's document), and `sha2`, so a CLI resolves Longhorn's storage paths without the store, backup, or Tauri stacks.
- **`longhorn-storage-layout`: a native platform-directory facts provider for hosts without Tauri.** `native_platform_directory_facts` reads the environment once; the pure `native_platform_directory_facts_from` takes an injectable snapshot. macOS derives from `HOME`, Linux applies the XDG spec defaults (`XDG_RUNTIME_DIR` has none and is never guessed), Windows uses `LOCALAPPDATA` and roaming `APPDATA`. A missing or non-absolute source reports its facts unavailable; nothing is invented. A parity test proves the provider and `longhorn-tauri-config::platform_directory_facts` produce identical facts for the same machine snapshot on macOS, Linux, and Windows.

## [0.3.4] - 2026-10-21

### Added
- **`longhorn-pty`: bounded pseudo-terminal sessions.** Runs one caller-selected child with an exact caller environment, streams raw output in 8 KiB chunks through an eight-event bounded queue, writes input, resizes the controlling terminal, and closes the process group with a 300 ms `SIGHUP` grace before `SIGKILL`. Child exit is reaped once and reported as a typed code or signal; post-exit operations are `Ended`. Contract 028 owns the API and compatibility deltas from Acowtancy Desktop's `pty.rs`.
- **`longhorn-tool-provision`: synchronous managed-tool install, health and login-shell PATH (part 4c).** `install_tool` composes release resolution and bounded download with the verified-artifact gate, extraction, optional vendor-team check, a scripted version probe, floor and pin rules, per-binary concurrency refusal, an atomic replace with rollback, and an atomic JSON receipt. A host-injected runner starts fixed programs with argument vectors; probe output passes through `longhorn-redact` and `longhorn-support-log` before errors retain it. `tool_health` reports installed, absent or broken state. `LoginPathCache` reads neutral markers from the fixed login-shell script, caches the PATH, and supports refresh with a process-PATH fallback. Catalogue entries, install roots, user bin paths and user-facing stage labels stay with the consumer. Contract 027 owns the protocol and compatibility deltas.
- **`longhorn-tool-provision`: release resolution and bounded download for managed tools (part 4b).** A `ReleaseSource` resolves a repository's release (a pinned tag exactly, or `latest`) and downloads one listed asset. Drafts, pre-releases, a version floor and a tag mismatch are refused; the listing's rate limit is named and never paged around. The API token is a `SecretString` sent only on listing calls to the configured origin, never on a download and never on a cross-origin redirect. The download counts the bytes the server sent against a caller bound, removes a partial file on any failure, and never overwrites. The HTTP client is blocking, with rustls. Test support is the `fixture-server` feature: a loopback server, off by default. The catalogue, pins, token broker and asset names stay with the caller. Contract 027 owns the behaviour and lists the deltas from Acowtancy Desktop's `releases.rs`.
- **`longhorn-tool-provision`: verified artifacts and bounded extraction for managed tools (part 4a).** A declared digest (release checksum file, `.sha256` sidecar or pin) is checked before any extraction; a `VerifiedArtifact` is the only input extraction takes. One requested member is written into a caller's staging directory, within a member and real-decompressed-byte bound, with the mode set here. A declared vendor team is checked on the staged executable through an injected signature port, whose macOS adapter runs the fixed `/usr/bin/codesign`. Failures are typed as refusals or host faults. Contract 027 owns the behaviour; release source and the install pipeline follow in parts 4b and 4c.
- **`longhorn-archive-path`: the shared archive path rule.** The entry-name and link-target rule that `longhorn-update-install` used privately, moved here unchanged so the managed-tool extraction shares it. `longhorn-update-install`'s behaviour is unchanged.

### Fixed
- **The agent-control stdio carrier now gives the router's own replies.** The carrier stamped every post-`initialize` POST with the protocol version from the server's `initialize` answer, but rmcp always answers that handshake with the newest legacy version it supports (`2025-11-25`), even when the harness asked for `2026-07-28`. The server therefore treated the carrier as a legacy peer: `tools/list` and `resources/list` lost the `resultType`, `cacheScope` and `ttlMs` fields the direct router returns (all three come from rmcp's own `ListToolsResult`, SEP-2322/SEP-2549), and `subscriptions/listen` was refused as method-not-found. The carrier now stamps each POST with the harness's own declared version — its per-request `_meta` first, then its `initialize` params — and keeps the handshake answer only as the fallback, so both paths are answered from the same source and cannot drift. The widened `test:agent-control-carrier` selector runs the whole carrier suite with `--features client`, joins the `qa` aggregate, and is selected by the new `agent-control-carrier` QA group.
- **`longhorn-pty` keeps one slave descriptor until the reader's final drain.** Some platforms discard unread slave-to-master pseudo-terminal data on last slave close. The crate dropped every parent slave copy at spawn, so a child that wrote and exited before the reader's next 10 ms drain lost its output (observed as an empty result with a clean exit under `cargo test` load). The parent now retains one slave descriptor, moved to the output-reader thread and closed after its final post-exit drain, so last close cannot precede delivery. A zero-byte master read now polls again instead of ending the stream, since it carries no information about the child. Contract 028 records the retained descriptor.
- **`evaluate` separates the origin marker from the caller's JavaScript.** Scripts beginning with `(` or `[` now run and retain their synchronous completion value.
- **The release dry run's changelog check passes with the released Effigy 0.14.1.** Effigy 0.14.1, the version `release.yml` installs through `setup-effigy`, refused the four unindented continuation lines of the `[0.3.1]` `Changed` toolchain entry ("unexpected content in category"); the local build accepts them, so the runner's `test:release-tooling` verdict could not agree with the local one. Those continuation lines are now indented, with no wording change. `scripts/check-changelog.ts` takes an `EFFIGY_BIN` override so both builds can be checked, and a failing test verdict prints Effigy's reason instead of only `fail`.

### Security
- **Allow RUSTSEC-2026-0374 (`basic-toml` unmaintained).** It is reached at build time through `age` -> `i18n-embed-fl`/`i18n-embed-impl` -> `i18n-config` -> `basic-toml`, only via proc macros. It is not a vulnerability, no upgrade drops it, and it is build-time only. Accepted 2026-10-20.
- **Update `rustls-webpki` to 0.103.16 and `webpki-root-certs` to 1.0.10 (RUSTSEC-2026-0382, RUSTSEC-2026-0383).** `rustls-webpki` 0.103.15 could accept certificate paths through the distrusted emSign roots (RUSTSEC-2026-0382), and `webpki-root-certs` 1.0.9 bundled `emSign ECC Root CA - G3` (RUSTSEC-2026-0383). Both are lock-only updates to the fixed patch releases; no `deny.toml` allowance. `cargo deny check advisories` passes again.

## [0.3.3] - 2026-10-19

### Added
- **`longhorn-diagnostics`: the pure diagnostics bundle renderer.** Takes the facts a desktop app has already gathered, lays them out as one support text in sections, and redacts the whole text last with the app's `longhorn-redact` `Redactor`, so a span that crosses a label and its value is still caught. Returns the redacted text and how many `[redacted]` markers it holds. Interior CR and LF are escaped before the pass, so a seed whose match depends on a raw line break is not caught; contract 026 lists that delta and pins it. No filesystem, network, credential or app-state reads, and no product text: the title, redaction statement, section list, headings, labels and empty-section sentences are caller values. Contract 026 owns the layout and lists the deltas from Acowtancy Desktop's `bundle.rs`.

## [0.3.2] - 2026-10-19

### Added
- **`longhorn-support-log`: bounded, redacted support logs.** A fixed-capacity `RingLog`, a size-bounded `RotatingLog` with numbered rotations and text or JSON lines, and `bound_field` and `bounded_tail` helpers. Every text goes through the caller's `longhorn-redact` `Redactor` before any cut, so a tail cut never keeps part of a private key. Bounds hold on every write, across threads and restarts; a line over the file bound is dropped and counted. Timestamps are UTC with milliseconds. The app supplies every capacity, bound, directory and file name. Contract 025 owns the behaviour and lists the deltas from Acowtancy Desktop's three logs.

## [0.3.1] - 2026-10-18

### Added
- **`longhorn-redact`: one secret-redaction engine for desktop support text.** A `Redactor` seeded with exact secrets and a `RedactionRules` set (token prefixes, credential assignments, `Bearer`, URL userinfo, PEM private keys, JWTs) replaces each merged span with `[redacted]` and reports `count` and `replaced`. Std only. `RedactionRules::common()` carries published vendor formats; products choose seeds, rules and where output is redacted. Contract 024 owns the behaviour and lists the deltas from Acowtancy Desktop's three redactors.

### Changed
- **`longhorn-poodle` now requires Poodle `v0.4.12`.** Consumers that also
  take Poodle crates by tag must move to the same tag.
- **Update and licence commands return their outcomes.** Awaiting a command
  reports a commit, an update deferral, an authority rejection, or a transport
  failure directly. `lastRejection` clears when the next command starts, so a
  transport failure cannot leave an earlier refusal looking current.
- **The stable Rust toolchain is pinned to 1.97.1.** `rust-toolchain.toml` is
  the one declaration; `ci.yml` and `release.yml` install exactly that channel
  instead of floating `stable`. Rust 1.98 added a Clippy lint that was green on
  1.97.1 locally and red on the runner, and stopped a dry run before publish. The
  MSRV floor (`LONGHORN_GENERAL_MSRV`) is unchanged.

### Security
- **`zip` moves from 8.6 to 9.0.5 (RUSTSEC-2026-0367).** zip before 9.0.0 keeps SUID/SGID bits when it extracts. Longhorn never extracts: `longhorn-config` reads backups in memory. Backup archives stay byte-identical, with no fixture change. The range stays caret, so consumers taking Longhorn by git tag resolve a compatible zip 9.x.
- **`deny.toml` allows RUSTSEC-2026-0370, RUSTSEC-2026-0371 and RUSTSEC-2026-0372 (`zvariant`, `zbus_names` and `zvariant_derive` unmaintained).** They are reached only through `keyring` -> `zbus` 5 on the Linux secret-service path of `longhorn-credential-keyring`. Upstream merged them into zbus 6, which `keyring` 4.2.0 does not use yet. They are not vulnerabilities, and no upgrade removes them.

- **Lock resolution evidence.** The yanked `yoke-derive` 0.8.3 is replaced by 0.8.4 in the root and affected
  prototype locks. The targeted Cargo update also moves `cssparser-macros`
  0.7.1's `syn` edge from 3.0.6 to 2.0.119 where both are already locked.
  Its `>=2, <4` requirement permits both. The planner accepted this graph
  re-resolution on 2026-10-18: no package is added or removed, and only
  `yoke-derive` changes version.

## [0.3.0] - 2026-09-27

### Breaking
- **`longhorn-poodle-svelte`'s Svelte peer is `>=5.56.8 <6`.** The adapter matches Poodle's own Svelte peer, so consumers can take newer Svelte 5 releases with both packages. This drops Svelte below `5.56.8`; `0.2.2` and earlier declare `>=5.38.6 <=5.56.8`. `proof:pack-typecheck` typechecks the packed adapter at both `5.56.8` and the newest release the range admits. Contract 012 amended 2026-09-26.
- **`longhorn-tauri-agent-control` has no `dev` feature.** The 0.2.0 migration forward is gone. Name `agent-control-evaluate` for what `dev` enabled, or `agent-control` for the surface without `evaluate`. A packaged `agent-control` build is unchanged.

### Changed
- **Every dependency is on its newest compatible release ahead of 0.3.0.** One sweep moved the Rust workspace lock, the eight prototype locks, and the npm lock: Tauri 2.12, wry 0.57, rmcp 3.4 (which renames `ServerInfo` to `ServerConfig` in the agent-control MCP layer), and the rest of their graphs. The exact `rusqlite` pin moves to `0.40.2` with the storage conformance suites green, and the exact Poodle pin moves to `0.4.4` — the workspace dev pin and the Rust git tag together. Poodle's peers are unchanged.
- **`longhorn-poodle-svelte` peers on Poodle `>=0.4.4 <0.5` instead of exact `0.4.4`.** The peers stay optional. A consumer on any Poodle `0.4.x` from `0.4.4` keeps one Poodle copy, and a Poodle patch no longer forces a Longhorn release. Longhorn's own dev and proof installs stay exact `0.4.4`, and `proof:pack-typecheck` typechecks the packed adapter at both ends of the range. Contract 012 amended 2026-09-27.
- **`rusqlite`, `zip` and `age` are caret ranges, not `=` pins.** Consumers taking Longhorn crates by git tag can resolve a compatible newer release, including the SQLite one application graph can hold. Longhorn's `Cargo.lock` stays the tested set; `ts-rs` stays exact `=12.0.1`. Contract 012 amended 2026-09-27.

### Fixed
- **`qa` fails when a release gate needs a tool `release.yml` does not install.** `check:runner-tools` derives the cargo plugins `[release.gates]` requires and walks the release job's steps: each must be installed unconditionally, in the same job, before `effigy release:gates`. An install in a sibling job or after the gates does not count, and a workflow comment naming the tool is not an install. 0.2.2's dry run died on a missing `cargo deny`.

## [0.2.2] - 2026-09-26

### Added
- **Rust-side picker calls join the pending-selection registry.** The consumer carries the page origin into its own command; `begin_host_selection` begins a pending selection for an agent or tells the caller to use the dialog plugin for a human. A missing or malformed origin is human. Result shapes, cardinality, expiry, rejection-as-cancel, and the no-native-fallback rule match the JS route. Contract 022 amended 2026-09-26.
- **Agents can fill an HTML file input with inline bytes.** `set_file_input` names the input and supplies each file's name, optional media type, and base64 content. No path argument, no filesystem read, no OS panel. `multiple` and `accept` are checked before delivery; the decoded total is capped at 8 MiB. Packaged `agent-control` answers it without `agent-control-evaluate`. Contract 022 amended 2026-09-26.
- **One-command version bump.** `effigy release:bump -- <semver>` updates the workspace version and internal pins, the three npm versions and adapter peers, the skill stamp, prototype locks, and the API reference, and promotes `[Unreleased]`. Proofs and boundary tests read `workspace.package.version`.

### Fixed
- **The `set_file_input` 8 MiB cap holds for every caller.** Direct `ControlHandler` callers get the same size and payload refusals as the MCP edge, before any webview work.
- **The Tauri agent-control shim cannot drift from its TypeScript source.** `check:agent-control-shim` rebuilds the webview IIFE and checks the committed asset byte for byte.
- **`effigy release:bump` reports every file it changes and never leaves a partial bump.** `changed` includes lock rewrites. A package.json version line that is not the expected shape is a stop. Planned writes snapshot first; a later lock-sync or API-regen failure restores the tracked files.

## [0.2.1] - 2026-09-25

### Added
- **Agent-originated Tauri JS `open`/`save` can be answered over MCP.** A pending-selection registry publishes `longhorn://agent-control/selection`; `answer_selection` / `reject_selection` settle the waiter. Consumers replace plugin-dialog at call sites with `bindFileSelection`. Human pickers keep the plugin even while the control server is running. `save` chooses a target; Longhorn never writes it.

## [0.2.0] - 2026-09-22

### Added
- **A stdio carrier fronts the contract 022 server for harnesses that cannot
  consume a streamable-HTTP MCP entry.** `longhorn-agent-control-client`
  discovers the live instance through the discovery file, connects to its
  loopback endpoint with the per-instance bearer, and fronts it over stdio —
  one server, one registered catalogue, one policy, one dispatch path. It holds
  no catalogue and exposes no listener, and it is opt-in like `agent-control`.
  `subscriptions/listen` and the `longhorn://agent-control/...` resources are
  typed `Unsupported` over stdio with an explicit reopen condition.

### Changed
- **The agent-control server is a compile-time opt-in a packaged consumer may enable.**
  `longhorn-tauri-agent-control`'s `dev` feature is now `agent-control`. A
  build without it still contains none of the surface. `evaluate` sits behind
  a second feature, `agent-control-evaluate`, off by default and expected
  only in dev/test; a packaged `agent-control` build answers typed
  `Unsupported`. Loopback binding, the per-instance bearer token, and Origin
  validation are unchanged. Contract 022 amended 2026-09-22.
- **The update install is staged, and progress is observable while it runs.**
  `UpdateController::install` becomes `prepare` (fetch, verify, retain an
  identity-bound staged artifact), `apply` (replace the application with it),
  and `cancel` (discard it). `ReadyToInstall` is a retained state that survives
  a deferred "Later" install, and byte progress is published out of band on
  `UpdateProgressEvent` (`longhorn://update/progress`) rather than only when the
  call returns. Verification is unchanged: `apply` still accepts only a
  `VerifiedArtifact`, and a failed verification discards rather than stages.
  The Tauri install permission grants `longhorn_update_prepare` and
  `longhorn_update_apply`; `longhorn_update_cancel` sits with the other local
  mutations. Contract 018 amended 2026-09-22.
- **Update authorization is a held exclusive admission lease.** `UpdateGate`
  acquires a lease from a host-supplied `AdmissionAuthority`, and
  `InstallAuthorization` carries it: the held variant replaces the old
  point-in-time `Approved` (`held` on the wire, was `approved`). The controller
  keeps the lease alive across `apply` and drops it only once replacement has
  returned, so no new conflicting work starts during the swap. A lease the host
  will not grant is an ordinary deferral whose `WorkInFlight` detail is the
  host's own reason — never a failure and never an install. Quiescence stays
  the precondition; the lease is the barrier, and Longhorn still learns no
  application operation. Contract 018 amended 2026-09-22.

## [0.1.0] - 2026-09-16

### Added
- Strict-ready Northstar documentation spine.
- Initial five-application Tauri extraction audit.
- Composable Rust and TypeScript systems for storage, backup/recovery,
  display/window hosting, layout, optional Surfaces and transfer, settings,
  commands/keymaps/palette, bridge topology, linear history, operations,
  notifications, and native-content coordination.
- Svelte lifecycle and public-Poodle composition adapters.
- Minimal, Surface-free workspace, full-hosting, and optional-server greenfield
  examples.
- Checked adoption guides and generated API inventory.
- Generation-checked, policy-admitted retained child-view navigation with
  exact native receipts and packaged macOS evidence.
- Explicit present/absent grouped-adapter restore evidence with zero-payload
  deletion, restart-safe rollback-to-absence, and per-domain receipt evidence.
- Optional production fork-tree history layer (`longhorn-history-tree`,
  `longhorn-tauri-history-tree`, `@inflatable-cookie/longhorn-history-tree`) behind the linear
  adoption checkpoint.
- Process-wide best-effort diagnostics seam
  (`longhorn_core::install_best_effort_diagnostics`) observing tolerated
  event-emit, adapter-teardown, and journal-cleanup failures.

### Changed
- **Collapsed the eighteen TypeScript packages into three**, grouped by peer
  requirement rather than by domain: `@inflatable-cookie/longhorn` (no peers),
  `@inflatable-cookie/longhorn-poodle-svelte`, and
  `@inflatable-cookie/longhorn-tauri`. Every domain is now a subpath. 61 entry
  points became 62 and nothing that resolved before stopped resolving, but
  every import specifier changes: `@inflatable-cookie/longhorn-core` is
  `@inflatable-cookie/longhorn/core`, `longhorn-settings/poodle` is
  `longhorn-poodle-svelte/settings/poodle`, and `longhorn-bridge/tauri` is
  `longhorn-tauri/bridge`. Consumers migrate at their next uptake.
- Migrated Nucleus, Loophole, Soundcheck, Split-shell, and Jetstream onto selected
  shared systems while retaining product authority downstream.
- Standardized canonical-id storage defaults, stable storage-name overrides,
  profile transitions, backup, restore, and receipt-bound cleanup.
- The deterministic private `0.1.0` candidate at Card 127 bound 17 TypeScript
  packages and 36 Rust crates across five exact Poodle artifacts and seven consumer
  graphs. At `0.3.0`, the tree produced three TypeScript packages and 49 Rust crates:
  the TypeScript packages publish to npm, and the Rust crates set
  `publish = false` and are taken by git tag.

### Fixed
- Layout ratios validate on deserialization; sizing bounds above 100% are
  unrepresentable.
- Window lifecycle: event-thread flush deferral, shared cancelable timer
  wakes, coherent retag state migration, typed install-label validation, and
  closure of the recorded reveal/retained-normal/destroy races.
- Transfer: truthful `session_consumed` aborts, post-publication
  reconciliation evidence instead of asserts, snapshot/destroy client-slot
  race closure, and epoch-ordered client-changed events.
- Storage: all 22 config/settings/command Tauri commands run off the main
  thread; bare loads self-heal terminal restore journals.
