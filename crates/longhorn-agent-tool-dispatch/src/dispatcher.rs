//! Validation-first recording dispatcher.

use crate::{
    AdmittedCall, BindingStatus, CallbackFailure, CallbackResult, Cancellation, DispatchDeadline,
    DispatchEffect, DispatchError, DispatchErrorKind, DispatchEvent, DispatchEventKind,
    DispatchInvocation, DispatchMetrics, DispatchOutcome, RegisteredCapability, SchemaIdentity,
    TrustedBinding,
};
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};
use std::thread;
use std::time::{Duration, Instant};

/// Sendable future returned by callback and dispatcher ports.
pub type DispatchFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Consumer-owned callback invoked only after one call passes every check.
pub trait RecordingCallback: Send + Sync {
    /// Handles one admitted call and records exactly one result.
    ///
    /// Returning `Ok(())` without recording a result is a typed failure.
    fn invoke(
        &self,
        call: AdmittedCall,
        cancellation: Cancellation,
        result: ResultRecorder,
    ) -> DispatchFuture<'_, Result<(), CallbackFailure>>;
}

#[derive(Clone)]
enum Terminal {
    Result(DispatchOutcome),
    Failed(DispatchError),
}

struct DispatcherState {
    /// Calls whose callback future is currently executing or suspended.
    /// Occupancy is released only when the callback completes or its dispatch
    /// future is dropped — never early when `ResultRecorder::record` settles.
    in_flight: BTreeSet<String>,
    /// First terminal outcome per call id (kept for duplicate/post-terminal
    /// enforcement).
    terminal: BTreeMap<String, Terminal>,
    events: Vec<DispatchEvent>,
    next_sequence: u64,
    callbacks: usize,
    results: usize,
    cancellations: usize,
    rejections: usize,
    recorded_rejections: BTreeSet<DispatchErrorKind>,
}

impl DispatcherState {
    fn new() -> Self {
        Self {
            in_flight: BTreeSet::new(),
            terminal: BTreeMap::new(),
            events: Vec::new(),
            next_sequence: 1,
            callbacks: 0,
            results: 0,
            cancellations: 0,
            rejections: 0,
            recorded_rejections: BTreeSet::new(),
        }
    }

    fn record(&mut self, kind: DispatchEventKind) {
        let sequence = self.next_sequence;
        self.next_sequence = self.next_sequence.saturating_add(1);
        self.events.push(DispatchEvent::new(sequence, kind));
    }

    fn reject(&mut self, error: DispatchError) {
        self.rejections = self.rejections.saturating_add(1);
        if self.recorded_rejections.insert(error.kind()) {
            self.record(DispatchEventKind::Rejected(error.kind()));
        }
    }

    /// Records the first terminal failure for `call_id` without releasing
    /// `in_flight` occupancy (the callback may still be running).
    fn settle_failure(&mut self, call_id: &str, error: DispatchError) {
        if self.terminal.contains_key(call_id) {
            return;
        }
        self.terminal
            .insert(call_id.to_owned(), Terminal::Failed(error));
        if error.kind() == DispatchErrorKind::Cancelled {
            self.cancellations = self.cancellations.saturating_add(1);
            self.record(DispatchEventKind::Cancelled);
        } else {
            self.reject(error);
        }
    }
}

/// Bound terminal-result port passed to exactly one callback invocation.
#[derive(Clone)]
pub struct ResultRecorder {
    call_id: String,
    expected_schema: SchemaIdentity,
    max_result_bytes: usize,
    effect: DispatchEffect,
    cancellation: Cancellation,
    deadline_at: Instant,
    state: Arc<Mutex<DispatcherState>>,
}

impl ResultRecorder {
    /// Accepts the first matching bounded result for the bound call.
    ///
    /// Cancellation and deadline expiry win before result validation. A second
    /// result is rejected as duplicate; any result after cancellation,
    /// deadline expiry, or failure is rejected as post-terminal. Recording a
    /// terminal result does not release in-flight callback capacity until the
    /// callback future finishes or is dropped.
    pub fn record(&self, result: CallbackResult) -> Result<(), DispatchError> {
        let mut state = locked(&self.state);
        match state.terminal.get(&self.call_id) {
            Some(Terminal::Result(_)) => {
                let error = DispatchError::new(DispatchErrorKind::DuplicateResult);
                state.reject(error);
                return Err(error);
            }
            Some(Terminal::Failed(_)) => {
                let error = DispatchError::new(DispatchErrorKind::PostTerminalResult);
                state.reject(error);
                return Err(error);
            }
            None => {}
        }
        if !state.in_flight.contains(&self.call_id) {
            let error = DispatchError::new(DispatchErrorKind::PostTerminalResult);
            state.reject(error);
            return Err(error);
        }
        if self.cancellation.is_cancelled() {
            let error = DispatchError::new(DispatchErrorKind::Cancelled);
            state.settle_failure(&self.call_id, error);
            return Err(error);
        }
        if Instant::now() >= self.deadline_at {
            let error = DispatchError::new(DispatchErrorKind::DeadlineExceeded);
            state.settle_failure(&self.call_id, error);
            return Err(error);
        }
        let error = if result.schema().version() != self.expected_schema.version() {
            Some(DispatchError::new(
                DispatchErrorKind::UnsupportedSchemaVersion,
            ))
        } else if result.schema().digest() != self.expected_schema.digest() {
            Some(DispatchError::new(DispatchErrorKind::UnknownSchema))
        } else if result.payload_for_delivery().len() > self.max_result_bytes {
            Some(DispatchError::new(DispatchErrorKind::LimitExceeded))
        } else {
            None
        };
        if let Some(error) = error {
            state.settle_failure(&self.call_id, error);
            return Err(error);
        }
        let outcome = DispatchOutcome::new(self.call_id.clone(), self.effect, result);
        state
            .terminal
            .insert(self.call_id.clone(), Terminal::Result(outcome));
        state.results = state.results.saturating_add(1);
        state.record(DispatchEventKind::ResultAccepted);
        Ok(())
    }
}

impl std::fmt::Debug for ResultRecorder {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ResultRecorder")
            .field("call_id", &"<opaque>")
            .field("expected_schema", &self.expected_schema)
            .field("max_result_bytes", &self.max_result_bytes)
            .field("effect", &self.effect)
            .field("cancellation", &self.cancellation)
            .finish()
    }
}

/// RAII cleanup for an admitted call: if the dispatch future is dropped before
/// normal settlement, releases `in_flight` capacity and records a terminal
/// cancellation if no terminal outcome was recorded yet.
struct ActiveCallGuard {
    call_id: String,
    state: Arc<Mutex<DispatcherState>>,
    disarmed: bool,
}

impl Drop for ActiveCallGuard {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        let mut state = locked(&self.state);
        state.in_flight.remove(&self.call_id);
        if !state.terminal.contains_key(&self.call_id) {
            state.settle_failure(
                &self.call_id,
                DispatchError::new(DispatchErrorKind::Cancelled),
            );
        }
    }
}

/// Pure-`std` timer reactor shared by active dispatch deadlines so an idle
/// callback future that never wakes still wakes the executor on expiry.
struct TimerDriver {
    state: Mutex<TimerState>,
    wake_thread: Condvar,
}

struct TimerState {
    next_id: u64,
    /// Active deadlines ordered by `(deadline, id)` so the earliest deadline is
    /// always first and cancellation removes entries immediately in O(log N).
    entries: BTreeMap<(Instant, u64), Waker>,
}

impl TimerDriver {
    fn new_stopped() -> Self {
        Self {
            state: Mutex::new(TimerState {
                next_id: 1,
                entries: BTreeMap::new(),
            }),
            wake_thread: Condvar::new(),
        }
    }

    fn try_global() -> Result<Arc<Self>, DispatchError> {
        static DRIVER: Mutex<Option<Arc<TimerDriver>>> = Mutex::new(None);
        Self::get_or_init_with(&DRIVER, |worker| {
            thread::Builder::new()
                .name("longhorn-dispatch-timer".to_owned())
                .spawn(move || worker.run())
                .map(|_| ())
        })
    }

    fn get_or_init_with<F>(
        slot: &Mutex<Option<Arc<TimerDriver>>>,
        spawn_worker: F,
    ) -> Result<Arc<Self>, DispatchError>
    where
        F: FnOnce(Arc<Self>) -> std::io::Result<()>,
    {
        let mut guard = slot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(driver) = guard.as_ref() {
            return Ok(Arc::clone(driver));
        }
        let driver = Arc::new(Self::new_stopped());
        let worker = Arc::clone(&driver);
        // Spawn once for the process; the daemon thread parks on `Condvar`
        // whenever no deadline is registered. If thread creation fails, do not
        // cache an unbacked driver so dispatch refuses typed before admission.
        spawn_worker(worker)
            .map_err(|_| DispatchError::new(DispatchErrorKind::TimerUnavailable))?;
        *guard = Some(Arc::clone(&driver));
        Ok(driver)
    }

    fn run(&self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        loop {
            let now = Instant::now();
            let mut ready = Vec::new();
            while let Some(&(deadline, id)) = guard.entries.keys().next() {
                if deadline > now {
                    break;
                }
                if let Some(waker) = guard.entries.remove(&(deadline, id)) {
                    ready.push(waker);
                }
            }
            if !ready.is_empty() {
                drop(guard);
                for waker in ready {
                    waker.wake();
                }
                guard = self
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                continue;
            }
            match guard.entries.keys().next().copied() {
                None => {
                    guard = self
                        .wake_thread
                        .wait(guard)
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                }
                Some((earliest, _)) => {
                    let wait = earliest.saturating_duration_since(Instant::now());
                    if !wait.is_zero() {
                        let (next, _) = self
                            .wake_thread
                            .wait_timeout(guard, wait)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        guard = next;
                    }
                }
            }
        }
    }

    /// Registers or refreshes a deadline waker under the driver lock.
    ///
    /// Returns `None` if `deadline` has already elapsed (after removing any
    /// `existing` entry), ensuring a concurrent expiry never leaves a pending
    /// future without a wakeup.
    fn register(
        &self,
        existing: Option<(Instant, u64)>,
        deadline: Instant,
        waker: Waker,
    ) -> Option<(Instant, u64)> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(old_key) = existing {
            guard.entries.remove(&old_key);
        }
        if Instant::now() >= deadline {
            return None;
        }
        let id = existing.map_or_else(
            || {
                let id = guard.next_id;
                guard.next_id = guard.next_id.wrapping_add(1).max(1);
                id
            },
            |(_, id)| id,
        );
        let key = (deadline, id);
        let notify = guard
            .entries
            .keys()
            .next()
            .is_none_or(|&(earliest, _)| deadline < earliest);
        guard.entries.insert(key, waker);
        if notify {
            self.wake_thread.notify_one();
        }
        Some(key)
    }

    fn cancel(&self, key: (Instant, u64)) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.entries.remove(&key);
    }

    #[cfg(test)]
    fn pending_count(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entries
            .len()
    }
}

/// Polls a callback future while racing it against a waking deadline timer.
struct BoundedCallback<'a> {
    inner: DispatchFuture<'a, Result<(), CallbackFailure>>,
    deadline_at: Instant,
    driver: Arc<TimerDriver>,
    timer_key: Option<(Instant, u64)>,
}

enum CallbackPoll {
    Completed(Result<(), CallbackFailure>),
    DeadlineExceeded,
}

impl Drop for BoundedCallback<'_> {
    fn drop(&mut self) {
        if let Some(key) = self.timer_key.take() {
            self.driver.cancel(key);
        }
    }
}

impl Future for BoundedCallback<'_> {
    type Output = CallbackPoll;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        if Instant::now() >= self.deadline_at {
            if let Some(key) = self.timer_key.take() {
                self.driver.cancel(key);
            }
            return Poll::Ready(CallbackPoll::DeadlineExceeded);
        }
        match self.inner.as_mut().poll(cx) {
            Poll::Ready(outcome) => {
                if let Some(key) = self.timer_key.take() {
                    self.driver.cancel(key);
                }
                Poll::Ready(CallbackPoll::Completed(outcome))
            }
            Poll::Pending => {
                let existing = self.timer_key.take();
                let Some(key) =
                    self.driver
                        .register(existing, self.deadline_at, cx.waker().clone())
                else {
                    return Poll::Ready(CallbackPoll::DeadlineExceeded);
                };
                self.timer_key = Some(key);
                Poll::Pending
            }
        }
    }
}

/// Stateful dispatcher that records safe callback-order evidence.
pub struct RecordingDispatcher<C> {
    expected_registration: RegisteredCapability,
    expected_binding: TrustedBinding,
    callback: C,
    state: Arc<Mutex<DispatcherState>>,
}

impl<C> RecordingDispatcher<C>
where
    C: RecordingCallback,
{
    /// Creates one dispatcher for an exact registration and trusted binding.
    #[must_use]
    pub fn new(
        expected_registration: RegisteredCapability,
        expected_binding: TrustedBinding,
        callback: C,
    ) -> Self {
        Self {
            expected_registration,
            expected_binding,
            callback,
            state: Arc::new(Mutex::new(DispatcherState::new())),
        }
    }

    /// Validates, invokes, and settles one call exactly once.
    pub fn dispatch(
        &self,
        invocation: DispatchInvocation,
        cancellation: Cancellation,
    ) -> DispatchFuture<'_, Result<DispatchOutcome, DispatchError>> {
        self.dispatch_with_hooks(invocation, cancellation, |_| {}, TimerDriver::try_global)
    }

    #[cfg(test)]
    fn dispatch_with_stage_hook<F>(
        &self,
        invocation: DispatchInvocation,
        cancellation: Cancellation,
        on_stage: F,
    ) -> DispatchFuture<'_, Result<DispatchOutcome, DispatchError>>
    where
        F: FnMut(AdmissionStage) + Send + 'static,
    {
        self.dispatch_with_hooks(invocation, cancellation, on_stage, TimerDriver::try_global)
    }

    fn dispatch_with_hooks<F, T>(
        &self,
        invocation: DispatchInvocation,
        cancellation: Cancellation,
        mut on_stage: F,
        init_timer: T,
    ) -> DispatchFuture<'_, Result<DispatchOutcome, DispatchError>>
    where
        F: FnMut(AdmissionStage) + Send + 'static,
        T: FnOnce() -> Result<Arc<TimerDriver>, DispatchError> + Send + 'static,
    {
        let dispatch_started_at = Instant::now();
        Box::pin(async move {
            let remaining = match self.validate(&invocation) {
                Ok(remaining) => remaining,
                Err(error) => {
                    locked(&self.state).reject(error);
                    return Err(error);
                }
            };
            let Some(deadline_at) = dispatch_started_at.checked_add(remaining) else {
                let error = DispatchError::new(DispatchErrorKind::LimitExceeded);
                locked(&self.state).reject(error);
                return Err(error);
            };
            if cancellation.is_cancelled() {
                let error = DispatchError::new(DispatchErrorKind::Cancelled);
                locked(&self.state).reject(error);
                return Err(error);
            }
            if Instant::now() >= deadline_at {
                let error = DispatchError::new(DispatchErrorKind::DeadlineExceeded);
                locked(&self.state).reject(error);
                return Err(error);
            }
            let driver = match init_timer() {
                Ok(driver) => driver,
                Err(error) => {
                    locked(&self.state).reject(error);
                    return Err(error);
                }
            };
            // Pre-allocate all owned admission/callback values before entering
            // the final deadline check so no allocation occurs between the last
            // clock check and synchronous `RecordingCallback::invoke`.
            let admitted = AdmittedCall::from_invocation(&invocation);
            let call_id = invocation.call_id().to_owned();
            let in_flight_key = call_id.clone();
            let recorder = ResultRecorder {
                call_id: call_id.clone(),
                expected_schema: invocation.registration().output_schema().clone(),
                max_result_bytes: invocation.registration().bounds().max_result_bytes(),
                effect: invocation.registration().effect(),
                cancellation: cancellation.clone(),
                deadline_at,
                state: Arc::clone(&self.state),
            };
            let mut active_guard = ActiveCallGuard {
                call_id: call_id.clone(),
                state: Arc::clone(&self.state),
                disarmed: true,
            };
            let callback_cancellation = cancellation.clone();

            on_stage(AdmissionStage::BeforeLock);
            {
                let mut state = locked(&self.state);
                if state.in_flight.contains(&call_id) || state.terminal.contains_key(&call_id) {
                    let error = DispatchError::new(DispatchErrorKind::DuplicateCall);
                    state.reject(error);
                    return Err(error);
                }
                if state.callbacks >= self.expected_registration.bounds().max_calls_per_binding() {
                    let error = DispatchError::new(DispatchErrorKind::LimitExceeded);
                    state.reject(error);
                    return Err(error);
                }
                if state.in_flight.len()
                    >= invocation.registration().bounds().max_outstanding_calls()
                {
                    let error = DispatchError::new(DispatchErrorKind::LimitExceeded);
                    state.reject(error);
                    return Err(error);
                }
                let events_len_before = state.events.len();
                let sequence_before = state.next_sequence;
                state.events.reserve(2);
                state.in_flight.insert(in_flight_key);
                state.record(DispatchEventKind::Validated);
                state.callbacks = state.callbacks.saturating_add(1);
                state.record(DispatchEventKind::CallbackInvoked);

                on_stage(AdmissionStage::BeforeCallbackEntry);
                // Final cancellation and deadline checks after all setup,
                // allocations, and bookkeeping: if cancelled or expired, roll
                // back the reservation and events atomically before releasing
                // the lock or invoking the callback.
                let pre_entry_error = if cancellation.is_cancelled() {
                    Some(DispatchError::new(DispatchErrorKind::Cancelled))
                } else if Instant::now() >= deadline_at {
                    Some(DispatchError::new(DispatchErrorKind::DeadlineExceeded))
                } else {
                    None
                };
                if let Some(error) = pre_entry_error {
                    state.in_flight.remove(&call_id);
                    state.callbacks = state.callbacks.saturating_sub(1);
                    state.events.truncate(events_len_before);
                    state.next_sequence = sequence_before;
                    state.reject(error);
                    return Err(error);
                }
                active_guard.disarmed = false;
            }

            let callback = BoundedCallback {
                inner: self
                    .callback
                    .invoke(admitted, callback_cancellation, recorder),
                deadline_at,
                driver,
                timer_key: None,
            }
            .await;
            let mut state = locked(&self.state);
            state.in_flight.remove(invocation.call_id());
            if !state.terminal.contains_key(invocation.call_id()) {
                let error = match callback {
                    CallbackPoll::DeadlineExceeded => {
                        DispatchError::new(DispatchErrorKind::DeadlineExceeded)
                    }
                    CallbackPoll::Completed(outcome) => {
                        if cancellation.is_cancelled() {
                            DispatchError::new(DispatchErrorKind::Cancelled)
                        } else if Instant::now() >= deadline_at {
                            DispatchError::new(DispatchErrorKind::DeadlineExceeded)
                        } else if outcome.is_err() {
                            DispatchError::new(DispatchErrorKind::CallbackFailed)
                        } else {
                            DispatchError::new(DispatchErrorKind::MissingResult)
                        }
                    }
                };
                state.settle_failure(invocation.call_id(), error);
            }
            active_guard.disarmed = true;
            match state.terminal.get(invocation.call_id()).cloned() {
                Some(Terminal::Result(outcome)) => Ok(outcome),
                Some(Terminal::Failed(error)) => Err(error),
                None => {
                    let error = DispatchError::new(DispatchErrorKind::MissingResult);
                    state.reject(error);
                    Err(error)
                }
            }
        })
    }

    fn validate(&self, invocation: &DispatchInvocation) -> Result<Duration, DispatchError> {
        let actual = invocation.registration();
        let expected = &self.expected_registration;
        if actual.registration_revision() != expected.registration_revision() {
            return Err(DispatchError::new(DispatchErrorKind::StaleRegistration));
        }
        if actual.capability() != expected.capability() {
            return Err(DispatchError::new(DispatchErrorKind::UnknownCapability));
        }
        validate_schema(actual.input_schema(), expected.input_schema())?;
        validate_schema(actual.output_schema(), expected.output_schema())?;
        if actual.execution_kind() != expected.execution_kind() {
            return Err(DispatchError::new(DispatchErrorKind::ExecutionKindMismatch));
        }
        if actual.effect() != expected.effect() {
            return Err(DispatchError::new(DispatchErrorKind::EffectMismatch));
        }
        if !invocation
            .binding()
            .stable_identity_matches(&self.expected_binding)
        {
            return Err(DispatchError::new(DispatchErrorKind::ForeignBinding));
        }
        if !invocation
            .binding()
            .generations_match(&self.expected_binding)
        {
            return Err(DispatchError::new(DispatchErrorKind::StaleBinding));
        }
        if invocation.binding_status() == BindingStatus::Revoked {
            return Err(DispatchError::new(DispatchErrorKind::RevokedBinding));
        }
        actual.bounds().validate()?;
        invocation
            .deadline()
            .validate(actual.bounds().max_call_duration())?;
        let DispatchDeadline::Active(remaining) = invocation.deadline() else {
            return Err(DispatchError::new(DispatchErrorKind::DeadlineExceeded));
        };
        if !actual.bounds().fits_within(expected.bounds())
            || invocation.arguments_for_execution().len() > actual.bounds().max_argument_bytes()
        {
            return Err(DispatchError::new(DispatchErrorKind::LimitExceeded));
        }
        Ok(remaining)
    }

    /// Returns ordered payload-free evidence, sampling repeated refusals per error kind.
    #[must_use]
    pub fn events(&self) -> Vec<DispatchEvent> {
        locked(&self.state).events.clone()
    }

    /// Returns safe aggregate counts.
    #[must_use]
    pub fn metrics(&self) -> DispatchMetrics {
        let state = locked(&self.state);
        DispatchMetrics {
            callbacks: state.callbacks,
            results: state.results,
            cancellations: state.cancellations,
            rejections: state.rejections,
        }
    }
}

impl<C> std::fmt::Debug for RecordingDispatcher<C> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let state = locked(&self.state);
        formatter
            .debug_struct("RecordingDispatcher")
            .field("expected_registration", &self.expected_registration)
            .field("expected_binding", &self.expected_binding)
            .field("active_calls", &state.in_flight.len())
            .field(
                "remembered_calls",
                &state.in_flight.len().saturating_add(state.terminal.len()),
            )
            .field("terminal_calls", &state.terminal.len())
            .field("callback", &"<consumer callback>")
            .finish()
    }
}

fn validate_schema(
    actual: &SchemaIdentity,
    expected: &SchemaIdentity,
) -> Result<(), DispatchError> {
    if actual.version() != expected.version() {
        Err(DispatchError::new(
            DispatchErrorKind::UnsupportedSchemaVersion,
        ))
    } else if actual.digest() != expected.digest() {
        Err(DispatchError::new(DispatchErrorKind::UnknownSchema))
    } else {
        Ok(())
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum AdmissionStage {
    BeforeLock,
    BeforeCallbackEntry,
}

fn locked(state: &Mutex<DispatcherState>) -> MutexGuard<'_, DispatcherState> {
    state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timer_driver_removes_cancelled_far_future_entries_immediately() {
        let driver = TimerDriver::new_stopped();
        let deadline = Instant::now() + Duration::from_secs(3600);
        let mut keys = Vec::new();
        for _ in 0..100 {
            let key = driver
                .register(None, deadline, Waker::noop().clone())
                .expect("future deadline registers");
            keys.push(key);
        }
        assert_eq!(driver.pending_count(), 100);
        for key in keys {
            driver.cancel(key);
        }
        assert_eq!(driver.pending_count(), 0);
    }

    #[test]
    fn timer_driver_elapsed_registration_returns_none_and_clears_existing() {
        let driver = TimerDriver::new_stopped();
        let future = Instant::now() + Duration::from_secs(60);
        let key = driver
            .register(None, future, Waker::noop().clone())
            .expect("future deadline registers");
        assert_eq!(driver.pending_count(), 1);

        let elapsed = Instant::now();
        assert!(
            driver
                .register(Some(key), elapsed, Waker::noop().clone())
                .is_none()
        );
        assert_eq!(driver.pending_count(), 0);
    }

    #[test]
    fn deadline_expiring_during_admission_lock_rejects_without_invoking_callback() {
        use crate::{CancellationSource, DispatchBounds, ExecutionKind};
        use std::future::ready;
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct NeverCancelled;
        impl CancellationSource for NeverCancelled {
            fn is_cancelled(&self) -> bool {
                false
            }
        }

        struct CountingCallback(Arc<AtomicUsize>);
        impl RecordingCallback for CountingCallback {
            fn invoke(
                &self,
                _call: AdmittedCall,
                _cancellation: Cancellation,
                result: ResultRecorder,
            ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                let output_schema =
                    SchemaIdentity::new("1", "sha256:output").expect("fixture output schema");
                Box::pin(ready(
                    result
                        .record(CallbackResult::new(output_schema, b"ok".to_vec()))
                        .map_err(|_| CallbackFailure::new()),
                ))
            }
        }

        let input_schema = SchemaIdentity::new("1", "sha256:input").expect("input schema");
        let output_schema = SchemaIdentity::new("1", "sha256:output").expect("output schema");
        let bounds =
            DispatchBounds::new(2, 1, 64, 64, Duration::from_secs(30)).expect("positive bounds");
        let registration = RegisteredCapability::new(
            "registration-1",
            "desktop/read_context",
            input_schema,
            output_schema,
            ExecutionKind::NativeClient,
            DispatchEffect::Mutating,
            bounds,
        )
        .expect("registration");
        let binding = TrustedBinding::new("process-1", 1, 1, 1, "task-1", "session-1", "attempt-1")
            .expect("binding");
        let calls = Arc::new(AtomicUsize::new(0));
        let dispatcher = Arc::new(RecordingDispatcher::new(
            registration.clone(),
            binding.clone(),
            CountingCallback(Arc::clone(&calls)),
        ));
        let cancellation = Cancellation::new(Arc::new(NeverCancelled));

        let stalled_invocation = DispatchInvocation::new(
            "stalled-admission",
            registration.clone(),
            binding.clone(),
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_millis(20)),
            b"arg".to_vec(),
        )
        .expect("stalled invocation");

        // Hold the dispatcher state lock until the worker explicitly signals
        // that it passed the initial deadline check and is entering admission,
        // then hold the lock across the remaining budget before releasing it.
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let result = {
            let guard = locked(&dispatcher.state);
            let worker_dispatcher = Arc::clone(&dispatcher);
            let worker_cancellation = cancellation.clone();
            let handle = thread::spawn(move || {
                let mut future = worker_dispatcher.dispatch_with_stage_hook(
                    stalled_invocation,
                    worker_cancellation,
                    move |stage| {
                        if stage == AdmissionStage::BeforeLock {
                            entered_tx.send(()).expect("signal admission lock entry");
                        }
                    },
                );
                let mut cx = Context::from_waker(Waker::noop());
                loop {
                    match future.as_mut().poll(&mut cx) {
                        Poll::Ready(outcome) => return outcome,
                        Poll::Pending => thread::yield_now(),
                    }
                }
            });
            entered_rx
                .recv_timeout(Duration::from_secs(30))
                .expect("worker passed first check and reached admission lock");
            thread::sleep(Duration::from_millis(35));
            drop(guard);
            handle.join().expect("worker thread joins")
        };

        let error = result.expect_err("stalled admission past deadline must time out");
        assert_eq!(error.kind(), DispatchErrorKind::DeadlineExceeded);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert_eq!(dispatcher.metrics().callbacks, 0);
        assert_eq!(
            dispatcher
                .events()
                .into_iter()
                .map(|event| event.kind())
                .collect::<Vec<_>>(),
            vec![DispatchEventKind::Rejected(
                DispatchErrorKind::DeadlineExceeded
            )]
        );

        // Capacity (max_outstanding_calls = 1) must still be available for the next call.
        let next_invocation = DispatchInvocation::new(
            "follow-up",
            registration.clone(),
            binding.clone(),
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_secs(30)),
            b"arg".to_vec(),
        )
        .expect("follow-up invocation");
        let mut next_future = dispatcher.dispatch(next_invocation, cancellation.clone());
        let mut cx = Context::from_waker(Waker::noop());
        let outcome = match next_future.as_mut().poll(&mut cx) {
            Poll::Ready(Ok(outcome)) => outcome,
            other => panic!("follow-up call must succeed, got {other:?}"),
        };
        assert_eq!(outcome.result().payload_for_delivery(), b"ok");
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Also verify expiry after all admission allocations and bookkeeping
        // right at the callback-entry boundary rolls back cleanly and never
        // invokes the callback.
        let late_entry = DispatchInvocation::new(
            "late-callback-entry",
            registration.clone(),
            binding.clone(),
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_millis(20)),
            b"arg".to_vec(),
        )
        .expect("late-entry invocation");
        let mut late_future =
            dispatcher.dispatch_with_stage_hook(late_entry, cancellation.clone(), |stage| {
                if stage == AdmissionStage::BeforeCallbackEntry {
                    thread::sleep(Duration::from_millis(35));
                }
            });
        let late_error = match late_future.as_mut().poll(&mut cx) {
            Poll::Ready(Err(error)) => error,
            other => panic!("expired callback-entry check must time out, got {other:?}"),
        };
        assert_eq!(late_error.kind(), DispatchErrorKind::DeadlineExceeded);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(dispatcher.metrics().callbacks, 1);

        // Capacity and remaining call budget (max_calls_per_binding = 2) are
        // still intact after the rollback, so a second real call succeeds.
        let final_invocation = DispatchInvocation::new(
            "after-rollback",
            registration,
            binding,
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_secs(30)),
            b"arg".to_vec(),
        )
        .expect("final invocation");
        let mut final_future = dispatcher.dispatch(final_invocation, cancellation);
        let final_outcome = match final_future.as_mut().poll(&mut cx) {
            Poll::Ready(Ok(outcome)) => outcome,
            other => panic!("call after rollback must succeed, got {other:?}"),
        };
        assert_eq!(final_outcome.result().payload_for_delivery(), b"ok");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(dispatcher.metrics().callbacks, 2);
    }

    #[test]
    fn timer_driver_spawn_failure_maps_to_timer_unavailable_and_leaves_slot_empty() {
        use crate::{CancellationSource, DispatchBounds, ExecutionKind};
        use std::future::ready;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let slot = Mutex::new(None);
        let spawn_attempts = AtomicUsize::new(0);
        for _ in 0..2 {
            let error = TimerDriver::get_or_init_with(&slot, |_| {
                spawn_attempts.fetch_add(1, Ordering::SeqCst);
                Err(std::io::Error::other("thread spawn refused"))
            })
            .err()
            .expect("spawn failure must return error");
            assert_eq!(error.kind(), DispatchErrorKind::TimerUnavailable);
            assert!(
                slot.lock().expect("slot lock").is_none(),
                "failed spawn must not cache an unbacked timer driver"
            );
        }
        assert_eq!(spawn_attempts.load(Ordering::SeqCst), 2);

        struct NeverCancelled;
        impl CancellationSource for NeverCancelled {
            fn is_cancelled(&self) -> bool {
                false
            }
        }

        struct CountingCallback(Arc<AtomicUsize>);
        impl RecordingCallback for CountingCallback {
            fn invoke(
                &self,
                _call: AdmittedCall,
                _cancellation: Cancellation,
                result: ResultRecorder,
            ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                let output_schema =
                    SchemaIdentity::new("1", "sha256:output").expect("fixture output schema");
                Box::pin(ready(
                    result
                        .record(CallbackResult::new(output_schema, b"ok".to_vec()))
                        .map_err(|_| CallbackFailure::new()),
                ))
            }
        }

        let input_schema = SchemaIdentity::new("1", "sha256:input").expect("input schema");
        let output_schema = SchemaIdentity::new("1", "sha256:output").expect("output schema");
        let bounds =
            DispatchBounds::new(1, 1, 64, 64, Duration::from_secs(30)).expect("positive bounds");
        let registration = RegisteredCapability::new(
            "registration-1",
            "desktop/read_context",
            input_schema,
            output_schema,
            ExecutionKind::NativeClient,
            DispatchEffect::Mutating,
            bounds,
        )
        .expect("registration");
        let binding = TrustedBinding::new("process-1", 1, 1, 1, "task-1", "session-1", "attempt-1")
            .expect("binding");
        let calls = Arc::new(AtomicUsize::new(0));
        let dispatcher = RecordingDispatcher::new(
            registration.clone(),
            binding.clone(),
            CountingCallback(Arc::clone(&calls)),
        );
        let cancellation = Cancellation::new(Arc::new(NeverCancelled));
        let invocation = DispatchInvocation::new(
            "timer-spawn-fail",
            registration,
            binding,
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_secs(30)),
            b"arg".to_vec(),
        )
        .expect("invocation");

        let mut future = dispatcher.dispatch_with_hooks(
            invocation,
            cancellation,
            |_| {},
            || Err(DispatchError::new(DispatchErrorKind::TimerUnavailable)),
        );
        let mut cx = Context::from_waker(Waker::noop());
        let error = match future.as_mut().poll(&mut cx) {
            Poll::Ready(Err(error)) => error,
            other => panic!("timer failure must reject dispatch, got {other:?}"),
        };
        assert_eq!(error.kind(), DispatchErrorKind::TimerUnavailable);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert_eq!(dispatcher.metrics().callbacks, 0);
        assert_eq!(dispatcher.metrics().rejections, 1);
        assert_eq!(
            dispatcher
                .events()
                .into_iter()
                .map(|event| event.kind())
                .collect::<Vec<_>>(),
            vec![DispatchEventKind::Rejected(
                DispatchErrorKind::TimerUnavailable
            )]
        );
    }

    #[test]
    fn cancellation_arriving_during_admission_rolls_back_without_invoking_callback() {
        use crate::{CancellationSource, DispatchBounds, ExecutionKind};
        use std::future::ready;
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        #[derive(Default)]
        struct Flag(AtomicBool);
        impl CancellationSource for Flag {
            fn is_cancelled(&self) -> bool {
                self.0.load(Ordering::SeqCst)
            }
        }

        struct CountingCallback(Arc<AtomicUsize>);
        impl RecordingCallback for CountingCallback {
            fn invoke(
                &self,
                _call: AdmittedCall,
                _cancellation: Cancellation,
                result: ResultRecorder,
            ) -> DispatchFuture<'_, Result<(), CallbackFailure>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                let output_schema =
                    SchemaIdentity::new("1", "sha256:output").expect("fixture output schema");
                Box::pin(ready(
                    result
                        .record(CallbackResult::new(output_schema, b"ok".to_vec()))
                        .map_err(|_| CallbackFailure::new()),
                ))
            }
        }

        let input_schema = SchemaIdentity::new("1", "sha256:input").expect("input schema");
        let output_schema = SchemaIdentity::new("1", "sha256:output").expect("output schema");
        let bounds =
            DispatchBounds::new(1, 1, 64, 64, Duration::from_secs(30)).expect("positive bounds");
        let registration = RegisteredCapability::new(
            "registration-1",
            "desktop/mutate_context",
            input_schema,
            output_schema,
            ExecutionKind::NativeClient,
            DispatchEffect::Mutating,
            bounds,
        )
        .expect("registration");
        let binding = TrustedBinding::new("process-1", 1, 1, 1, "task-1", "session-1", "attempt-1")
            .expect("binding");
        let calls = Arc::new(AtomicUsize::new(0));
        let dispatcher = RecordingDispatcher::new(
            registration.clone(),
            binding.clone(),
            CountingCallback(Arc::clone(&calls)),
        );
        let flag = Arc::new(Flag::default());
        let cancellation = Cancellation::new(Arc::clone(&flag) as Arc<dyn CancellationSource>);
        let late_cancel = DispatchInvocation::new(
            "cancelled-at-entry",
            registration.clone(),
            binding.clone(),
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_secs(30)),
            b"arg".to_vec(),
        )
        .expect("invocation");

        let flag_on_entry = Arc::clone(&flag);
        let mut future =
            dispatcher.dispatch_with_stage_hook(late_cancel, cancellation, move |stage| {
                if stage == AdmissionStage::BeforeCallbackEntry {
                    flag_on_entry.0.store(true, Ordering::SeqCst);
                }
            });
        let mut cx = Context::from_waker(Waker::noop());
        let error = match future.as_mut().poll(&mut cx) {
            Poll::Ready(Err(error)) => error,
            other => panic!("cancelled admission must reject, got {other:?}"),
        };
        assert_eq!(error.kind(), DispatchErrorKind::Cancelled);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert_eq!(dispatcher.metrics().callbacks, 0);
        assert_eq!(dispatcher.metrics().rejections, 1);
        assert_eq!(
            dispatcher
                .events()
                .into_iter()
                .map(|event| event.kind())
                .collect::<Vec<_>>(),
            vec![DispatchEventKind::Rejected(DispatchErrorKind::Cancelled)]
        );

        // Call budget (max_calls_per_binding = 1) and capacity (max_outstanding_calls = 1)
        // must remain intact after the pre-callback cancellation rollback.
        let fresh_flag = Arc::new(Flag::default());
        let fresh_cancellation = Cancellation::new(fresh_flag);
        let follow_up = DispatchInvocation::new(
            "after-pre-entry-cancel",
            registration,
            binding,
            BindingStatus::Current,
            DispatchDeadline::active(Duration::from_secs(30)),
            b"arg".to_vec(),
        )
        .expect("follow-up invocation");
        let mut follow_up_future = dispatcher.dispatch(follow_up, fresh_cancellation);
        let outcome = match follow_up_future.as_mut().poll(&mut cx) {
            Poll::Ready(Ok(outcome)) => outcome,
            other => panic!("follow-up call must succeed with intact budget, got {other:?}"),
        };
        assert_eq!(outcome.result().payload_for_delivery(), b"ok");
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(dispatcher.metrics().callbacks, 1);
    }
}
