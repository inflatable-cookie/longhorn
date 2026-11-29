use longhorn_windowing::{CapturedDisplayAssociation, WindowFlushOutcome};
use std::sync::Arc;

use longhorn_tauri_windowing::{
    TauriWindowCaptureBackend, TauriWindowLifecycleAction, WindowCaptureBackend,
};
use longhorn_windowing::WindowLifecycleEvent;
use tauri::WebviewWindowBuilder;

use super::support::{FlushMode, TestCapture, TestSink, harness, id};

#[test]
fn soundcheck_two_second_failures_are_typed_and_destroy_forgets() {
    let window_id = id("window:soundcheck");
    let sink = Arc::new(TestSink::new(FlushMode::Fail("disk full".to_string())));
    let test = harness(
        "soundcheck",
        2_000,
        Arc::new(TestCapture::repeating(&window_id)),
        sink,
    );
    let close = test
        .host
        .handle_lifecycle_event(WindowLifecycleEvent::CloseRequested {
            window_id: test.window_id.clone(),
        })
        .unwrap();
    assert!(matches!(
        close.actions(),
        [
            TauriWindowLifecycleAction::Flushed {
                outcome: WindowFlushOutcome::SinkFailed { .. },
                ..
            },
            TauriWindowLifecycleAction::UserCloseReported
        ]
    ));
    assert_eq!(test.sink.requests()[0].timeout().as_millis(), 2_000);

    let destroyed = test
        .host
        .handle_lifecycle_event(WindowLifecycleEvent::Destroyed {
            window_id: test.window_id.clone(),
        })
        .unwrap();
    assert!(matches!(
        destroyed.actions().last(),
        Some(TauriWindowLifecycleAction::Forgotten)
    ));
    assert!(
        test.host
            .handle_lifecycle_event(WindowLifecycleEvent::Blurred {
                window_id: test.window_id,
            })
            .is_err()
    );
}

#[test]
fn timeout_disconnect_and_unresolved_direct_capture_are_explicit() {
    let timeout_id = id("window:timeout");
    let timeout = harness(
        "timeout",
        0,
        Arc::new(TestCapture::repeating(&timeout_id)),
        Arc::new(TestSink::new(FlushMode::Timeout)),
    );
    let receipt = timeout
        .host
        .handle_lifecycle_event(WindowLifecycleEvent::CloseRequested {
            window_id: timeout.window_id,
        })
        .unwrap();
    assert!(matches!(
        receipt.actions().first(),
        Some(TauriWindowLifecycleAction::Flushed {
            outcome: WindowFlushOutcome::TimedOut,
            ..
        })
    ));

    let disconnected_id = id("window:disconnected");
    let disconnected = harness(
        "disconnected",
        1_000,
        Arc::new(TestCapture::repeating(&disconnected_id)),
        Arc::new(TestSink::new(FlushMode::Disconnect)),
    );
    let receipt = disconnected
        .host
        .handle_lifecycle_event(WindowLifecycleEvent::CloseRequested {
            window_id: disconnected.window_id,
        })
        .unwrap();
    assert!(matches!(
        receipt.actions().first(),
        Some(TauriWindowLifecycleAction::Flushed {
            outcome: WindowFlushOutcome::Disconnected,
            ..
        })
    ));

    let app = tauri::test::mock_app();
    let window = WebviewWindowBuilder::new(&app, "direct-capture", Default::default())
        .build()
        .unwrap();
    let capture = TauriWindowCaptureBackend::new();
    let captured =
        WindowCaptureBackend::capture(&capture, &id("window:direct"), &window, None).unwrap();
    assert!(matches!(
        captured.display(),
        CapturedDisplayAssociation::Unresolved
    ));
}

#[test]
fn shutdown_flush_is_one_sorted_aggregate_for_dynamic_windows() {
    let first = id("window:b");
    let sink = Arc::new(TestSink::new(FlushMode::Succeed));
    let test = harness("b", 1_000, Arc::new(TestCapture::repeating(&first)), sink);
    let second_window = WebviewWindowBuilder::new(&test._app, "a", Default::default())
        .build()
        .unwrap();
    test.host
        .install_window(id("window:a"), second_window, None)
        .unwrap();

    let receipt = test.host.shutdown_flush().unwrap();

    assert_eq!(receipt.flush(), Some(&WindowFlushOutcome::Succeeded));
    let requests = test.sink.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0]
            .targets()
            .iter()
            .map(|target| target.window_id().as_str())
            .collect::<Vec<_>>(),
        ["window:a", "window:b"]
    );
}

#[test]
fn destroyed_event_defers_flush_off_the_event_thread() {
    let window_id = id("window:deferred");
    let sink = Arc::new(TestSink::new(FlushMode::Timeout));
    let test = harness(
        "deferred",
        60_000,
        Arc::new(TestCapture::repeating(&window_id)),
        sink,
    );

    // Release only after the event handler returns. The watchdog releases on
    // failure as well, so a regression cannot hang the test indefinitely.
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let release_sink = Arc::clone(&test.sink);
    let releaser = std::thread::spawn(move || {
        let returned = release_rx
            .recv_timeout(std::time::Duration::from_secs(30))
            .is_ok();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while !release_sink.complete_held_flushes() {
            assert!(
                std::time::Instant::now() < deadline,
                "flush was never requested"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        returned
    });
    let receipt = test
        .host
        .handle_tauri_event(&test.window_id, &tauri::WindowEvent::Destroyed)
        .unwrap()
        .unwrap();
    release_tx.send(()).unwrap();
    assert!(
        releaser.join().unwrap(),
        "event handler waited for the flush"
    );
    assert!(
        receipt
            .actions()
            .iter()
            .any(|action| matches!(action, TauriWindowLifecycleAction::FlushDeferred { .. }))
    );
    assert!(
        !receipt
            .actions()
            .iter()
            .any(|action| matches!(action, TauriWindowLifecycleAction::Flushed { .. }))
    );

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let reported = test.reporter.reports().iter().any(|report| {
            matches!(
                report.result(),
                Ok(receipt) if receipt.actions().iter().any(|action| matches!(
                    action,
                    TauriWindowLifecycleAction::Flushed {
                        outcome: WindowFlushOutcome::Succeeded,
                        ..
                    }
                ))
            )
        });
        if reported {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "deferred flush outcome was never reported"
        );
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

#[test]
fn scheduled_wake_outcomes_reach_the_reporter() {
    use longhorn_tauri_windowing::WindowLifecycleWakeHandler;

    let window_id = id("window:wake-report");
    let sink = Arc::new(TestSink::new(FlushMode::Succeed));
    let test = harness(
        "wake-report",
        1_000,
        Arc::new(TestCapture::repeating(&window_id)),
        sink,
    );

    test.host
        .handle_lifecycle_event(WindowLifecycleEvent::Moved {
            window_id: test.window_id.clone(),
            outer_origin: longhorn_core::ScreenPoint::new(5, 5),
        })
        .unwrap();
    let wake = test
        .scheduler
        .wakes()
        .first()
        .cloned()
        .expect("moved event schedules a capture wake");

    test.host
        .handle_lifecycle_event(WindowLifecycleEvent::Destroyed {
            window_id: test.window_id.clone(),
        })
        .unwrap();

    WindowLifecycleWakeHandler::handle_scheduled_wake(&*test.host, wake).unwrap_err();
    assert!(test.reporter.reports().iter().any(|report| matches!(
        report.result(),
        Err(longhorn_tauri_windowing::TauriWindowLifecycleError::UnknownWindow { .. })
    )));
}

#[test]
fn oversized_label_installation_fails_typed_with_no_partial_state() {
    let window_id = id("window:invalid-label");
    let sink = Arc::new(TestSink::new(FlushMode::Succeed));
    let test = harness(
        "valid",
        1_000,
        Arc::new(TestCapture::repeating(&window_id)),
        sink,
    );
    let long_label = "l".repeat(300);
    let window = WebviewWindowBuilder::new(&test._app, &long_label, Default::default())
        .build()
        .unwrap();

    let error = test
        .host
        .install_window(window_id.clone(), window, None)
        .unwrap_err();
    assert!(matches!(
        error,
        longhorn_tauri_windowing::TauriWindowLifecycleError::InvalidWindowLabel { .. }
    ));
    assert!(matches!(
        test.host
            .handle_lifecycle_event(WindowLifecycleEvent::Blurred { window_id })
            .unwrap_err(),
        longhorn_tauri_windowing::TauriWindowLifecycleError::UnknownWindow { .. }
    ));
}

#[test]
fn shutdown_flush_keeps_aggregate_when_a_window_disappears() {
    let first = id("window:a");
    let sink = Arc::new(TestSink::new(FlushMode::Succeed));
    let test = harness(
        "a",
        1_000,
        Arc::new(TestCapture::repeating(&first)),
        sink.clone(),
    );
    let second = id("window:b");
    let second_window = WebviewWindowBuilder::new(&test._app, "b", Default::default())
        .build()
        .unwrap();
    test.host
        .install_window(second.clone(), second_window, None)
        .unwrap();
    test.host
        .handle_lifecycle_event(WindowLifecycleEvent::Moved {
            window_id: first.clone(),
            outer_origin: longhorn_core::ScreenPoint::new(10, 20),
        })
        .unwrap();
    let host = Arc::downgrade(&test.host);
    let removed = second.clone();
    sink.set_stage_hook(Arc::new(move || {
        host.upgrade()
            .unwrap()
            .handle_lifecycle_event(WindowLifecycleEvent::Destroyed {
                window_id: removed.clone(),
            })
            .unwrap();
    }));

    let receipt = test.host.shutdown_flush().unwrap();
    assert!(
        matches!(receipt.failures(), [(window_id, longhorn_tauri_windowing::TauriWindowLifecycleError::UnknownWindow { .. })] if window_id == &second)
    );
    assert_eq!(receipt.flush(), Some(&WindowFlushOutcome::Succeeded));
    assert!(sink.requests().iter().any(|request| {
        request
            .targets()
            .iter()
            .any(|target| target.window_id() == &first)
    }));
}
