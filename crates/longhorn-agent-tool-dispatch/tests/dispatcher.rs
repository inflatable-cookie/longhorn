//! Contract 023 recording-dispatcher acceptance fixtures.

use longhorn_agent_tool_dispatch::{
    AdmittedCall, BindingStatus, CallbackFailure, CallbackResult, Cancellation, CancellationSource,
    DispatchBounds, DispatchDeadline, DispatchEffect, DispatchErrorKind, DispatchEventKind,
    DispatchFuture, DispatchInvocation, ExecutionKind, RecordingCallback, RecordingDispatcher,
    RegisteredCapability, ResultRecorder, SchemaIdentity, TrustedBinding,
};
use std::future::{Future, ready};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

fn schema(version: &str, digest: &str) -> SchemaIdentity {
    SchemaIdentity::new(version, digest).expect("fixture schema identity")
}

fn bounds(result_bytes: usize) -> DispatchBounds {
    DispatchBounds::new(8, 1, 64, result_bytes, Duration::from_secs(30)).expect("fixture bounds")
}

fn registration(
    revision: &str,
    input: SchemaIdentity,
    output: SchemaIdentity,
    kind: ExecutionKind,
) -> RegisteredCapability {
    RegisteredCapability::new(
        revision,
        "desktop/read_context",
        input,
        output,
        kind,
        DispatchEffect::Mutating,
        bounds(64),
    )
    .expect("fixture registration")
}

fn expected_registration() -> RegisteredCapability {
    registration(
        "registration-7",
        schema("1", "sha256:input"),
        schema("1", "sha256:output"),
        ExecutionKind::NativeClient,
    )
}

fn binding(
    incarnation: &str,
    workspace_generation: u64,
    task_generation: u64,
    operation_generation: u64,
) -> TrustedBinding {
    TrustedBinding::new(
        incarnation,
        workspace_generation,
        task_generation,
        operation_generation,
        "task-secret",
        "session-secret",
        "attempt-secret",
    )
    .expect("fixture binding")
}

fn expected_binding() -> TrustedBinding {
    binding("process-secret", 3, 5, 7)
}

fn invocation(
    call_id: &str,
    registration: RegisteredCapability,
    binding: TrustedBinding,
    status: BindingStatus,
) -> DispatchInvocation {
    DispatchInvocation::new(
        call_id,
        registration,
        binding,
        status,
        DispatchDeadline::active(Duration::from_secs(30)),
        b"argument-secret".to_vec(),
    )
    .expect("fixture invocation")
}

#[derive(Default)]
struct Flag(AtomicBool);

impl Flag {
    fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl CancellationSource for Flag {
    fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

fn live_cancellation() -> (Arc<Flag>, Cancellation) {
    let flag = Arc::new(Flag::default());
    (Arc::clone(&flag), Cancellation::new(flag))
}

struct CompletingCallback {
    calls: Arc<AtomicUsize>,
    payload: Vec<u8>,
}

impl RecordingCallback for CompletingCallback {
    fn invoke(
        &self,
        _call: AdmittedCall,
        _cancellation: Cancellation,
        result: ResultRecorder,
    ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let payload = self.payload.clone();
        Box::pin(ready(
            result
                .record(CallbackResult::new(schema("1", "sha256:output"), payload))
                .map_err(|_| CallbackFailure::new()),
        ))
    }
}

fn dispatcher(calls: Arc<AtomicUsize>) -> RecordingDispatcher<CompletingCallback> {
    RecordingDispatcher::new(
        expected_registration(),
        expected_binding(),
        CompletingCallback {
            calls,
            payload: b"result-secret".to_vec(),
        },
    )
}

#[test]
fn valid_call_invokes_one_callback_and_accepts_one_result() {
    let calls = Arc::new(AtomicUsize::new(0));
    let dispatcher = dispatcher(Arc::clone(&calls));
    let (_, cancellation) = live_cancellation();

    let outcome = block_on(dispatcher.dispatch(
        invocation(
            "call-1",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect("valid call settles");

    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(outcome.result().payload_for_delivery(), b"result-secret");
    assert_eq!(
        dispatcher
            .events()
            .into_iter()
            .map(|event| event.kind())
            .collect::<Vec<_>>(),
        vec![
            DispatchEventKind::Validated,
            DispatchEventKind::CallbackInvoked,
            DispatchEventKind::ResultAccepted,
        ]
    );
    let metrics = dispatcher.metrics();
    assert_eq!(metrics.callbacks, 1);
    assert_eq!(metrics.results, 1);
    assert_eq!(metrics.cancellations, 0);
}

#[test]
fn registration_schema_kind_and_binding_refusals_precede_callback() {
    let cases = [
        (
            invocation(
                "unknown-capability",
                RegisteredCapability::new(
                    "registration-7",
                    "desktop/missing",
                    schema("1", "sha256:input"),
                    schema("1", "sha256:output"),
                    ExecutionKind::NativeClient,
                    DispatchEffect::Mutating,
                    bounds(64),
                )
                .expect("candidate registration"),
                expected_binding(),
                BindingStatus::Current,
            ),
            DispatchErrorKind::UnknownCapability,
        ),
        (
            invocation(
                "stale-registration",
                registration(
                    "registration-6",
                    schema("1", "sha256:input"),
                    schema("1", "sha256:output"),
                    ExecutionKind::NativeClient,
                ),
                expected_binding(),
                BindingStatus::Current,
            ),
            DispatchErrorKind::StaleRegistration,
        ),
        (
            invocation(
                "input-version",
                registration(
                    "registration-7",
                    schema("2", "sha256:input"),
                    schema("1", "sha256:output"),
                    ExecutionKind::NativeClient,
                ),
                expected_binding(),
                BindingStatus::Current,
            ),
            DispatchErrorKind::UnsupportedSchemaVersion,
        ),
        (
            invocation(
                "output-digest",
                registration(
                    "registration-7",
                    schema("1", "sha256:input"),
                    schema("1", "sha256:foreign"),
                    ExecutionKind::NativeClient,
                ),
                expected_binding(),
                BindingStatus::Current,
            ),
            DispatchErrorKind::UnknownSchema,
        ),
        (
            invocation(
                "wrong-kind",
                registration(
                    "registration-7",
                    schema("1", "sha256:input"),
                    schema("1", "sha256:output"),
                    ExecutionKind::Mcp,
                ),
                expected_binding(),
                BindingStatus::Current,
            ),
            DispatchErrorKind::ExecutionKindMismatch,
        ),
        (
            invocation(
                "wrong-effect",
                RegisteredCapability::new(
                    "registration-7",
                    "desktop/read_context",
                    schema("1", "sha256:input"),
                    schema("1", "sha256:output"),
                    ExecutionKind::NativeClient,
                    DispatchEffect::ReadOnly,
                    bounds(64),
                )
                .expect("candidate registration"),
                expected_binding(),
                BindingStatus::Current,
            ),
            DispatchErrorKind::EffectMismatch,
        ),
        (
            invocation(
                "foreign-binding",
                expected_registration(),
                binding("foreign-process", 3, 5, 7),
                BindingStatus::Current,
            ),
            DispatchErrorKind::ForeignBinding,
        ),
        (
            invocation(
                "stale-binding",
                expected_registration(),
                binding("process-secret", 3, 5, 6),
                BindingStatus::Current,
            ),
            DispatchErrorKind::StaleBinding,
        ),
        (
            invocation(
                "revoked-binding",
                expected_registration(),
                expected_binding(),
                BindingStatus::Revoked,
            ),
            DispatchErrorKind::RevokedBinding,
        ),
    ];

    for (candidate, expected) in cases {
        let calls = Arc::new(AtomicUsize::new(0));
        let dispatcher = dispatcher(Arc::clone(&calls));
        let (_, cancellation) = live_cancellation();
        let error = block_on(dispatcher.dispatch(candidate, cancellation))
            .expect_err("candidate must fail");
        assert_eq!(error.kind(), expected);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert_eq!(dispatcher.metrics().callbacks, 0);
    }
}

#[test]
fn bounds_are_positive_and_enforced_before_callback() {
    let invalid_total = DispatchBounds::new(0, 1, 64, 64, Duration::from_secs(30))
        .expect_err("zero calls per binding must fail");
    assert_eq!(invalid_total.kind(), DispatchErrorKind::InvalidBounds);

    let invalid =
        DispatchBounds::new(8, 1, 64, 64, Duration::ZERO).expect_err("zero duration must fail");
    assert_eq!(invalid.kind(), DispatchErrorKind::InvalidBounds);

    let calls = Arc::new(AtomicUsize::new(0));
    let dispatcher = dispatcher(Arc::clone(&calls));
    let registration = RegisteredCapability::new(
        "registration-7",
        "desktop/read_context",
        schema("1", "sha256:input"),
        schema("1", "sha256:output"),
        ExecutionKind::NativeClient,
        DispatchEffect::Mutating,
        DispatchBounds::new(8, 2, 64, 64, Duration::from_secs(30)).expect("positive bounds"),
    )
    .expect("candidate registration");
    let (_, cancellation) = live_cancellation();
    let error = block_on(dispatcher.dispatch(
        invocation(
            "wide-bounds",
            registration,
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect_err("widened bounds must fail");

    assert_eq!(error.kind(), DispatchErrorKind::LimitExceeded);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn total_calls_are_bounded_by_the_producer_for_one_binding() {
    let calls = Arc::new(AtomicUsize::new(0));
    let registration = RegisteredCapability::new(
        "registration-7",
        "desktop/read_context",
        schema("1", "sha256:input"),
        schema("1", "sha256:output"),
        ExecutionKind::NativeClient,
        DispatchEffect::Mutating,
        DispatchBounds::new(2, 1, 64, 64, Duration::from_secs(30)).expect("positive bounds"),
    )
    .expect("bounded registration");
    assert_eq!(registration.bounds().max_calls_per_binding(), 2);
    let dispatcher = RecordingDispatcher::new(
        registration.clone(),
        expected_binding(),
        CompletingCallback {
            calls: Arc::clone(&calls),
            payload: b"result-secret".to_vec(),
        },
    );
    let (_, cancellation) = live_cancellation();
    for call_id in ["bounded-1", "bounded-2"] {
        block_on(dispatcher.dispatch(
            invocation(
                call_id,
                registration.clone(),
                expected_binding(),
                BindingStatus::Current,
            ),
            cancellation.clone(),
        ))
        .expect("producer-admitted call settles");
    }
    for call_number in 3..35 {
        let error = block_on(dispatcher.dispatch(
            invocation(
                &format!("bounded-{call_number}"),
                registration.clone(),
                expected_binding(),
                BindingStatus::Current,
            ),
            cancellation.clone(),
        ))
        .expect_err("producer lifetime bound must be enforced");
        assert_eq!(error.kind(), DispatchErrorKind::LimitExceeded);
    }
    assert_eq!(dispatcher.metrics().rejections, 32);
    assert_eq!(
        dispatcher
            .events()
            .iter()
            .filter(|event| event.kind()
                == DispatchEventKind::Rejected(DispatchErrorKind::LimitExceeded))
            .count(),
        1,
        "repeated call-budget refusals should be sampled"
    );
    let duplicate = block_on(dispatcher.dispatch(
        invocation(
            "bounded-1",
            registration,
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect_err("retained identity must still prevent replay");
    assert_eq!(duplicate.kind(), DispatchErrorKind::DuplicateCall);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(dispatcher.metrics().rejections, 33);
}

#[test]
fn deadline_is_live_and_bounded_before_callback() {
    let calls = Arc::new(AtomicUsize::new(0));
    let dispatcher = dispatcher(Arc::clone(&calls));
    let (_, cancellation) = live_cancellation();
    for (call_id, deadline, expected) in [
        (
            "expired-call",
            DispatchDeadline::expired(),
            DispatchErrorKind::DeadlineExceeded,
        ),
        (
            "zero-call",
            DispatchDeadline::active(Duration::ZERO),
            DispatchErrorKind::DeadlineExceeded,
        ),
        (
            "overlong-call",
            DispatchDeadline::active(Duration::from_secs(31)),
            DispatchErrorKind::LimitExceeded,
        ),
    ] {
        let candidate = DispatchInvocation::new(
            call_id,
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
            deadline,
            b"argument-secret".to_vec(),
        )
        .expect("fixture invocation");
        let error = block_on(dispatcher.dispatch(candidate, cancellation.clone()))
            .expect_err("deadline must be rejected before callback");
        assert_eq!(error.kind(), expected);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn duplicate_call_and_result_are_terminal_and_never_reinvoke() {
    let calls = Arc::new(AtomicUsize::new(0));
    let retained = Arc::new(Mutex::new(None));
    let callback = RetainingCallback {
        calls: Arc::clone(&calls),
        retained: Arc::clone(&retained),
    };
    let dispatcher =
        RecordingDispatcher::new(expected_registration(), expected_binding(), callback);
    let (_, cancellation) = live_cancellation();
    let candidate = invocation(
        "duplicate",
        expected_registration(),
        expected_binding(),
        BindingStatus::Current,
    );

    block_on(dispatcher.dispatch(candidate.clone(), cancellation.clone()))
        .expect("first call succeeds");
    let duplicate = block_on(dispatcher.dispatch(candidate, cancellation))
        .expect_err("duplicate call must fail");
    let duplicate_result = retained
        .lock()
        .expect("retained recorder lock")
        .as_ref()
        .expect("callback retained recorder")
        .record(CallbackResult::new(
            schema("1", "sha256:output"),
            b"second".to_vec(),
        ))
        .expect_err("second result must fail");

    assert_eq!(duplicate.kind(), DispatchErrorKind::DuplicateCall);
    assert_eq!(duplicate_result.kind(), DispatchErrorKind::DuplicateResult);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(dispatcher.metrics().callbacks, 1);
    assert_eq!(dispatcher.metrics().results, 1);
}

struct RetainingCallback {
    calls: Arc<AtomicUsize>,
    retained: Arc<Mutex<Option<ResultRecorder>>>,
}

impl RecordingCallback for RetainingCallback {
    fn invoke(
        &self,
        _call: AdmittedCall,
        _cancellation: Cancellation,
        result: ResultRecorder,
    ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        *self.retained.lock().expect("retained recorder lock") = Some(result.clone());
        Box::pin(ready(
            result
                .record(CallbackResult::new(
                    schema("1", "sha256:output"),
                    b"result-secret".to_vec(),
                ))
                .map_err(|_| CallbackFailure::new()),
        ))
    }
}

struct CancellationCallback {
    calls: Arc<AtomicUsize>,
    observations: Arc<AtomicUsize>,
    retained: Arc<Mutex<Option<ResultRecorder>>>,
}

impl RecordingCallback for CancellationCallback {
    fn invoke(
        &self,
        _call: AdmittedCall,
        cancellation: Cancellation,
        result: ResultRecorder,
    ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        *self.retained.lock().expect("retained recorder lock") = Some(result.clone());
        Box::pin(WaitForCancellation {
            cancellation,
            result,
            observations: Arc::clone(&self.observations),
        })
    }
}

struct WaitForCancellation {
    cancellation: Cancellation,
    result: ResultRecorder,
    observations: Arc<AtomicUsize>,
}

impl Future for WaitForCancellation {
    type Output = Result<(), CallbackFailure>;

    fn poll(self: Pin<&mut Self>, _context: &mut Context<'_>) -> Poll<Self::Output> {
        if !self.cancellation.is_cancelled() {
            return Poll::Pending;
        }
        self.observations.fetch_add(1, Ordering::SeqCst);
        let rejection = self.result.record(CallbackResult::new(
            schema("1", "sha256:output"),
            b"must-not-land".to_vec(),
        ));
        assert_eq!(
            rejection.expect_err("cancellation wins").kind(),
            DispatchErrorKind::Cancelled
        );
        Poll::Ready(Ok(()))
    }
}

#[test]
fn cancellation_reaches_in_flight_callback_once_and_blocks_late_result() {
    let calls = Arc::new(AtomicUsize::new(0));
    let observations = Arc::new(AtomicUsize::new(0));
    let retained = Arc::new(Mutex::new(None));
    let callback = CancellationCallback {
        calls: Arc::clone(&calls),
        observations: Arc::clone(&observations),
        retained: Arc::clone(&retained),
    };
    let dispatcher =
        RecordingDispatcher::new(expected_registration(), expected_binding(), callback);
    let (flag, cancellation) = live_cancellation();
    let mut future = dispatcher.dispatch(
        invocation(
            "cancelled",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    );
    let mut context = Context::from_waker(Waker::noop());

    assert!(matches!(future.as_mut().poll(&mut context), Poll::Pending));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    flag.cancel();
    let error = match future.as_mut().poll(&mut context) {
        Poll::Ready(Err(error)) => error,
        other => panic!("cancelled dispatch must settle, got {other:?}"),
    };
    let late = retained
        .lock()
        .expect("retained recorder lock")
        .as_ref()
        .expect("callback retained recorder")
        .record(CallbackResult::new(
            schema("1", "sha256:output"),
            b"late".to_vec(),
        ))
        .expect_err("late result must fail");

    assert_eq!(error.kind(), DispatchErrorKind::Cancelled);
    assert_eq!(late.kind(), DispatchErrorKind::PostTerminalResult);
    assert_eq!(observations.load(Ordering::SeqCst), 1);
    assert_eq!(dispatcher.metrics().callbacks, 1);
    assert_eq!(dispatcher.metrics().cancellations, 1);
    assert_eq!(dispatcher.metrics().results, 0);
}

#[test]
fn deadline_overrun_during_callback_fails_with_deadline_exceeded() {
    struct PendingThenComplete {
        calls: Arc<AtomicUsize>,
        retained: Arc<Mutex<Option<ResultRecorder>>>,
    }

    impl RecordingCallback for PendingThenComplete {
        fn invoke(
            &self,
            call: AdmittedCall,
            _cancellation: Cancellation,
            result: ResultRecorder,
        ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if call.call_id() == "slow-call" {
                *self.retained.lock().expect("retained recorder lock") = Some(result);
                return Box::pin(std::future::pending());
            }
            Box::pin(ready(
                result
                    .record(CallbackResult::new(
                        schema("1", "sha256:output"),
                        b"after-overrun".to_vec(),
                    ))
                    .map_err(|_| CallbackFailure::new()),
            ))
        }
    }

    let calls = Arc::new(AtomicUsize::new(0));
    let retained = Arc::new(Mutex::new(None));
    let dispatcher = RecordingDispatcher::new(
        expected_registration(),
        expected_binding(),
        PendingThenComplete {
            calls: Arc::clone(&calls),
            retained: Arc::clone(&retained),
        },
    );
    let (_, cancellation) = live_cancellation();
    let candidate = DispatchInvocation::new(
        "slow-call",
        expected_registration(),
        expected_binding(),
        BindingStatus::Current,
        DispatchDeadline::active(Duration::from_millis(25)),
        b"argument-secret".to_vec(),
    )
    .expect("fixture invocation");

    // Uses a park-and-wake executor (not busy-polling): an idle callback that
    // never wakes must still be woken by the dispatcher's deadline timer.
    let error = block_on_parked(dispatcher.dispatch(candidate, cancellation.clone()))
        .expect_err("overrun callback must fail with DeadlineExceeded");
    assert_eq!(error.kind(), DispatchErrorKind::DeadlineExceeded);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(dispatcher.metrics().results, 0);

    // Late result on the overrun call is rejected as post-terminal.
    let late = retained
        .lock()
        .expect("retained recorder lock")
        .as_ref()
        .expect("callback retained recorder")
        .record(CallbackResult::new(
            schema("1", "sha256:output"),
            b"late".to_vec(),
        ))
        .expect_err("late result after deadline must fail");
    assert_eq!(late.kind(), DispatchErrorKind::PostTerminalResult);

    // Active slot (max_outstanding_calls = 1) was released on expiry.
    let next = block_on_parked(dispatcher.dispatch(
        invocation(
            "after-overrun",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect("subsequent call admitted after deadline expiry");
    assert_eq!(next.result().payload_for_delivery(), b"after-overrun");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn waker_replacement_between_polls_still_wakes_callback_at_deadline() {
    struct AlwaysPending;

    impl RecordingCallback for AlwaysPending {
        fn invoke(
            &self,
            _call: AdmittedCall,
            _cancellation: Cancellation,
            _result: ResultRecorder,
        ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
            Box::pin(std::future::pending())
        }
    }

    let dispatcher =
        RecordingDispatcher::new(expected_registration(), expected_binding(), AlwaysPending);
    let (_, cancellation) = live_cancellation();
    let candidate = DispatchInvocation::new(
        "waker-replace",
        expected_registration(),
        expected_binding(),
        BindingStatus::Current,
        DispatchDeadline::active(Duration::from_millis(25)),
        b"argument-secret".to_vec(),
    )
    .expect("fixture invocation");

    let mut future = dispatcher.dispatch(candidate, cancellation);
    // First poll registers a noop waker; second poll replaces it with a real
    // park-and-wake waker, which must still wake when the deadline elapses.
    let mut noop_cx = Context::from_waker(Waker::noop());
    assert!(matches!(future.as_mut().poll(&mut noop_cx), Poll::Pending));

    let error = block_on_parked(future)
        .expect_err("re-registered waker must still wake on deadline expiry");
    assert_eq!(error.kind(), DispatchErrorKind::DeadlineExceeded);
}

#[test]
fn deadline_expiring_before_first_poll_rejects_without_invoking_callback() {
    let calls = Arc::new(AtomicUsize::new(0));
    let dispatcher = dispatcher(Arc::clone(&calls));
    let (_, cancellation) = live_cancellation();
    let candidate = DispatchInvocation::new(
        "delayed-poll-call",
        expected_registration(),
        expected_binding(),
        BindingStatus::Current,
        DispatchDeadline::active(Duration::from_millis(20)),
        b"argument-secret".to_vec(),
    )
    .expect("fixture invocation");

    let future = dispatcher.dispatch(candidate, cancellation.clone());
    std::thread::sleep(Duration::from_millis(35));

    let error = block_on_parked(future)
        .expect_err("call whose deadline elapsed before polling must fail typed");
    assert_eq!(error.kind(), DispatchErrorKind::DeadlineExceeded);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert_eq!(dispatcher.metrics().callbacks, 0);

    // Capacity (max_outstanding_calls = 1) remains available for the next call.
    let next = block_on_parked(dispatcher.dispatch(
        invocation(
            "after-pre-poll-expiry",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect("next call admitted after pre-poll timeout");
    assert_eq!(next.result().payload_for_delivery(), b"result-secret");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn unrepresentable_deadline_fails_typed_without_panicking() {
    let calls = Arc::new(AtomicUsize::new(0));
    let wide = RegisteredCapability::new(
        "registration-7",
        "desktop/read_context",
        schema("1", "sha256:input"),
        schema("1", "sha256:output"),
        ExecutionKind::NativeClient,
        DispatchEffect::Mutating,
        DispatchBounds::new(8, 1, 64, 64, Duration::MAX).expect("positive bounds"),
    )
    .expect("wide registration");
    let dispatcher = RecordingDispatcher::new(
        wide.clone(),
        expected_binding(),
        CompletingCallback {
            calls: Arc::clone(&calls),
            payload: b"ok".to_vec(),
        },
    );
    let (_, cancellation) = live_cancellation();
    let candidate = DispatchInvocation::new(
        "overflow-deadline",
        wide,
        expected_binding(),
        BindingStatus::Current,
        DispatchDeadline::active(Duration::MAX),
        b"argument-secret".to_vec(),
    )
    .expect("fixture invocation");

    let error = block_on_parked(dispatcher.dispatch(candidate, cancellation))
        .expect_err("overflowing Instant::checked_add must fail typed");
    assert_eq!(error.kind(), DispatchErrorKind::LimitExceeded);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn recording_result_keeps_capacity_occupied_until_callback_finishes() {
    struct RecordThenSuspend {
        calls: Arc<AtomicUsize>,
        release: Arc<AtomicBool>,
    }

    struct WaitForRelease(Arc<AtomicBool>);

    impl Future for WaitForRelease {
        type Output = Result<(), CallbackFailure>;

        fn poll(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Self::Output> {
            if self.0.load(Ordering::SeqCst) {
                Poll::Ready(Ok(()))
            } else {
                Poll::Pending
            }
        }
    }

    impl RecordingCallback for RecordThenSuspend {
        fn invoke(
            &self,
            call: AdmittedCall,
            _cancellation: Cancellation,
            result: ResultRecorder,
        ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            result
                .record(CallbackResult::new(
                    schema("1", "sha256:output"),
                    call.call_id().as_bytes().to_vec(),
                ))
                .expect("first result accepted");
            if call.call_id() == "suspend-after-record" {
                Box::pin(WaitForRelease(Arc::clone(&self.release)))
            } else {
                Box::pin(ready(Ok(())))
            }
        }
    }

    let calls = Arc::new(AtomicUsize::new(0));
    let release = Arc::new(AtomicBool::new(false));
    // expected_registration() has max_outstanding_calls = 1.
    let dispatcher = RecordingDispatcher::new(
        expected_registration(),
        expected_binding(),
        RecordThenSuspend {
            calls: Arc::clone(&calls),
            release: Arc::clone(&release),
        },
    );
    let (_, cancellation) = live_cancellation();

    let mut first = dispatcher.dispatch(
        invocation(
            "suspend-after-record",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation.clone(),
    );
    let mut context = Context::from_waker(Waker::noop());
    assert!(matches!(first.as_mut().poll(&mut context), Poll::Pending));
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // Result was recorded, but callback is still suspended: capacity must stay occupied.
    let second_err = block_on(dispatcher.dispatch(
        invocation(
            "concurrent-call",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation.clone(),
    ))
    .expect_err("max_outstanding_calls = 1 must still hold while callback is suspended");
    assert_eq!(second_err.kind(), DispatchErrorKind::LimitExceeded);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // Once the first callback finishes, the outcome returns and capacity is released.
    release.store(true, Ordering::SeqCst);
    let first_outcome = match first.as_mut().poll(&mut context) {
        Poll::Ready(Ok(outcome)) => outcome,
        other => panic!("expected completed outcome, got {other:?}"),
    };
    assert_eq!(
        first_outcome.result().payload_for_delivery(),
        b"suspend-after-record"
    );

    let third = block_on(dispatcher.dispatch(
        invocation(
            "after-release",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect("capacity freed once callback finished");
    assert_eq!(third.result().payload_for_delivery(), b"after-release");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn dropping_dispatch_future_mid_callback_frees_active_capacity_and_blocks_late_result() {
    struct DropThenComplete {
        calls: Arc<AtomicUsize>,
        retained: Arc<Mutex<Option<ResultRecorder>>>,
    }

    impl RecordingCallback for DropThenComplete {
        fn invoke(
            &self,
            call: AdmittedCall,
            _cancellation: Cancellation,
            result: ResultRecorder,
        ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if call.call_id() == "dropped-call" {
                *self.retained.lock().expect("retained recorder lock") = Some(result);
                return Box::pin(std::future::pending());
            }
            Box::pin(ready(
                result
                    .record(CallbackResult::new(
                        schema("1", "sha256:output"),
                        b"second-ok".to_vec(),
                    ))
                    .map_err(|_| CallbackFailure::new()),
            ))
        }
    }

    let calls = Arc::new(AtomicUsize::new(0));
    let retained = Arc::new(Mutex::new(None));
    // expected_registration() has max_outstanding_calls = 1.
    let dispatcher = RecordingDispatcher::new(
        expected_registration(),
        expected_binding(),
        DropThenComplete {
            calls: Arc::clone(&calls),
            retained: Arc::clone(&retained),
        },
    );
    let (_, cancellation) = live_cancellation();

    {
        let mut future = dispatcher.dispatch(
            invocation(
                "dropped-call",
                expected_registration(),
                expected_binding(),
                BindingStatus::Current,
            ),
            cancellation.clone(),
        );
        let mut context = Context::from_waker(Waker::noop());
        assert!(matches!(future.as_mut().poll(&mut context), Poll::Pending));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        // Drop `future` mid-callback here.
    }

    // Late result on the dropped call must fail as post-terminal.
    let late = retained
        .lock()
        .expect("retained recorder lock")
        .as_ref()
        .expect("callback retained recorder")
        .record(CallbackResult::new(
            schema("1", "sha256:output"),
            b"late".to_vec(),
        ))
        .expect_err("late result on dropped call must fail");
    assert_eq!(late.kind(), DispatchErrorKind::PostTerminalResult);

    // Replaying the dropped call_id is still refused as DuplicateCall.
    let replay = block_on(dispatcher.dispatch(
        invocation(
            "dropped-call",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation.clone(),
    ))
    .expect_err("dropped call_id must not be replayable");
    assert_eq!(replay.kind(), DispatchErrorKind::DuplicateCall);

    // Capacity (max_outstanding_calls = 1) was freed: a new call succeeds.
    let outcome = block_on(dispatcher.dispatch(
        invocation(
            "follow-up-call",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation,
    ))
    .expect("capacity must be freed after dropping the prior dispatch future");
    assert_eq!(outcome.result().payload_for_delivery(), b"second-ok");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn diagnostics_and_debug_output_are_redacted() {
    let calls = Arc::new(AtomicUsize::new(0));
    let dispatcher = dispatcher(calls);
    let candidate = invocation(
        "call-secret",
        expected_registration(),
        expected_binding(),
        BindingStatus::Revoked,
    );
    let rendered = format!("{candidate:?} {dispatcher:?}");
    for protected in [
        "argument-secret",
        "process-secret",
        "task-secret",
        "session-secret",
        "attempt-secret",
        "call-secret",
    ] {
        assert!(!rendered.contains(protected));
    }

    let (_, cancellation) = live_cancellation();
    let error = block_on(dispatcher.dispatch(candidate, cancellation))
        .expect_err("revoked binding must fail");
    let diagnostic = error.diagnostic();
    let evidence = format!(
        "{} {} {:?}",
        diagnostic.code(),
        diagnostic.message(),
        dispatcher.events()
    );
    for protected in [
        "argument-secret",
        "process-secret",
        "task-secret",
        "session-secret",
        "attempt-secret",
        "call-secret",
    ] {
        assert!(!evidence.contains(protected));
    }
}

#[test]
fn pre_cancelled_mutating_call_never_invokes_callback_or_consumes_budget() {
    let calls = Arc::new(AtomicUsize::new(0));
    let single_call_registration = RegisteredCapability::new(
        "registration-7",
        "desktop/read_context",
        schema("1", "sha256:input"),
        schema("1", "sha256:output"),
        ExecutionKind::NativeClient,
        DispatchEffect::Mutating,
        DispatchBounds::new(1, 1, 64, 64, Duration::from_secs(30)).expect("positive bounds"),
    )
    .expect("registration");
    let dispatcher = RecordingDispatcher::new(
        single_call_registration.clone(),
        expected_binding(),
        CompletingCallback {
            calls: Arc::clone(&calls),
            payload: b"result-secret".to_vec(),
        },
    );

    let (flag, pre_cancelled) = live_cancellation();
    flag.cancel();
    let error = block_on(dispatcher.dispatch(
        invocation(
            "already-cancelled",
            single_call_registration.clone(),
            expected_binding(),
            BindingStatus::Current,
        ),
        pre_cancelled,
    ))
    .expect_err("pre-cancelled call must be rejected before callback");

    assert_eq!(error.kind(), DispatchErrorKind::Cancelled);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let metrics = dispatcher.metrics();
    assert_eq!(metrics.callbacks, 0);
    assert_eq!(metrics.cancellations, 0);
    assert_eq!(metrics.rejections, 1);
    assert_eq!(
        dispatcher
            .events()
            .into_iter()
            .map(|event| event.kind())
            .collect::<Vec<_>>(),
        vec![DispatchEventKind::Rejected(DispatchErrorKind::Cancelled)]
    );

    // The single-call per-binding budget must still be available for an active call.
    let (_, fresh_cancellation) = live_cancellation();
    let outcome = block_on(dispatcher.dispatch(
        invocation(
            "uncancelled-call",
            single_call_registration,
            expected_binding(),
            BindingStatus::Current,
        ),
        fresh_cancellation,
    ))
    .expect("pre-cancelled call must not consume per-binding budget");
    assert_eq!(outcome.result().payload_for_delivery(), b"result-secret");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(dispatcher.metrics().callbacks, 1);
    assert_eq!(dispatcher.metrics().results, 1);
}

#[test]
fn repeated_rejections_of_any_kind_sample_events_while_counting_metrics() {
    let calls = Arc::new(AtomicUsize::new(0));
    let retained = Arc::new(Mutex::new(None));
    let dispatcher = RecordingDispatcher::new(
        expected_registration(),
        expected_binding(),
        RetainingCallback {
            calls: Arc::clone(&calls),
            retained: Arc::clone(&retained),
        },
    );
    let (_, cancellation) = live_cancellation();

    // Admit one call so we can also exercise DuplicateCall and DuplicateResult.
    block_on(dispatcher.dispatch(
        invocation(
            "seeded-call",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
        ),
        cancellation.clone(),
    ))
    .expect("seeded call succeeds");

    let stale_reg = registration(
        "registration-6",
        schema("1", "sha256:input"),
        schema("1", "sha256:output"),
        ExecutionKind::NativeClient,
    );
    let recorder = retained
        .lock()
        .expect("retained recorder lock")
        .as_ref()
        .expect("callback retained recorder")
        .clone();

    for _ in 0..20 {
        let stale = block_on(dispatcher.dispatch(
            invocation(
                "stale-reg",
                stale_reg.clone(),
                expected_binding(),
                BindingStatus::Current,
            ),
            cancellation.clone(),
        ))
        .expect_err("stale registration fails");
        assert_eq!(stale.kind(), DispatchErrorKind::StaleRegistration);

        let dup_call = block_on(dispatcher.dispatch(
            invocation(
                "seeded-call",
                expected_registration(),
                expected_binding(),
                BindingStatus::Current,
            ),
            cancellation.clone(),
        ))
        .expect_err("duplicate call fails");
        assert_eq!(dup_call.kind(), DispatchErrorKind::DuplicateCall);

        let oversized_args = DispatchInvocation::new(
            "oversized-args",
            expected_registration(),
            expected_binding(),
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_secs(30)),
            vec![b'x'; 65],
        )
        .expect("oversized invocation");
        let limit = block_on(dispatcher.dispatch(oversized_args, cancellation.clone()))
            .expect_err("oversized arguments fail");
        assert_eq!(limit.kind(), DispatchErrorKind::LimitExceeded);

        let dup_result = recorder
            .record(CallbackResult::new(
                schema("1", "sha256:output"),
                b"extra".to_vec(),
            ))
            .expect_err("duplicate result fails");
        assert_eq!(dup_result.kind(), DispatchErrorKind::DuplicateResult);
    }

    assert_eq!(dispatcher.metrics().rejections, 80);
    let events = dispatcher.events();
    for kind in [
        DispatchErrorKind::StaleRegistration,
        DispatchErrorKind::DuplicateCall,
        DispatchErrorKind::LimitExceeded,
        DispatchErrorKind::DuplicateResult,
    ] {
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind() == DispatchEventKind::Rejected(kind))
                .count(),
            1,
            "expected one sampled rejection event for {kind:?}"
        );
    }
    let sequences = events
        .iter()
        .map(|event| event.sequence())
        .collect::<Vec<_>>();
    assert_eq!(sequences, (1..=events.len() as u64).collect::<Vec<_>>());
}

struct ThreadWake(std::thread::Thread);

impl std::task::Wake for ThreadWake {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.0.unpark();
    }
}

fn block_on_parked<T>(mut future: DispatchFuture<'_, T>) -> T {
    let waker = Waker::from(Arc::new(ThreadWake(std::thread::current())));
    let mut context = Context::from_waker(&waker);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => std::thread::park(),
        }
    }
}

fn block_on<T>(mut future: DispatchFuture<'_, T>) -> T {
    let mut context = Context::from_waker(Waker::noop());
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return value,
            Poll::Pending => std::thread::yield_now(),
        }
    }
}
