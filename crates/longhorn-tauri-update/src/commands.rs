use std::sync::Arc;

use longhorn_update::{
    UpdateApplyCommand, UpdateCancelCommand, UpdateChangedEvent, UpdateChangedKind,
    UpdateCheckCommand, UpdateDeferCommand, UpdateOutcomeProjection, UpdatePrepareCommand,
    UpdateProgressEvent, UpdateProtocolVersion, UpdateSelectChannelCommand, UpdateSnapshot,
};
use tauri::ipc::JavaScriptChannelId;
use tauri::{AppHandle, Emitter, Runtime, State, Webview};

use crate::{UpdateHandlerAssembly, UpdateHostAuthority, UpdateHostError};

/// Non-durable committed update invalidation hint.
pub const UPDATE_CHANGED_EVENT: &str = "longhorn://update/changed";

/// Type-erased update host installed once in Tauri managed state.
pub struct TauriUpdateState {
    assembly: Arc<UpdateHandlerAssembly<dyn UpdateHostAuthority>>,
}

impl TauriUpdateState {
    /// Wraps one explicitly injected update assembly.
    #[must_use]
    pub fn new(assembly: Arc<UpdateHandlerAssembly<dyn UpdateHostAuthority>>) -> Self {
        Self { assembly }
    }
}

async fn run_blocking<R: Runtime, T: Send + 'static>(
    state: State<'_, TauriUpdateState>,
    webview: &Webview<R>,
    action: impl FnOnce(
        &UpdateHandlerAssembly<dyn UpdateHostAuthority>,
        &str,
    ) -> Result<T, UpdateHostError>
    + Send
    + 'static,
) -> Result<T, UpdateHostError> {
    let assembly = Arc::clone(&state.assembly);
    let label = webview.label();
    if webview.window().label() != label {
        return Err(UpdateHostError::authority(
            format!("webview {label} is not its window's UI webview"),
            false,
        ));
    }
    let label = label.to_owned();
    tauri::async_runtime::spawn_blocking(move || action(&assembly, &label))
        .await
        .map_err(|_| UpdateHostError::state_unavailable())?
}

/// Returns caller-authorized update state.
#[tauri::command]
pub async fn longhorn_update_snapshot<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
) -> Result<UpdateSnapshot, UpdateHostError> {
    run_blocking(state, &webview, |assembly, label| assembly.snapshot(label)).await
}

/// Asks the source for the channel's current manifest.
#[tauri::command]
pub async fn longhorn_update_check<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdateCheckCommand,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    let outcome = run_blocking(state, &webview, move |assembly, label| {
        assembly.check(label, command)
    })
    .await?;
    emitting(&webview, outcome, UpdateChangedKind::Checked)
}

/// Follows a different channel from now on.
#[tauri::command]
pub async fn longhorn_update_select_channel<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdateSelectChannelCommand,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    let outcome = run_blocking(state, &webview, move |assembly, label| {
        assembly.select_channel(label, command)
    })
    .await?;
    emitting(&webview, outcome, UpdateChangedKind::ChannelSelected)
}

/// Declines a version for now.
#[tauri::command]
pub async fn longhorn_update_defer<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdateDeferCommand,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    let outcome = run_blocking(state, &webview, move |assembly, label| {
        assembly.defer(label, command)
    })
    .await?;
    emitting(&webview, outcome, UpdateChangedKind::Deferred)
}

/// Fetches, verifies and retains an update for a later apply.
///
/// Runs on a blocking thread so the transfer does not hold the main thread.
/// IPC callers can supply an `onProgress` channel to receive live byte progress.
pub async fn longhorn_update_prepare<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdatePrepareCommand,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    prepare(webview, state, command, None).await
}

#[doc(hidden)]
#[macro_export]
macro_rules! __cmd__longhorn_update_prepare {
    ($path:path, $invoke:ident) => {
        $crate::dispatch_update($invoke)
    };
}

#[doc(hidden)]
#[macro_export]
macro_rules! __tauri_command_name_longhorn_update_prepare {
    () => {
        "longhorn_update_prepare"
    };
}

pub use ipc::dispatch_update;

mod ipc {
    use tauri::ipc::Invoke;
    use tauri::{Runtime, State, Webview};

    use super::{
        JavaScriptChannelId, TauriUpdateState, UpdateHostError, UpdateOutcomeProjection,
        UpdatePrepareCommand,
    };

    #[doc(hidden)]
    /// Dispatches update IPC extensions through Tauri's argument parser.
    pub fn dispatch_update<R: Runtime>(invoke: Invoke<R>) -> bool {
        let handle: fn(Invoke<R>) -> bool = tauri::generate_handler![self::longhorn_update_prepare];
        handle(invoke)
    }

    #[tauri::command]
    async fn longhorn_update_prepare<R: Runtime>(
        webview: Webview<R>,
        state: State<'_, TauriUpdateState>,
        command: UpdatePrepareCommand,
        on_progress: Option<JavaScriptChannelId>,
    ) -> Result<UpdateOutcomeProjection, UpdateHostError> {
        super::prepare(webview, state, command, on_progress).await
    }
}

async fn prepare<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdatePrepareCommand,
    on_progress: Option<JavaScriptChannelId>,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    let progress_webview = webview.clone();
    let outcome = run_blocking(state, &webview, move |assembly, label| {
        let progress =
            on_progress.map(|id| id.channel_on::<_, UpdateProgressEvent>(progress_webview));
        assembly.prepare(label, command, &mut |event| {
            if let Some(channel) = &progress
                && let Err(error) = channel.send(event)
            {
                longhorn_core::report_best_effort_failure("update.progress-emit", error);
            }
        })
    })
    .await?;
    emitting(&webview, outcome, UpdateChangedKind::Progressed)
}

/// Applies the retained staged artifact, replacing the application.
///
/// The whole call runs under the consumer's exclusive admission lease; a
/// refused lease returns a deferred outcome rather than an adapter error.
#[tauri::command]
pub async fn longhorn_update_apply<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdateApplyCommand,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    let outcome = run_blocking(state, &webview, move |assembly, label| {
        assembly.apply(label, command)
    })
    .await?;
    let kind = if matches!(&outcome, UpdateOutcomeProjection::Committed { snapshot } if snapshot.deferral.is_some())
    {
        UpdateChangedKind::Deferred
    } else {
        UpdateChangedKind::Progressed
    };
    emitting(&webview, outcome, kind)
}

/// Discards the retained staged artifact.
#[tauri::command]
pub async fn longhorn_update_cancel<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, TauriUpdateState>,
    command: UpdateCancelCommand,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    let outcome = run_blocking(state, &webview, move |assembly, label| {
        assembly.cancel(label, command)
    })
    .await?;
    emitting(&webview, outcome, UpdateChangedKind::Progressed)
}

/// Publishes a trusted update invalidation hint after an external commit.
///
/// The controller's state moves without a command in one case: a check the
/// application ran on a timer. A consumer holding a snapshot needs to hear
/// about it, and has nothing to hear it from otherwise.
pub fn publish_update_changed<R: Runtime>(
    app: &AppHandle<R>,
    event: UpdateChangedEvent,
) -> Result<(), UpdateHostError> {
    app.emit(UPDATE_CHANGED_EVENT, event)
        .map_err(|error| UpdateHostError::event_publication(error.to_string()))
}

/// Projects a non-durable hint only for a committed outcome.
///
/// A rejection leaves the state as it was, so there is nothing to invalidate.
/// The kind is `Progressed` for everything the controller commits that is not
/// one of the three specific causes: progress is what moved, and inventing a
/// finer kind here would be guessing at a distinction the snapshot already
/// carries.
#[must_use]
pub fn update_changed_event(
    outcome: &UpdateOutcomeProjection,
    kind: UpdateChangedKind,
) -> Option<UpdateChangedEvent> {
    let UpdateOutcomeProjection::Committed { snapshot } = outcome else {
        return None;
    };
    Some(UpdateChangedEvent {
        protocol_version: UpdateProtocolVersion::CURRENT,
        authority_epoch: snapshot.authority_epoch,
        kind,
    })
}

/// Emits the hint for a committed outcome, then returns it.
fn emitting<R: Runtime>(
    webview: &Webview<R>,
    outcome: UpdateOutcomeProjection,
    kind: UpdateChangedKind,
) -> Result<UpdateOutcomeProjection, UpdateHostError> {
    if let Some(event) = update_changed_event(&outcome, kind)
        && let Err(error) = webview.emit(UPDATE_CHANGED_EVENT, event)
    {
        longhorn_core::report_best_effort_failure("update.changed-emit", error);
    }
    Ok(outcome)
}
