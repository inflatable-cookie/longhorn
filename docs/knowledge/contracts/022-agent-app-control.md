# 022 Agent App Control

Status: active
Owner: Longhorn maintainers
Created: 2026-08-19
Updated: 2026-09-26 — Rust-side pickers join the selection registry through an
explicit consumer-carried origin (g02.047), and HTML file inputs are answered
by a separate inline-bytes tool (g02.048); operator direction. Prior:
agent-answerable JS file and folder selection is admitted for dev and packaged
opt-ins, including save targets (operator direction; g02.045 executes). Prior: the server becomes a compile-time opt-in a
consumer may ship in a packaged build (`agent-control`), with `evaluate` split behind
`agent-control-evaluate`; the dev-only stance is replaced (operator direction
from the Figmatic lane, 2026-09-22). Prior: child-webview semantic targeting
admitted, opt-in per label at mount, default closed (operator decision;
g02.035 executes).
Packaged screenshot evidence: `screenshot`
composes the whole window across child webviews; the tool-surface claim,
native-surface boundary, required evidence, and narrowings updated to the
proved mechanism
Depends on: contracts 001, 006, 010, 012, 020
Affects: new `longhorn-agent-control`, new `longhorn-tauri-agent-control`,
`longhorn` (TS shim), and consumers that opt in at compile time

## Problem

Agents developing consumer apps test them through OS-level computer use:
screen capture plus synthetic system input. That steals focus and the
pointer, serializes every agent behind one desktop, and makes the machine
unusable during long runs. No standard remote-control protocol reaches the
running app on macOS: WKWebView speaks neither CDP nor WebDriver, and
`tauri-driver` does not support macOS. The apps need a control surface an
agent can use while the app runs unfocused in the background.

## Contract

### Protocol

- The control surface is an MCP server over streamable HTTP, stateless only.
  One POST endpoint per app instance. The server never mints or echoes a
  session id. Each tool call is a self-contained request.
- Semantics follow MCP revision 2026-07-28. The implementation library may
  negotiate earlier revisions with older clients; stateless behavior does
  not change per revision. Malformed JSON-RPC POST bodies receive HTTP 400.
- Event push uses the `subscriptions/listen` request-scoped SSE stream.
  Console output, page errors, navigation, and pending selection requests are
  MCP resources (`longhorn://agent-control/{console,error,navigation,selection}`);
  subscribers opt in by URI and receive `notifications/resources/updated`. The rmcp
  listen sink rejects custom notifications and logging, so those events
  do not ride as first-class MCP notification methods. Request-scoped
  notifications (progress) stay on their own request stream. The page-event
  resource bodies carry bounded 64-event rings, drop counters, and a
  per-document `epoch` so `listen` resets its sequence cursor across full
  document reloads (within the bounded ring) and observes initial document
  load as a `navigation` event; the selection resource carries current
  pending requests. Selection updates are pushed over a watch channel with
  zero polling; page-event subscriptions poll `readEvents` on a retained
  50 ms interval with a 2 s per-evaluation bound run concurrently with
  cancellation and selection notifications. Tauri binds each listener to the
  default UI webview resolved on its first successful target lookup. Focus
  changes leave the listener on that webview. Resource reads and polling use a
  dedicated host read that leaves picker origin untouched. The event batch
  requires `epoch`, `events`, `nextSeq`, and `dropped`. The shim resets the
  read cursor when the document epoch changes. The shim's wire shapes are
  generated from the Rust types (contract 010). An absent node name or value,
  or file media type, is an explicit `null` between Rust and the page.
- Closing a request's response stream cancels that request. Server shutdown
  cancels active MCP exchanges and settles pending selections before draining
  HTTP connections and removing discovery.

### Availability And Security

- The server exists behind one compile-time feature on the Tauri host:
  `agent-control`. A build without it contains none of it, and no runtime
  toggle can enable it. A consumer may enable `agent-control` in a packaged or
  production build — the feature is the opt-in, and the application starts the
  server, so it is never silently on. `evaluate` sits behind a separate
  `agent-control-evaluate` feature, off by default and expected only in
  dev/test builds; a packaged surface omits it.
- Binds 127.0.0.1 only. Requires a per-instance bearer token. Validates
  `Origin`: a present `Origin` must be a loopback origin, everything else
  is rejected before dispatch. This is the DNS-rebinding defense and is
  not optional — a rebinding attack still presents the attacker's origin.
  Loopback browser origins are admitted (they still need the token, which
  no browser can read) so localhost tooling such as MCP Inspector works.
- `evaluate` and command invocation are full code execution in the app.
  The token is the entire trust boundary; treat its file like a credential.
- Harnesses that cannot speak streamable HTTP reach the same instance
  through the Longhorn-owned stdio carrier `longhorn-agent-control-client`
  (opt-in `client` feature): it fronts the discovered instance with its
  bearer over stdio, one POST per message, and owns no catalogue,
  registry, lease, or listener. No second production MCP server exists.
  The carrier stamps each POST with the harness's declared protocol version
  and forwards the server's replies and notifications. It buffers at most
  64 MiB per response body or in-progress SSE event. An HTTP read or size
  failure, or a stream that closes before its terminal reply, produces a
  JSON-RPC transport error for the pending request id.

### Discovery

- Each instance writes a discovery file at
  `$XDG_STATE_HOME/longhorn/agent-control/<app-id>-<pid>.json`
  (macOS: `~/Library/Application Support` state equivalent) containing app
  id, pid, port, token, and schema version. Removed on clean exit; mount
  and find-instance also unlink discovery files whose pid is proven dead (ESRCH).
  A pid that exists under another user (EPERM) is alive and keeps its file.
  find-instance reads a record only when its port is an integer from 1 to 65535.
- Agents enumerate the directory to find live instances. Two agents may
  drive two instances, or interleave on one, without coordination.

### Tool Surface

- `snapshot`: semantic element tree of the webview (roles, names, values,
  state) with stable element refs. Refs are stamped into the live DOM at
  snapshot time and resolved against the live DOM on use. No server-side
  ref table; a ref from any prior snapshot either resolves or fails
  explicitly. Ref resolution and label association compare attribute values
  literally, including punctuation in refs and HTML ids.
- Semantic and input tools target the window's UI webview by default. An
  application may opt in named child-webview labels at mount; an opted-in
  child is a full semantic target addressed by an explicit webview
  parameter, and its refs are scoped to the webview that stamped them —
  a ref never resolves against a webview it did not come from. A child
  not opted in answers typed `Unsupported` naming the absence. The
  default is closed because `evaluate` and synthetic input inside a child
  webview execute in whatever content it hosts; opting in is the
  application asserting that content is its own to drive (operator
  decision, 2026-08-20, from the Figmatic preview-input finding).
- `click`, `type`, `press`, `scroll`, `drag` by ref: synthetic DOM events
  dispatched in-page. They never move the OS pointer and never require
  focus. Documented honestly as untrusted events: native hover, OS
  drag-and-drop, and `isTrusted` checks are out of scope. `type` follows two
  browser rules: a cancelled `keydown` suppresses that character, and an input
  without a text selection (email, number, date and the like) takes the typed
  text as a whole value. Date, time, colour and range inputs are replaced rather
  than appended to. A file input answers `unsupported`. Only an element that is
  actually editable receives text; `contenteditable="false"` is not.
- `evaluate`: run JS in the page. Escape hatch, not the primary path, and
  behind the `agent-control-evaluate` feature; a packaged build omits it and
  the tool answers typed `Unsupported`. It returns the script's synchronous
  completion value as JSON (`string`, `number`, `boolean`, or `null`):
  `undefined` becomes `null`, and other objects fall back to their
  description. A Promise is not awaited. Return a value, or `JSON.stringify`
  it, synchronously.
- `wait_for`: predicate over the semantic tree or page state, bounded by
  `timeoutMs` (capped at 300,000 ms; larger values fail as invalid
  argument / invalid params). Each predicate evaluation is bounded by the
  same deadline so a wedged check still times out with `waitTimeout`.
  Waiting is DOM-relative, never time- or animation-relative:
  WKWebView coalesces DOM timers in every window state and stops
  `requestAnimationFrame` entirely while the window is not key,
  so rAF-driven visuals must not be awaited and elapsed time proves
  nothing about page progress.
- Tauri bounds target lookup and evaluation for `evaluate`, `snapshot`,
  and the input tools to five seconds per call. On expiry, the caller
  receives `evaluationFailed`. JavaScript already running may still complete.
- `screenshot`: one image of the whole logical window, composed on macOS
  from every hosted webview's own fresh viewport snapshot (`takeSnapshot`
  reaches only the webview it is called on, so each surface is captured
  separately and drawn at its tauri-reported physical bounds, back to front
  in the view hierarchy's z-order, clipped to the window). Child webviews
  attached to the window appear in the image; hidden ones do not, matching
  what the window shows. Packaged tests show fresh parent and child captures when occluded,
  unfocused or minimized. Requires no screen-recording permission
  or private API. If any hosted visible webview's snapshot fails, the call
  fails typed rather than returning an image that silently omits a surface.
- `command`: invoke a registered contract-006 command by id. This is the
  route to registered application behavior behind native menus; agents do not
  click native chrome. UI-local picker calls are not necessarily registered
  commands and use the selection seam below. An application that composes
  no command registry mounts the provided no-command bridge, and every
  invocation answers typed
  `Unsupported`; bridging unauthorized invoke surface into `command` is
  not admitted (Figmatic adoption finding, 2026-08-19). In a packaged build the
  registered catalogue is the allowed agency: the consumer replaces the
  no-command bridge with its own typed commands, and those commands are the
  whole of what the server can invoke.
- Window operations: list windows, resize, per-window targeting. A failed host
  window read, resize, or capture returns `hostFailure`. Unavailable capabilities
  still return `unsupported`. Tauri reports best-effort shim injection failures
  through the Longhorn diagnostics sink.
- `set_file_input` (g02.048): supply inline file content to an HTML file
  input by ref. See Agent-Answerable Selection for the bounds.

### Agent-Answerable Selection

- Longhorn owns a bounded pending-selection seam for Tauri's JS `open` and
  `save` calls. Its `longhorn` TypeScript entry point preserves their result
  shapes: one path or `null` for single selection, path array or `null` for
  multiple selection, and one path or `null` for save. Directory selection
  is an `open` request with directory intent. A save request specifying
  `multiple` or `directory` fails with `invalidArgument` before publication.
  The caller's existing handling of the returned path remains app-owned.
- A pending request has a unique id, requesting app instance, window and
  webview, selection kind, multiplicity, filters, title, and optional default path.
  The default path is a hint, never an answer. The pending state is readable
  in publication order, newest last, and updated on the selection resource
  so a subscribed agent can discover
  a request before its timeout. An unanswered request expires with a typed
  `expiredSelection` error; a request cannot be answered after expiry or by
  another instance. Cancellation and shutdown settle the waiter explicitly
  with `cancelledSelection`. Settled and expired tombstones are retained
  for a bounded window (300 s, up to 256 tombstones, oldest evicted first)
  so late answers receive `settledSelection` or `expiredSelection` before
  evicted ids revert to `unknownSelection`.
- `answer_selection { id, paths }` supplies the selection; `reject_selection
  { id, reason }` declines it and resolves the app call as `null` (the
  plugin's cancellation result). The Rust waiter receives the rejection reason.
  Unknown, expired, already-settled, malformed,
  or kind-incompatible answers fail typed. Single, multiple, directory, and
  save cardinality and shape are checked before delivery. All answer paths
  must be absolute. An `open` answer must name an existing file or directory
  of the requested kind. No default path or
  silent native-dialog fallback is allowed for an agent-routed request.
- The selection route is available under `agent-control` in both dev and
  packaged builds. A build without that feature contains no selection
  control surface. The same loopback, bearer, and Origin boundary applies.
  The bearer grants path-selection authority, including a save target, but
  Longhorn does not read or write the selected path. The consumer retains
  its own path validation, authorization, and write behavior.
- The TypeScript entry point routes an agent-originated picker call to the
  pending-selection seam before a native panel opens. Human-originated calls
  still call `@tauri-apps/plugin-dialog` with the original options and result
  behavior. An active server alone must not capture a human picker. A panel
  already open cannot be answered retroactively. Consumers opt in at their
  picker call sites; Longhorn does not patch the plugin globally. The renderer
  builds the `begin_selection` payload against bindings generated from
  `longhorn_agent_control::BeginSelectionArgs`.
  Begin and settlement failures reject IPC with a `ToolError` JSON object.
  The Rust entry point returns the same error as a typed value. Failure to
  allocate a request id returns `hostFailure`.
- Rust-side picker calls (amended 2026-09-26, g02.047) join the same
  pending-selection registry. The page cannot hand its origin to Rust
  implicitly, so the consumer carries it: the `longhorn` TypeScript entry
  point reads the page's current origin, the consumer passes it in its own
  command arguments, and a Longhorn Rust entry point either begins a pending
  selection (agent) or tells the caller to use the dialog plugin unchanged
  (human). The request carries the invoking window and webview. Result
  shapes, cardinality, expiry, rejection-as-cancel, and the no-native-
  fallback rule match the JS route. Longhorn never infers origin on the host
  from recent agent input, and a missing or malformed origin is human.
- HTML `<input type="file">` (amended 2026-09-26, g02.048) is answered by
  a separate tool, not the pending-selection seam: the agent names a file
  input and supplies each file's name, optional media type, and base64
  content inline. The shim sets the input's `files` and dispatches `input`
  and `change`. The target must be a file input; `multiple` and the input's
  `accept` list are checked before delivery; the decoded total is capped at
  8 MiB per call, and empty file lists, empty names, invalid base64, or
  over-cap payloads fail typed as `invalidArgument` (or JSON-RPC invalid
  params at the MCP edge). Longhorn never reads a filesystem path for this tool — the
  agent is the byte source — and the bytes reach only the named input.

### Boundaries

- Native menus, native dialogs, and OS-level input remain out of scope.
  Longhorn answers an opted-in app selection before a native dialog opens;
  it never operates the OS panel. Consumer workflow and path policy stay
  app-owned.
- Non-webview content (GPUI, native-content islands) is visible in
  screenshots only, never a semantic target. A child *webview* island is
  semantic only when its label is opted in at mount (see Tool Surface);
  otherwise it is screenshot-only like everything else here. On the
  Tauri host, a
  native-content island realized as a child webview attached to the window
  is composed into `screenshot` as described above; a genuinely native
  (non-webview) surface does not appear in the image — the core crate
  exposes a provider seam so such a surface can later register its own
  snapshot and action handlers, and no provider ships under this contract.
- The control server is observation and input only. It holds no app state,
  no history, no authority. App semantics stay behind existing commands and
  IPC per contracts 006 and 010.
- Package split follows the existing pattern: `longhorn-agent-control`
  host-agnostic (tools, discovery, token, provider seam),
  `longhorn-tauri-agent-control` the Tauri host wiring, TS shim in
  `longhorn` for snapshot/dispatch inside the webview. A GPUI host
  composes the core crate and its own provider or nothing; absence is not
  a gap.

## Compatibility And Migration

Additive. No consumer changes until an app opts in by enabling the
`agent-control` feature and mounting the plugin; a packaged consumer enables
`agent-control` (not `agent-control-evaluate`) and registers its typed
catalogue. Discovery file schema carries a version field from day one;
pre-1.0, schema breaks bump it without compatibility reads.

## Required Evidence

Satisfied, with the proof named:

- artifact scan proving a build without `agent-control` contains no server,
  routes, token code, or shim asset, and that a packaged `agent-control` build
  contains the server but not `evaluate` —
  `effigy check:agent-control-release-absence`
- stateless conformance: tool calls with no session id succeed; minted
  session ids never appear in responses — loopback conformance fixtures
- ref stability fixtures: snapshot, mutate DOM, re-resolve; stale ref fails
  explicitly — shim and marshalling fixtures
- unfocused-and-occluded screenshot proof on packaged macOS — freshness matrix ([2026-08-19 packaged run](../../../examples/agent-control-proof/evidence/2026-08-19T17-41-52-packaged/matrix.json))
- whole-window screenshot composition across child webviews: both-surfaces
  baseline failure, then every window state fresh for parent and island,
  pixel-exact bounds, clipping, overlap order, and hidden-island absence on
  packaged macOS — whole-window freshness matrix
  ([baseline failure](../../../examples/agent-control-proof/evidence/2026-08-20T13-53-08-packaged/matrix.json),
  [passing composition](../../../examples/agent-control-proof/evidence/2026-08-20T14-14-36-packaged/matrix.json))
- Origin-rejection and bad-token fixtures
- discovery lifecycle: create, enumerate, stale-pid detection and sweep,
  cleanup
- two concurrent clients interleaving on one instance without interference —
  loopback journal plus [packaged two-client snapshot and
  listen streams](../../../examples/agent-control-proof/evidence/2026-08-19T20-34-25-e2e/e2e.json)
- one packaged consumer app driven end-to-end by an MCP client while the
  app never holds OS focus —
  [packaged end-to-end run](../../../examples/agent-control-proof/evidence/2026-08-19T20-34-25-e2e/e2e.json)
- opted-in child webview driven end-to-end (snapshot, click, type, drag,
  wait_for, evaluate) unfocused, plus closed-child `Unsupported`,
  cross-webview `UnresolvedRef`, and two-client UI/island interleave —
  [child-webview end-to-end run](../../../examples/agent-control-proof/evidence/2026-08-20T15-55-00-e2e/e2e.json)

Narrowed, explicitly:

- Capture, `evaluate`, and the semantic tools are proved on macOS only.
  Other hosts compile and answer typed `Unsupported` (contract 020).
- Screenshot composition is proved at 2x backing scale; no 1x display was
  available to probe. The composition works in physical pixels throughout
  (tauri reports child bounds physically; snapshots are drawn into a
  physical-pixel canvas), so scale enters only through the host's own
  physical reporting.
- Genuinely native (non-webview) surfaces do not appear in the composed
  screenshot; no native-surface provider ships, and native chrome is not
  clicked.
- Another-Space window state was not probed.
- Listen delivers page events as `resources/updated` on the three URIs
  above, not as custom MCP notification methods.

The g02.045 implementation merged through PR #34. Registry/MCP and TypeScript
fixtures, human/native routing, and feature-state release-absence checks pass
(implementation log).
Figmatic g01.052 proved the fresh-leaf New project flow on its retained branch
against source-linked Longhorn `db0b6baf`: semantic click, pending directory
request, MCP answer, and project view unfocused. Published in `0.2.1`
(2026-09-26); Figmatic's exact-pin continuation is consumer-owned.
The 2026-09-26 amendment is implemented, unreleased: g02.047 Rust-side
selection (log) and g02.048
`set_file_input` (log). Soundcheck's
live proof of both is consumer-owned and pending. The existing proof list
above predates this amendment; the implementation log
owns the source-linked evidence.

## Stop Conditions

Stop if an agent needs trusted OS-level input, native-chrome interaction,
remote (non-localhost) access, or driving a
native surface beyond screenshots. Each moves the security or host boundary
and needs its own contract or a provider under a revised one.
