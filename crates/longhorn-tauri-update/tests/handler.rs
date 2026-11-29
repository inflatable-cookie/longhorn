//! Direct, serialized, and Tauri mock-runtime handler conformance.

use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use longhorn_tauri_update::{
    TauriUpdateState, UPDATE_CHANGED_EVENT, UpdateHandlerAssembly, UpdateHostAuthority,
    UpdateHostError, longhorn_update_apply, longhorn_update_cancel, longhorn_update_check,
    longhorn_update_defer, longhorn_update_prepare, longhorn_update_select_channel,
    longhorn_update_snapshot, update_changed_event,
};
use longhorn_update::{
    ArtifactFetch, Channel, DeferralCause, EndpointUrl, FetchError, FetchProgress,
    PreparedTransfer, SourceRequest, UpdateApplyCommand, UpdateAvailabilityProjection,
    UpdateCancelCommand, UpdateChangedEvent, UpdateChangedKind, UpdateCheckCommand,
    UpdateDeferCommand, UpdateOutcomeProjection, UpdatePrepareCommand, UpdatePrepareStart,
    UpdateProgressEvent, UpdateProgressProjection, UpdateProtocolVersion, UpdateRejectionCode,
    UpdateSelectChannelCommand, UpdateSnapshot,
};
use semver::Version;
use tauri::{Listener, Manager, WebviewUrl, WebviewWindowBuilder};

struct Authority {
    calls: Arc<Mutex<Vec<String>>>,
}

impl Authority {
    fn new(calls: Arc<Mutex<Vec<String>>>) -> Self {
        Self { calls }
    }

    fn record(&self, what: &str, caller: &str) {
        self.calls.lock().unwrap().push(format!("{what}:{caller}"));
    }
}

impl UpdateHostAuthority for Authority {
    fn snapshot(&mut self, caller: &str) -> Result<UpdateSnapshot, UpdateHostError> {
        self.record("snapshot", caller);
        Ok(snapshot())
    }

    fn check(
        &mut self,
        caller: &str,
        _: UpdateCheckCommand,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        self.record("check", caller);
        Ok(committed())
    }

    fn select_channel(
        &mut self,
        caller: &str,
        _: UpdateSelectChannelCommand,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        self.record("select_channel", caller);
        Ok(committed())
    }

    fn defer(
        &mut self,
        caller: &str,
        _: UpdateDeferCommand,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        self.record("defer", caller);
        Ok(committed())
    }

    fn begin_prepare(
        &mut self,
        caller: &str,
        command: UpdatePrepareCommand,
    ) -> Result<UpdatePrepareStart, UpdateHostError> {
        self.record("prepare", caller);
        Ok(UpdatePrepareStart::Transfer(PreparedTransfer::new(
            command.authority_epoch,
            Version::parse(&command.version).unwrap(),
            SourceRequest::new(EndpointUrl::new("https://example.test/app.tar.gz").unwrap()),
        )))
    }

    fn complete_prepare(
        &mut self,
        caller: &str,
        _: PreparedTransfer,
        _: Result<Vec<u8>, FetchError>,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        self.record("complete_prepare", caller);
        Ok(committed())
    }

    fn apply(
        &mut self,
        caller: &str,
        _: UpdateApplyCommand,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        self.record("apply", caller);
        Ok(rejected())
    }

    fn cancel(
        &mut self,
        caller: &str,
        _: UpdateCancelCommand,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        self.record("cancel", caller);
        Ok(committed())
    }
}

/// Transfers nothing, reports what it was told to report.
struct Fetch {
    bytes: Vec<u8>,
    reports: Vec<FetchProgress>,
    calls: AtomicU32,
}

impl Fetch {
    fn reporting(reports: Vec<FetchProgress>) -> Self {
        Self {
            bytes: b"an artifact".to_vec(),
            reports,
            calls: AtomicU32::new(0),
        }
    }
}

impl ArtifactFetch for Fetch {
    fn fetch(
        &self,
        _request: &SourceRequest,
        _limit: u64,
        report: &mut dyn FnMut(FetchProgress),
    ) -> Result<Vec<u8>, FetchError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        for progress in &self.reports {
            report(*progress);
        }
        Ok(self.bytes.clone())
    }
}

/// A signal a test thread can wait on and another can set.
struct Signal {
    set: Mutex<bool>,
    condvar: Condvar,
}

impl Signal {
    fn new() -> Self {
        Self {
            set: Mutex::new(false),
            condvar: Condvar::new(),
        }
    }

    fn wait(&self) {
        let mut set = self.set.lock().unwrap();
        while !*set {
            set = self.condvar.wait(set).unwrap();
        }
    }

    fn raise(&self) {
        *self.set.lock().unwrap() = true;
        self.condvar.notify_all();
    }
}

/// Blocks inside the transfer until the test releases it, so the lock state
/// during the transfer can be observed.
struct BlockingFetch {
    entered: Signal,
    release: Signal,
    reports: Vec<FetchProgress>,
}

impl ArtifactFetch for BlockingFetch {
    fn fetch(
        &self,
        _request: &SourceRequest,
        _limit: u64,
        report: &mut dyn FnMut(FetchProgress),
    ) -> Result<Vec<u8>, FetchError> {
        self.entered.raise();
        self.release.wait();
        for progress in &self.reports {
            report(*progress);
        }
        Ok(b"an artifact".to_vec())
    }
}

fn snapshot() -> UpdateSnapshot {
    UpdateSnapshot {
        protocol_version: UpdateProtocolVersion::CURRENT,
        authority_epoch: 4,
        channel: Channel::Production,
        installed_version: "1.3.0".to_owned(),
        availability: UpdateAvailabilityProjection::UpToDate,
        deferral: None,
        staged: None,
        progress: UpdateProgressProjection::Idle,
    }
}

fn committed() -> UpdateOutcomeProjection {
    UpdateOutcomeProjection::Committed {
        snapshot: snapshot(),
    }
}

fn rejected() -> UpdateOutcomeProjection {
    UpdateOutcomeProjection::Rejected {
        code: UpdateRejectionCode::NotWritable,
        detail: None,
        snapshot: snapshot(),
    }
}

fn check_command() -> UpdateCheckCommand {
    UpdateCheckCommand {
        protocol_version: UpdateProtocolVersion::CURRENT,
        authority_epoch: 4,
    }
}

fn prepare_command() -> UpdatePrepareCommand {
    UpdatePrepareCommand {
        protocol_version: UpdateProtocolVersion::CURRENT,
        authority_epoch: 4,
        version: "1.4.0".to_owned(),
    }
}

#[test]
fn mock_runtime_uses_one_injected_caller_aware_assembly() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let fetch = Arc::new(Fetch::reporting(vec![FetchProgress::of(7, 14)]));
    let service = Arc::new(UpdateHandlerAssembly::new(
        Authority::new(calls.clone()),
        fetch.clone(),
    ));
    let app = tauri::test::mock_builder()
        .manage(TauriUpdateState::new(service))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::default())
        .build()
        .unwrap();

    let events = Arc::new(Mutex::new(Vec::new()));
    let received = Arc::clone(&events);
    app.listen(UPDATE_CHANGED_EVENT, move |event| {
        received
            .lock()
            .unwrap()
            .push(serde_json::from_str::<UpdateChangedEvent>(event.payload()).unwrap());
    });

    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_snapshot(
            window.as_ref().clone(),
            app.state()
        ))
        .unwrap(),
        snapshot()
    );
    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_check(
            window.as_ref().clone(),
            app.state(),
            check_command()
        ))
        .unwrap(),
        committed()
    );
    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_select_channel(
            window.as_ref().clone(),
            app.state(),
            UpdateSelectChannelCommand {
                protocol_version: UpdateProtocolVersion::CURRENT,
                authority_epoch: 4,
                channel: Channel::Beta,
            }
        ))
        .unwrap(),
        committed()
    );
    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_defer(
            window.as_ref().clone(),
            app.state(),
            UpdateDeferCommand {
                protocol_version: UpdateProtocolVersion::CURRENT,
                authority_epoch: 4,
                version: "1.4.0".to_owned(),
                cause: DeferralCause::UserPostponed,
            }
        ))
        .unwrap(),
        committed()
    );
    // Preparing transfers and retains; it does not replace.
    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_prepare(
            window.as_ref().clone(),
            app.state(),
            prepare_command(),
        ))
        .unwrap(),
        committed()
    );
    // A refused apply still answers. The caller gets the reason and the state
    // as it remains, not an adapter error.
    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_apply(
            window.as_ref().clone(),
            app.state(),
            UpdateApplyCommand {
                protocol_version: UpdateProtocolVersion::CURRENT,
                authority_epoch: 4,
                version: "1.4.0".to_owned(),
                digest: "ab".repeat(32),
            }
        ))
        .unwrap(),
        rejected()
    );
    assert_eq!(
        tauri::async_runtime::block_on(longhorn_update_cancel(
            window.as_ref().clone(),
            app.state(),
            UpdateCancelCommand {
                protocol_version: UpdateProtocolVersion::CURRENT,
                authority_epoch: 4,
            }
        ))
        .unwrap(),
        committed()
    );

    assert_eq!(
        *calls.lock().unwrap(),
        [
            "snapshot:settings",
            "check:settings",
            "select_channel:settings",
            "defer:settings",
            "prepare:settings",
            "complete_prepare:settings",
            "apply:settings",
            "cancel:settings",
        ]
    );
    assert_eq!(fetch.calls.load(Ordering::SeqCst), 1);
    let events = events.lock().unwrap();
    assert!(events.iter().all(|event| event.authority_epoch == 4));
    assert_eq!(
        events.iter().map(|event| event.kind).collect::<Vec<_>>(),
        [
            UpdateChangedKind::Checked,
            UpdateChangedKind::ChannelSelected,
            UpdateChangedKind::Deferred,
            UpdateChangedKind::Progressed,
            UpdateChangedKind::Progressed,
        ]
    );
}

#[test]
fn ipc_prepare_reports_progress_only_to_the_request_channel() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/update/protocol-v1.json")).unwrap();
    let expected = fixture["progressEvent"].clone();
    let service = Arc::new(UpdateHandlerAssembly::new(
        Authority::new(Arc::new(Mutex::new(Vec::new()))),
        Arc::new(Fetch::reporting(vec![FetchProgress::of(27, 54)])),
    ));
    let messages = Arc::new(Mutex::new(Vec::new()));
    let received = Arc::clone(&messages);
    let app = tauri::test::mock_builder()
        .invoke_handler(tauri::generate_handler![
            longhorn_tauri_update::longhorn_update_snapshot,
            longhorn_tauri_update::longhorn_update_prepare
        ])
        .channel_interceptor(move |webview, callback, _, body| {
            assert_eq!(webview.label(), "settings");
            received.lock().unwrap().push((
                callback,
                body.clone().deserialize::<serde_json::Value>().unwrap(),
            ));
            true
        })
        .manage(TauriUpdateState::new(service))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::default())
        .build()
        .unwrap();
    let ui: &tauri::Webview<tauri::test::MockRuntime> = window.as_ref();
    let child = ui
        .window()
        .add_child(
            tauri::webview::WebviewBuilder::new("preview-island", WebviewUrl::default()),
            tauri::LogicalPosition::new(0., 0.),
            tauri::LogicalSize::new(100., 100.),
        )
        .unwrap();
    assert!(app.get_webview_window("settings").is_none());
    let events = Arc::new(Mutex::new(Vec::new()));
    let received = Arc::clone(&events);
    // Watch the retired route without declaring it as a current event.
    let (namespace, _) = UPDATE_CHANGED_EVENT.rsplit_once('/').unwrap();
    app.listen(format!("{namespace}/progress"), move |event| {
        received
            .lock()
            .unwrap()
            .push(serde_json::from_str::<serde_json::Value>(event.payload()).unwrap());
    });
    let invoke = |webview: &tauri::Webview<tauri::test::MockRuntime>, command: &str, body| {
        tauri::test::get_ipc_response(
            &std::borrow::Cow::Borrowed(webview),
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(1),
                error: tauri::ipc::CallbackFn(2),
                url: "tauri://localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    };

    assert_eq!(
        invoke(ui, "longhorn_update_snapshot", serde_json::json!({})).unwrap(),
        serde_json::json!(snapshot())
    );
    assert_eq!(
        invoke(
            ui,
            "longhorn_update_prepare",
            serde_json::json!({
                "command": fixture["prepareCommand"],
                "onProgress": "__CHANNEL__:42"
            })
        )
        .unwrap(),
        serde_json::json!(committed())
    );
    assert!(events.lock().unwrap().is_empty());
    assert_eq!(
        *messages.lock().unwrap(),
        [(tauri::ipc::CallbackFn(42), expected)]
    );

    assert_eq!(
        invoke(
            ui,
            "longhorn_update_prepare",
            serde_json::json!({ "command": fixture["prepareCommand"] })
        )
        .unwrap(),
        serde_json::json!(committed())
    );
    assert!(events.lock().unwrap().is_empty());
    for (command, body) in [
        ("longhorn_update_snapshot", serde_json::json!({})),
        (
            "longhorn_update_prepare",
            serde_json::json!({
                "command": fixture["prepareCommand"],
                "onProgress": "__CHANNEL__:42"
            }),
        ),
    ] {
        let error: UpdateHostError =
            serde_json::from_value(invoke(&child, command, body).unwrap_err()).unwrap();
        assert_eq!(
            error.code,
            longhorn_tauri_update::UpdateHostErrorCode::AuthorityUnavailable
        );
        assert!(!error.retryable);
        assert!(error.message.contains("preview-island"));
    }
    assert_eq!(messages.lock().unwrap().len(), 1);
}

#[test]
fn serialized_service_returns_the_committed_outcome() {
    let fetch = Arc::new(Fetch::reporting(Vec::new()));
    let service =
        UpdateHandlerAssembly::new(Authority::new(Arc::new(Mutex::new(Vec::new()))), fetch);

    let outcome: UpdateOutcomeProjection = serde_json::from_slice(
        &serde_json::to_vec(&service.check("settings", check_command()).unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(outcome, committed());
}

/// A rejection leaves the state as it was, so there is nothing to invalidate
/// and a consumer that refetched on one would be refetching for nothing.
#[test]
fn a_rejected_outcome_publishes_no_invalidation_hint() {
    assert!(update_changed_event(&rejected(), UpdateChangedKind::Progressed).is_none());
}

/// The adapter never widens a caller. Every command reads the window label
/// and passes it through, so a window's own identity is what authorizes it.
#[test]
fn every_command_passes_the_caller_through_unchanged() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let fetch = Arc::new(Fetch::reporting(Vec::new()));
    let service = UpdateHandlerAssembly::new(Authority::new(calls.clone()), fetch);

    drop(service.snapshot("main"));
    drop(service.prepare("main", prepare_command(), &mut |_| {}));
    drop(service.apply(
        "main",
        UpdateApplyCommand {
            protocol_version: UpdateProtocolVersion::CURRENT,
            authority_epoch: 4,
            version: "1.4.0".to_owned(),
            digest: "ab".repeat(32),
        },
    ));

    assert_eq!(
        *calls.lock().unwrap(),
        [
            "snapshot:main",
            "prepare:main",
            "complete_prepare:main",
            "apply:main",
        ]
    );
}

/// Progress leaves through the assembly while the transfer runs, and carries
/// the epoch the transfer was started under.
#[test]
fn progress_is_reported_out_of_band_with_its_epoch() {
    let fetch = Arc::new(Fetch::reporting(vec![
        FetchProgress::of(5, 20),
        FetchProgress::of(20, 20),
    ]));
    let service =
        UpdateHandlerAssembly::new(Authority::new(Arc::new(Mutex::new(Vec::new()))), fetch);

    let mut observed: Vec<UpdateProgressEvent> = Vec::new();
    let outcome = service
        .prepare("settings", prepare_command(), &mut |event| {
            observed.push(event)
        })
        .unwrap();

    assert_eq!(observed.len(), 2);
    assert!(observed.iter().all(|event| event.authority_epoch == 4));
    assert_eq!(
        observed.last().unwrap().progress,
        UpdateProgressProjection::Downloading {
            received: 20,
            expected: Some(20),
            fraction: Some(1.0),
        }
    );
    assert!(matches!(outcome, UpdateOutcomeProjection::Committed { .. }));
}

/// The point of splitting prepare: the authority lock is released for the
/// transfer. Reading the snapshot while the transfer is blocked would deadlock
/// if the assembly still held it, so the read gets a watchdog.
#[test]
fn the_authority_lock_is_not_held_across_the_transfer() {
    let fetch = Arc::new(BlockingFetch {
        entered: Signal::new(),
        release: Signal::new(),
        reports: vec![FetchProgress::of(1, 2)],
    });
    let service = UpdateHandlerAssembly::new(
        Authority::new(Arc::new(Mutex::new(Vec::new()))),
        fetch.clone(),
    );

    std::thread::scope(|scope| {
        let service = &service;
        let preparing =
            scope.spawn(move || service.prepare("settings", prepare_command(), &mut |_| {}));
        fetch.entered.wait();

        // The transfer is on the stack. If the lock were held across it, this
        // read would block until the release below rather than answer now.
        let (sender, receiver) = std::sync::mpsc::channel();
        scope.spawn(move || {
            let _ = sender.send(service.snapshot("other").is_ok());
        });
        let readable = receiver.recv_timeout(std::time::Duration::from_secs(30));

        // Release first so a failed read still tears the scope down cleanly.
        fetch.release.raise();
        let outcome = preparing.join().unwrap().unwrap();
        assert!(matches!(outcome, UpdateOutcomeProjection::Committed { .. }));
        assert!(
            readable.expect("the authority lock is released during the transfer"),
            "the state is readable while the transfer runs"
        );
    });
}

#[test]
fn an_in_flight_publication_finishes_before_cancel_commits() {
    use std::sync::mpsc::{RecvTimeoutError, channel};
    use std::time::Duration;

    let calls = Arc::new(Mutex::new(Vec::new()));
    let service = UpdateHandlerAssembly::new(
        Authority::new(Arc::clone(&calls)),
        Arc::new(Fetch::reporting(vec![FetchProgress::of(1, 2)])),
    );
    let entered = Signal::new();
    let emit = Signal::new();
    let cancelling = Signal::new();

    std::thread::scope(|scope| {
        let preparing = scope.spawn(|| {
            service.prepare("settings", prepare_command(), &mut |_| {
                entered.raise();
                emit.wait();
                calls.lock().unwrap().push("published".to_owned());
            })
        });
        entered.wait();

        let (finished, result) = channel();
        let service = &service;
        let cancelling = &cancelling;
        let cancel = scope.spawn(move || {
            cancelling.raise();
            let outcome = service.cancel(
                "settings",
                UpdateCancelCommand {
                    protocol_version: UpdateProtocolVersion::CURRENT,
                    authority_epoch: 4,
                },
            );
            finished.send(outcome).unwrap();
        });
        cancelling.wait();
        let while_publishing = result.recv_timeout(Duration::from_millis(100));
        emit.raise();

        preparing.join().unwrap().unwrap();
        cancel.join().unwrap();
        assert_eq!(
            while_publishing,
            Err(RecvTimeoutError::Timeout),
            "cancellation completed while the admitted report was paused in its sink"
        );
        assert_eq!(result.try_recv().unwrap().unwrap(), committed());
        let calls = calls.lock().unwrap();
        let published = calls.iter().position(|call| call == "published").unwrap();
        let cancelled = calls
            .iter()
            .position(|call| call == "cancel:settings")
            .unwrap();
        assert!(
            published < cancelled,
            "publication must precede cancel: {calls:?}"
        );
    });
}

#[test]
fn cancel_and_channel_switch_suppress_further_reports() {
    for switch_channel in [false, true] {
        let fetch = Arc::new(BlockingFetch {
            entered: Signal::new(),
            release: Signal::new(),
            reports: vec![FetchProgress::of(1, 2)],
        });
        let service = UpdateHandlerAssembly::new(
            Authority::new(Arc::new(Mutex::new(Vec::new()))),
            fetch.clone(),
        );

        std::thread::scope(|scope| {
            let preparing = scope.spawn(|| {
                let mut events = Vec::new();
                service
                    .prepare("settings", prepare_command(), &mut |event| {
                        events.push(event)
                    })
                    .unwrap();
                events
            });
            fetch.entered.wait();
            let outcome = if switch_channel {
                service.select_channel(
                    "settings",
                    UpdateSelectChannelCommand {
                        protocol_version: UpdateProtocolVersion::CURRENT,
                        authority_epoch: 4,
                        channel: Channel::Beta,
                    },
                )
            } else {
                service.cancel(
                    "settings",
                    UpdateCancelCommand {
                        protocol_version: UpdateProtocolVersion::CURRENT,
                        authority_epoch: 4,
                    },
                )
            };
            fetch.release.raise();
            assert!(matches!(
                outcome.unwrap(),
                UpdateOutcomeProjection::Committed { .. }
            ));
            assert!(
                preparing.join().unwrap().is_empty(),
                "late report after switch_channel={switch_channel}"
            );
        });
    }
}

#[test]
fn only_the_new_prepare_reports_at_the_same_epoch() {
    struct ConcurrentFetch {
        calls: AtomicUsize,
        transfers: [BlockingFetch; 2],
    }

    impl ArtifactFetch for ConcurrentFetch {
        fn fetch(
            &self,
            request: &SourceRequest,
            limit: u64,
            report: &mut dyn FnMut(FetchProgress),
        ) -> Result<Vec<u8>, FetchError> {
            let index = self.calls.fetch_add(1, Ordering::Relaxed);
            self.transfers[index].fetch(request, limit, report)
        }
    }

    let fetch = Arc::new(ConcurrentFetch {
        calls: AtomicUsize::new(0),
        transfers: std::array::from_fn(|_| BlockingFetch {
            entered: Signal::new(),
            release: Signal::new(),
            reports: vec![FetchProgress::of(1, 2)],
        }),
    });
    let service = UpdateHandlerAssembly::new(
        Authority::new(Arc::new(Mutex::new(Vec::new()))),
        fetch.clone(),
    );
    let prepare = || {
        let mut events = Vec::new();
        service
            .prepare("settings", prepare_command(), &mut |event| {
                events.push(event)
            })
            .unwrap();
        events
    };
    let [first, second] = &fetch.transfers;
    std::thread::scope(|scope| {
        let older = scope.spawn(prepare);
        first.entered.wait();
        let newer = scope.spawn(prepare);
        second.entered.wait();

        first.release.raise();
        let older_events = older.join();
        second.release.raise();
        assert!(older_events.unwrap().is_empty());
        assert_eq!(newer.join().unwrap().len(), 1);
    });
}
