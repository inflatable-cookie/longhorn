//! Service scheduler and ticket tests.

use std::{
    sync::{
        Arc,
        mpsc::{Sender, channel},
    },
    time::Duration,
};

use longhorn_core::WindowId;
use longhorn_windowing::{
    MonotonicMillis, ScheduledWindowLifecycleWake, WindowLifecycleClock, WindowLifecycleEvent,
    WindowPlacementFlushCompletion, WindowPlacementFlushTicket,
};

use super::{
    TauriAsyncWindowLifecycleScheduler, WindowLifecycleScheduler, WindowLifecycleWakeHandler,
};

struct FixedClock;

impl WindowLifecycleClock for FixedClock {
    fn now(&self) -> MonotonicMillis {
        MonotonicMillis::new(10)
    }
}

struct RecordingHandler(Sender<ScheduledWindowLifecycleWake>);

impl WindowLifecycleWakeHandler for RecordingHandler {
    fn handle_scheduled_wake(&self, wake: ScheduledWindowLifecycleWake) -> Result<(), String> {
        self.0.send(wake).map_err(|error| error.to_string())
    }
}

struct AdjustableClock(std::sync::atomic::AtomicU64);

impl WindowLifecycleClock for AdjustableClock {
    fn now(&self) -> MonotonicMillis {
        MonotonicMillis::new(self.0.load(std::sync::atomic::Ordering::SeqCst))
    }
}

#[test]
fn synchronous_ticket_constructors_deliver_exact_completion() {
    assert_eq!(
        WindowPlacementFlushTicket::completed().wait(0).unwrap(),
        WindowPlacementFlushCompletion::Succeeded
    );
    assert_eq!(
        WindowPlacementFlushTicket::failed("disk full")
            .wait(0)
            .unwrap(),
        WindowPlacementFlushCompletion::Failed("disk full".to_string())
    );
}

#[test]
fn tauri_scheduler_binds_then_delivers_on_the_runtime() {
    let scheduler = TauriAsyncWindowLifecycleScheduler::new(Arc::new(FixedClock));
    let wake = ScheduledWindowLifecycleWake::new(
        MonotonicMillis::new(10),
        WindowLifecycleEvent::Blurred {
            window_id: WindowId::new("window:scheduled").unwrap(),
        },
    );
    assert!(scheduler.schedule(wake.clone()).is_err());

    let (sender, receiver) = channel();
    let handler: Arc<dyn WindowLifecycleWakeHandler> = Arc::new(RecordingHandler(sender));
    scheduler.bind(Arc::downgrade(&handler)).unwrap();
    scheduler.schedule(wake).unwrap();

    assert_eq!(
        receiver
            .recv_timeout(Duration::from_secs(30))
            .unwrap()
            .event()
            .window_id(),
        &WindowId::new("window:scheduled").unwrap()
    );
}

#[test]
fn a_schedule_after_the_handler_is_gone_fails_loudly() {
    let scheduler = TauriAsyncWindowLifecycleScheduler::new(Arc::new(FixedClock));
    let wake = ScheduledWindowLifecycleWake::new(
        MonotonicMillis::new(10),
        WindowLifecycleEvent::Blurred {
            window_id: WindowId::new("window:orphaned").unwrap(),
        },
    );

    let (sender, _receiver) = channel();
    let handler: Arc<dyn WindowLifecycleWakeHandler> = Arc::new(RecordingHandler(sender));
    scheduler.bind(Arc::downgrade(&handler)).unwrap();
    drop(handler);

    let error = scheduler.schedule(wake).unwrap_err();
    assert!(
        error.contains("wake handler is gone"),
        "expected a loud refusal, got: {error}"
    );
}

#[test]
fn newer_wake_for_the_same_window_and_kind_supersedes_the_older_one() {
    let clock = Arc::new(AdjustableClock(std::sync::atomic::AtomicU64::new(0)));
    let scheduler = TauriAsyncWindowLifecycleScheduler::new(clock.clone());
    let (sender, receiver) = channel();
    let handler: Arc<dyn WindowLifecycleWakeHandler> = Arc::new(RecordingHandler(sender));
    scheduler.bind(Arc::downgrade(&handler)).unwrap();

    let wake_at = |due: u64| {
        ScheduledWindowLifecycleWake::new(
            MonotonicMillis::new(due),
            WindowLifecycleEvent::Blurred {
                window_id: WindowId::new("window:superseded").unwrap(),
            },
        )
    };
    scheduler.schedule(wake_at(50)).unwrap();
    scheduler.schedule(wake_at(60)).unwrap();
    clock.0.store(100, std::sync::atomic::Ordering::SeqCst);

    let delivered = receiver.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(delivered.due_at(), MonotonicMillis::new(60));
    assert!(
        receiver.recv_timeout(Duration::from_millis(300)).is_err(),
        "superseded wake was still delivered"
    );
}

#[test]
fn scheduler_retains_only_live_wakes_under_churn() {
    let scheduler = TauriAsyncWindowLifecycleScheduler::new(Arc::new(FixedClock));
    let (sender, _receiver) = channel();
    let handler: Arc<dyn WindowLifecycleWakeHandler> = Arc::new(RecordingHandler(sender));
    scheduler.bind(Arc::downgrade(&handler)).unwrap();
    for due in 1000..2000 {
        let wake = ScheduledWindowLifecycleWake::new(
            MonotonicMillis::new(due),
            WindowLifecycleEvent::Blurred {
                window_id: WindowId::new("window:churn").unwrap(),
            },
        );
        scheduler.schedule(wake).unwrap();
    }
    let state = scheduler.inner.state.lock().unwrap();
    assert_eq!(
        (state.queue.len(), state.wakes.len(), state.latest.len()),
        (1, 1, 1)
    );
}

#[test]
fn spawn_failure_preserves_accepted_wake_and_refuses_new_one() {
    let scheduler = TauriAsyncWindowLifecycleScheduler::new(Arc::new(FixedClock));
    let (sender, receiver) = channel();
    let handler: Arc<dyn WindowLifecycleWakeHandler> = Arc::new(RecordingHandler(sender));
    scheduler.bind(Arc::downgrade(&handler)).unwrap();
    let wake = |due| {
        ScheduledWindowLifecycleWake::new(
            MonotonicMillis::new(due),
            WindowLifecycleEvent::Blurred {
                window_id: WindowId::new("window:rollback").unwrap(),
            },
        )
    };
    scheduler.schedule_with_spawn(wake(10), |_| Ok(())).unwrap();
    scheduler.inner.state.lock().unwrap().worker_running = false;
    let error = scheduler
        .schedule_with_spawn(wake(11), |_| Err(std::io::Error::other("injected")))
        .unwrap_err();
    assert!(error.contains("injected"));
    {
        let state = scheduler.inner.state.lock().unwrap();
        assert_eq!(state.wakes.len(), 1);
        assert_eq!(
            state.wakes.values().next().unwrap().wake.due_at(),
            MonotonicMillis::new(10)
        );
    }
    let other = ScheduledWindowLifecycleWake::new(
        MonotonicMillis::new(10),
        WindowLifecycleEvent::Blurred {
            window_id: WindowId::new("window:other").unwrap(),
        },
    );
    scheduler.schedule(other).unwrap();
    let delivered = receiver.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(
        delivered.event().window_id(),
        &WindowId::new("window:rollback").unwrap()
    );
    let delivered = receiver.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(
        delivered.event().window_id(),
        &WindowId::new("window:other").unwrap()
    );
    assert!(receiver.recv_timeout(Duration::from_millis(100)).is_err());
}
