//! Stateless-server conformance fixtures (Card 229), all in-process:
//! router-level requests through `tower::oneshot` plus one real-loopback
//! serve proving the discovery lifecycle.
//!
//! Request shapes copy the Card 227 wire capture: revision 2026-07-28 with
//! the `Mcp-Method`/`Mcp-Name` headers and the `_meta.io.modelcontextprotocol`
//! envelope that revision requires.

use std::{
    collections::BTreeSet,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Router,
    body::Body,
    http::{HeaderMap, Request, StatusCode, header},
};
use http_body_util::BodyExt as _;
use longhorn_agent_control::{
    ActionReceipt, CONTROL_TOOL_NAMES, CommandResult, ControlHandler, ControlServerConfig,
    ElementRef, EvaluateResult, InstanceToken, ListWindowsResult, PageEventBatch, PageState,
    ScreenshotResult, SelectionRegistry, SemanticNode, SnapshotResult, ToolError, WaitForResult,
    control_router, enumerate_discovery, serve_control_surface,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tower::ServiceExt as _;

const SESSION_HEADER: &str = "mcp-session-id";

/// Host stub: canned answers, an invocation counter that proves rejection
/// happened before dispatch, an echo journal for the interleave fixture,
/// and a page-event ring for internal subscription reads.
#[derive(Clone)]
struct StubHandler {
    invocations: Arc<AtomicUsize>,
    evaluated: Arc<Mutex<Vec<String>>>,
    events: Arc<Mutex<Vec<Value>>>,
    next_seq: Arc<AtomicU64>,
    epoch: Arc<Mutex<String>>,
}

impl Default for StubHandler {
    fn default() -> Self {
        // Seeded so resources/read still has a console event without a
        // preceding evaluate. Listen's single-trigger fixture uses
        // [`StubHandler::empty_ring`] so the first post-subscribe event
        // is the only one that can produce `resources/updated`.
        Self {
            invocations: Arc::new(AtomicUsize::new(0)),
            evaluated: Arc::new(Mutex::new(Vec::new())),
            events: Arc::new(Mutex::new(vec![json!({
                "seq": 1,
                "kind": "console",
                "level": "log",
                "text": "hello from stub"
            })])),
            next_seq: Arc::new(AtomicU64::new(2)),
            epoch: Arc::new(Mutex::new("epoch-1".to_owned())),
        }
    }
}

impl StubHandler {
    fn empty_ring() -> Self {
        Self {
            invocations: Arc::new(AtomicUsize::new(0)),
            evaluated: Arc::new(Mutex::new(Vec::new())),
            events: Arc::new(Mutex::new(Vec::new())),
            next_seq: Arc::new(AtomicU64::new(1)),
            epoch: Arc::new(Mutex::new("epoch-1".to_owned())),
        }
    }

    fn push_console(&self, text: &str) {
        let seq = self.next_seq.fetch_add(1, Ordering::SeqCst);
        self.events.lock().unwrap().push(json!({
            "seq": seq,
            "kind": "console",
            "level": "log",
            "text": text
        }));
    }

    fn reload_document(&self, new_epoch: &str, url: &str) {
        let mut events = self.events.lock().unwrap();
        events.clear();
        self.next_seq.store(2, Ordering::SeqCst);
        *self.epoch.lock().unwrap() = new_epoch.to_owned();
        // Matches shim.ts: fresh document install records full-document
        // navigation as seq 1.
        events.push(json!({
            "seq": 1,
            "kind": "navigation",
            "url": url,
        }));
    }
}

impl StubHandler {
    fn invocation_count(&self) -> usize {
        self.invocations.load(Ordering::SeqCst)
    }
}

fn semantic_root() -> SemanticNode {
    SemanticNode {
        element_ref: ElementRef::new("root").unwrap(),
        role: "document".to_owned(),
        name: None,
        value: None,
        states: BTreeSet::new(),
        children: Vec::new(),
    }
}

impl ControlHandler for StubHandler {
    async fn snapshot(
        &self,
        _request: longhorn_agent_control::SnapshotRequest,
    ) -> Result<SnapshotResult, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(SnapshotResult {
            window: longhorn_core::WindowId::new("main").unwrap(),
            webview: None,
            page: PageState {
                url: "http://localhost/".to_owned(),
                title: "stub".to_owned(),
            },
            root: semantic_root(),
        })
    }

    async fn click(
        &self,
        _request: longhorn_agent_control::ClickRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }

    async fn r#type(
        &self,
        _request: longhorn_agent_control::TypeRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }

    async fn press(
        &self,
        _request: longhorn_agent_control::PressRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }

    async fn scroll(
        &self,
        _request: longhorn_agent_control::ScrollRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }

    async fn drag(
        &self,
        _request: longhorn_agent_control::DragRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }

    async fn set_file_input(
        &self,
        _request: longhorn_agent_control::SetFileInputRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }

    async fn evaluate(
        &self,
        request: longhorn_agent_control::EvaluateRequest,
    ) -> Result<EvaluateResult, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        self.evaluated.lock().unwrap().push(request.js.clone());
        if request.js.contains("console.log") {
            self.push_console("only-once");
            return Ok(EvaluateResult { value: Value::Null });
        }
        Ok(EvaluateResult {
            value: Value::String(request.js),
        })
    }

    async fn read_page_events(
        &self,
        since_seq: u64,
        since_epoch: Option<&str>,
    ) -> Result<PageEventBatch, ToolError> {
        let events = self.events.lock().unwrap();
        let epoch = self.epoch.lock().unwrap().clone();
        let since = if since_epoch.is_some_and(|previous| previous != epoch) {
            0
        } else {
            since_seq
        };
        Ok(PageEventBatch {
            epoch,
            events: events
                .iter()
                .filter(|event| event["seq"].as_u64().unwrap() > since)
                .map(|event| serde_json::from_value(event.clone()).unwrap())
                .collect(),
            next_seq: self.next_seq.load(Ordering::SeqCst),
            dropped: 0,
        })
    }

    async fn wait_for(
        &self,
        _request: longhorn_agent_control::WaitForRequest,
    ) -> Result<WaitForResult, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(WaitForResult {})
    }

    async fn screenshot(
        &self,
        _request: longhorn_agent_control::ScreenshotRequest,
    ) -> Result<ScreenshotResult, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ScreenshotResult {
            window: longhorn_core::WindowId::new("main").unwrap(),
            png: vec![1, 2, 3],
        })
    }

    async fn command(
        &self,
        _request: longhorn_agent_control::CommandRequest,
    ) -> Result<CommandResult, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(CommandResult { output: None })
    }

    async fn list_windows(
        &self,
        _request: longhorn_agent_control::ListWindowsRequest,
    ) -> Result<ListWindowsResult, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ListWindowsResult {
            windows: Vec::new(),
        })
    }

    async fn resize_window(
        &self,
        _request: longhorn_agent_control::ResizeWindowRequest,
    ) -> Result<ActionReceipt, ToolError> {
        self.invocations.fetch_add(1, Ordering::SeqCst);
        Ok(ActionReceipt {})
    }
}

/// Router plus the token and stub the fixtures assert against.
fn app() -> (Router, InstanceToken, StubHandler) {
    let token = InstanceToken::generate().unwrap();
    let stub = StubHandler::default();
    (
        control_router(stub.clone(), token.clone(), SelectionRegistry::new("test")),
        token,
        stub,
    )
}

/// The `_meta` envelope revision 2026-07-28 requires (Card 227 capture).
fn meta() -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "conformance", "version": "0.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {}
    })
}

/// Builds one MCP POST with the revision-2026-07-28 header set.
struct McpRequest {
    token: Option<String>,
    origin: Option<String>,
    session_id: Option<String>,
}

impl McpRequest {
    fn authed(token: &InstanceToken) -> Self {
        Self {
            token: Some(token.as_str().to_owned()),
            origin: None,
            session_id: None,
        }
    }

    fn unauthenticated() -> Self {
        Self {
            token: None,
            origin: None,
            session_id: None,
        }
    }

    fn origin(mut self, origin: &str) -> Self {
        self.origin = Some(origin.to_owned());
        self
    }

    fn session_id(mut self, session_id: &str) -> Self {
        self.session_id = Some(session_id.to_owned());
        self
    }

    fn post(self, method: &str, name: Option<&str>, params: Value) -> Request<Body> {
        let body = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params,
        })
        .to_string();
        let mut builder = Request::builder()
            .method("POST")
            .uri("http://localhost/mcp")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", "2026-07-28")
            .header("mcp-method", method);
        if let Some(name) = name {
            builder = builder.header("mcp-name", name);
        }
        if let Some(token) = &self.token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(origin) = &self.origin {
            builder = builder.header(header::ORIGIN, origin);
        }
        if let Some(session_id) = &self.session_id {
            builder = builder.header(SESSION_HEADER, session_id);
        }
        builder.body(Body::from(body)).unwrap()
    }

    fn tools_list(self) -> Request<Body> {
        self.post("tools/list", None, json!({ "_meta": meta() }))
    }

    fn evaluate(self, js: &str) -> Request<Body> {
        self.post(
            "tools/call",
            Some("evaluate"),
            json!({ "name": "evaluate", "arguments": { "js": js }, "_meta": meta() }),
        )
    }

    fn tools_call(self, name: &str, arguments: Value) -> Request<Body> {
        self.post(
            "tools/call",
            Some(name),
            json!({ "name": name, "arguments": arguments, "_meta": meta() }),
        )
    }

    fn resources_list(self) -> Request<Body> {
        self.post("resources/list", None, json!({ "_meta": meta() }))
    }

    fn resources_read(self, uri: &str) -> Request<Body> {
        self.post(
            "resources/read",
            Some(uri),
            json!({ "uri": uri, "_meta": meta() }),
        )
    }

    fn listen_console(self) -> Request<Body> {
        self.listen_uris(&["longhorn://agent-control/console"])
    }

    fn listen_uris(self, uris: &[&str]) -> Request<Body> {
        self.post(
            "subscriptions/listen",
            None,
            json!({
                "notifications": {
                    "resourceSubscriptions": uris
                },
                "_meta": meta()
            }),
        )
    }
}

struct McpResponse {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

impl McpResponse {
    /// First SSE `data:` payload as JSON.
    fn json(&self) -> Value {
        let data = self
            .body
            .lines()
            .find_map(|line| line.strip_prefix("data: "))
            .unwrap_or_else(|| panic!("no SSE data line in: {}", self.body));
        serde_json::from_str(data).unwrap()
    }
}

async fn exchange(app: Router, request: Request<Body>) -> McpResponse {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    McpResponse {
        status,
        headers,
        body: String::from_utf8(bytes.to_vec()).unwrap(),
    }
}

#[tokio::test]
async fn malformed_request_body_is_a_bad_request() {
    let (app, token, _stub) = app();
    let (parts, _) = McpRequest::authed(&token).tools_list().into_parts();
    let request = Request::from_parts(parts, Body::from("{"));

    let response = exchange(app, request).await;

    assert_eq!(
        response.status,
        StatusCode::BAD_REQUEST,
        "{}",
        response.body
    );
}

#[tokio::test]
async fn tool_names_match_the_contract_vocabulary() {
    let (app, token, _stub) = app();

    let response = exchange(app.clone(), McpRequest::authed(&token).tools_list()).await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
    let payload = response.json();
    let mut names: Vec<&str> = payload["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    // Raw identifiers must not leak onto the wire: `r#type` serves as `type`.
    // CONTROL_TOOL_NAMES is the single vocabulary list; this fixture
    // asserts the live server matches it rather than a second typed copy.
    assert_eq!(names, CONTROL_TOOL_NAMES);
}

#[tokio::test]
async fn event_resources_are_listed_and_readable() {
    let (app, token, stub) = app();

    let response = exchange(app.clone(), McpRequest::authed(&token).resources_list()).await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
    let payload = response.json();
    let mut uris: Vec<&str> = payload["result"]["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|resource| resource["uri"].as_str().unwrap())
        .collect();
    uris.sort_unstable();
    assert_eq!(
        uris,
        [
            "longhorn://agent-control/console",
            "longhorn://agent-control/error",
            "longhorn://agent-control/navigation",
            "longhorn://agent-control/selection",
        ]
    );

    let response = exchange(
        app,
        McpRequest::authed(&token).resources_read("longhorn://agent-control/console"),
    )
    .await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
    let payload = response.json();
    let text = payload["result"]["contents"][0]["text"]
        .as_str()
        .expect("resource text");
    let body: Value = serde_json::from_str(text).unwrap();
    assert_eq!(body["events"][0]["text"], "hello from stub");
    assert_eq!(body["dropped"], 0);
    assert_eq!(body["epoch"], "epoch-1");
    assert!(stub.evaluated.lock().unwrap().is_empty());
}

/// One `console.log` after subscribe must produce `resources/updated`.
/// Using `nextSeq` as the listen cursor drops that first event (Card 237).
#[tokio::test]
async fn listen_delivers_the_first_event_after_subscribe() {
    let token = InstanceToken::generate().unwrap();
    let stub = StubHandler::empty_ring();
    let app = control_router(stub.clone(), token.clone(), SelectionRegistry::new("test"));

    let response = app
        .clone()
        .oneshot(McpRequest::authed(&token).listen_console())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "listen should 200");
    let mut body = response.into_body();
    let mut buf = String::new();

    async fn pull_until(
        body: &mut axum::body::Body,
        buf: &mut String,
        needle: &str,
        bound: Duration,
    ) -> bool {
        let deadline = tokio::time::Instant::now() + bound;
        while tokio::time::Instant::now() < deadline {
            if buf.contains(needle) {
                return true;
            }
            match tokio::time::timeout(Duration::from_millis(100), body.frame()).await {
                Ok(Some(Ok(frame))) => {
                    if let Ok(data) = frame.into_data() {
                        buf.push_str(&String::from_utf8_lossy(&data));
                    }
                }
                Ok(Some(Err(_))) | Ok(None) => return buf.contains(needle),
                Err(_) => {}
            }
        }
        buf.contains(needle)
    }

    assert!(
        pull_until(
            &mut body,
            &mut buf,
            "notifications/subscriptions/acknowledged",
            Duration::from_secs(30),
        )
        .await,
        "listen never acknowledged: {buf}"
    );

    #[cfg(feature = "agent-control-evaluate")]
    {
        let eval = exchange(
            app,
            McpRequest::authed(&token).evaluate("console.log('only-once')"),
        )
        .await;
        assert_eq!(eval.status, StatusCode::OK, "{}", eval.body);
    }
    #[cfg(not(feature = "agent-control-evaluate"))]
    {
        stub.push_console("only-once");
    }

    assert!(
        pull_until(
            &mut body,
            &mut buf,
            "notifications/resources/updated",
            Duration::from_secs(30),
        )
        .await,
        "single trigger after subscribe produced no resources/updated: {buf}"
    );
    assert!(
        buf.contains("longhorn://agent-control/console"),
        "updated did not name the console URI: {buf}"
    );
    #[cfg(feature = "agent-control-evaluate")]
    assert_eq!(
        *stub.evaluated.lock().unwrap(),
        ["console.log('only-once')"]
    );
    #[cfg(not(feature = "agent-control-evaluate"))]
    assert!(stub.evaluated.lock().unwrap().is_empty());
}

/// Across a page reload, the in-page event ring restarts at seq 1 with a new
/// document epoch. Listen must reset its cursor and still deliver the new
/// document's seq 1 event even though the pre-reload cursor was higher.
#[tokio::test]
async fn listen_delivers_events_across_page_reload() {
    let token = InstanceToken::generate().unwrap();
    let stub = StubHandler::empty_ring();
    let app = control_router(stub.clone(), token.clone(), SelectionRegistry::new("test"));

    let response = app
        .clone()
        .oneshot(McpRequest::authed(&token).listen_uris(&[
            "longhorn://agent-control/console",
            "longhorn://agent-control/navigation",
        ]))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body();
    let mut buf = String::new();

    async fn pull_until_count(
        body: &mut axum::body::Body,
        buf: &mut String,
        needle: &str,
        expected: usize,
        bound: Duration,
    ) -> bool {
        let deadline = tokio::time::Instant::now() + bound;
        while tokio::time::Instant::now() < deadline {
            if buf.matches(needle).count() >= expected {
                return true;
            }
            match tokio::time::timeout(Duration::from_millis(100), body.frame()).await {
                Ok(Some(Ok(frame))) => {
                    if let Ok(data) = frame.into_data() {
                        buf.push_str(&String::from_utf8_lossy(&data));
                    }
                }
                Ok(Some(Err(_))) | Ok(None) => return buf.matches(needle).count() >= expected,
                Err(_) => {}
            }
        }
        buf.matches(needle).count() >= expected
    }

    assert!(
        pull_until_count(
            &mut body,
            &mut buf,
            "notifications/subscriptions/acknowledged",
            1,
            Duration::from_secs(30),
        )
        .await,
        "listen never acknowledged: {buf}"
    );

    // Advance the pre-reload cursor past seq 1 (push 3 events -> seq = 3).
    stub.push_console("pre-1");
    stub.push_console("pre-2");
    stub.push_console("pre-3");
    assert!(
        pull_until_count(
            &mut body,
            &mut buf,
            "notifications/resources/updated",
            3,
            Duration::from_secs(30),
        )
        .await,
        "pre-reload events were not delivered: {buf}"
    );

    // Simulate a page reload: ring resets to seq 1 (navigation) with a new
    // document epoch, followed by an early console event at seq 2.
    stub.reload_document("epoch-2", "http://localhost/reloaded");
    stub.push_console("post-reload-seq-2");

    assert!(
        pull_until_count(
            &mut body,
            &mut buf,
            "notifications/resources/updated",
            5,
            Duration::from_secs(30),
        )
        .await,
        "post-reload navigation + console events were lost across reload: {buf}"
    );
    assert!(
        buf.contains("longhorn://agent-control/navigation"),
        "full-document navigation URI was not delivered across reload: {buf}"
    );
}

/// In a mixed subscription (selection + console), rapid selection updates
/// faster than the 50 ms page poll must not starve or reset the page poll.
#[tokio::test]
async fn listen_mixed_selection_and_page_events_does_not_starve_page_polls() {
    let token = InstanceToken::generate().unwrap();
    let stub = StubHandler::empty_ring();
    let registry = SelectionRegistry::new("test");
    let app = control_router(stub.clone(), token.clone(), registry.clone());

    let response = app
        .clone()
        .oneshot(McpRequest::authed(&token).listen_uris(&[
            "longhorn://agent-control/console",
            "longhorn://agent-control/selection",
        ]))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body();
    let mut buf = String::new();

    // Drive selection updates continuously every 10 ms (5x faster than the 50 ms
    // page poll) until both actual `notifications/resources/updated` messages
    // arrive; never stop churning before the assertion completes.
    let reg = registry.clone();
    let spammer = tokio::spawn(async move {
        loop {
            let wait = reg
                .begin(longhorn_agent_control::BeginSelectionRequest {
                    kind: longhorn_agent_control::SelectionKind::Open,
                    directory: false,
                    multiple: false,
                    filters: Vec::new(),
                    title: None,
                    default_path: None,
                    window: None,
                    webview: None,
                })
                .unwrap();
            let id = wait.id().clone();
            let _ = reg.reject(&id, "cancelled by test".to_owned());
            let _ = wait.await;
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });

    stub.push_console("during-selection-burst");

    let mut saw_selection_update = false;
    let mut saw_console_update = false;
    let mut pending_line = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    while tokio::time::Instant::now() < deadline && !(saw_selection_update && saw_console_update) {
        match tokio::time::timeout(Duration::from_millis(50), body.frame()).await {
            Ok(Some(Ok(frame))) => {
                if let Ok(data) = frame.into_data() {
                    let chunk = String::from_utf8_lossy(&data);
                    buf.push_str(&chunk);
                    pending_line.push_str(&chunk);
                    while let Some(pos) = pending_line.find('\n') {
                        let line = pending_line[..pos].trim_end_matches('\r');
                        if let Some(payload) = line.strip_prefix("data: ")
                            && let Ok(msg) = serde_json::from_str::<Value>(payload)
                            && msg["method"] == "notifications/resources/updated"
                        {
                            match msg["params"]["uri"].as_str() {
                                Some("longhorn://agent-control/selection") => {
                                    saw_selection_update = true;
                                }
                                Some("longhorn://agent-control/console") => {
                                    saw_console_update = true;
                                }
                                _ => {}
                            }
                        }
                        pending_line.drain(..=pos);
                    }
                }
            }
            Ok(Some(Err(_))) | Ok(None) => break,
            Err(_) => {}
        }
    }
    spammer.abort();

    assert!(
        saw_selection_update,
        "selection notifications/resources/updated missing in mixed listen: {buf}"
    );
    assert!(
        saw_console_update,
        "console notifications/resources/updated was starved by selection churn: {buf}"
    );
}

#[tokio::test]
async fn no_session_id_is_ever_minted_or_echoed() {
    let (app, token, _stub) = app();

    for request in [
        McpRequest::authed(&token).tools_list(),
        McpRequest::authed(&token).evaluate("1 + 1"),
        // A client-supplied session id must not be echoed either.
        McpRequest::authed(&token)
            .session_id("bogus-session")
            .tools_list(),
    ] {
        let response = exchange(app.clone(), request).await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert!(
            !response.headers.contains_key(SESSION_HEADER),
            "session id header leaked: {:?}",
            response.headers
        );
        assert!(!response.body.contains("bogus-session"));
    }
}

#[tokio::test]
async fn get_and_delete_answer_405() {
    let (app, token, _stub) = app();

    for method in ["GET", "DELETE"] {
        let request = Request::builder()
            .method(method)
            .uri("http://localhost/mcp")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header(header::AUTHORIZATION, format!("Bearer {}", token.as_str()))
            .body(Body::empty())
            .unwrap();
        let response = exchange(app.clone(), request).await;
        assert_eq!(response.status, StatusCode::METHOD_NOT_ALLOWED, "{method}");
        assert_eq!(
            response.headers.get(header::ALLOW).unwrap(),
            "POST",
            "{method}"
        );
    }
}

#[tokio::test]
async fn missing_or_wrong_token_is_rejected_before_dispatch() {
    let (app, token, stub) = app();

    for request in [
        McpRequest::unauthenticated().tools_list(),
        McpRequest::unauthenticated().evaluate("1 + 1"),
        McpRequest {
            token: Some("wrong-token".to_owned()),
            origin: None,
            session_id: None,
        }
        .tools_list(),
    ] {
        let response = exchange(app.clone(), request).await;
        assert_eq!(
            response.status,
            StatusCode::UNAUTHORIZED,
            "{}",
            response.body
        );
        assert_eq!(
            response.headers.get(header::WWW_AUTHENTICATE).unwrap(),
            "Bearer realm=\"longhorn-agent-control\""
        );
    }
    assert_eq!(
        stub.invocation_count(),
        0,
        "a rejected request reached tool dispatch"
    );

    // Positive control: the valid token passes the same guard.
    let response = exchange(app.clone(), McpRequest::authed(&token).tools_list()).await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
}

#[tokio::test]
async fn browser_origins_are_rejected_before_dispatch() {
    let (app, token, stub) = app();

    for origin in [
        "https://evil.example",
        "null",
        "http://127.0.0.1.evil.example",
    ] {
        let response = exchange(
            app.clone(),
            McpRequest::authed(&token).origin(origin).tools_list(),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN, "origin {origin}");
    }
    assert_eq!(
        stub.invocation_count(),
        0,
        "a rejected origin reached tool dispatch"
    );

    // Loopback origins and absent origins pass the guard.
    for origin in [
        None,
        Some("http://localhost:5173"),
        Some("http://127.0.0.1:8080"),
    ] {
        let request = match origin {
            Some(origin) => McpRequest::authed(&token).origin(origin).tools_list(),
            None => McpRequest::authed(&token).tools_list(),
        };
        let response = exchange(app.clone(), request).await;
        assert_eq!(response.status, StatusCode::OK, "origin {origin:?}");
    }
    assert_eq!(stub.invocation_count(), 0, "tools/list runs no tool");
}

#[cfg(not(feature = "agent-control-evaluate"))]
#[tokio::test]
async fn evaluate_answers_typed_unsupported() {
    let (app, token, stub) = app();

    let response = exchange(app, McpRequest::authed(&token).evaluate("1 + 1")).await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
    let body = response.json();
    let result = &body["result"];
    assert_eq!(result["isError"], json!(true), "{body}");
    let content: Value =
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(content["error"], "unsupported", "{content}");
    assert!(
        content["message"]
            .as_str()
            .unwrap_or("")
            .contains("agent-control-evaluate"),
        "{content}"
    );
    assert_eq!(
        stub.invocation_count(),
        0,
        "omitted evaluate must not reach the host handler"
    );
}

#[cfg(feature = "agent-control-evaluate")]
#[tokio::test]
async fn two_clients_interleave_without_cross_talk() {
    let (app, token, stub) = app();

    let mut set = tokio::task::JoinSet::new();
    for client in ["a", "b"] {
        for index in 0..8 {
            let app = app.clone();
            let token = token.clone();
            let js = format!("{client}-{index}");
            set.spawn(async move {
                let response = exchange(app, McpRequest::authed(&token).evaluate(&js)).await;
                assert_eq!(response.status, StatusCode::OK, "{}", response.body);
                (js, response.json())
            });
        }
    }

    let mut answered = BTreeSet::new();
    while let Some(outcome) = set.join_next().await {
        let (sent, body) = outcome.unwrap();
        let result = &body["result"];
        assert_eq!(result["isError"], json!(false), "{body}");
        let content: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        // The echo that came back is exactly the request this client sent.
        assert_eq!(content["value"], json!(sent));
        answered.insert(sent);
    }
    assert_eq!(answered.len(), 16);

    let mut journal = stub.evaluated.lock().unwrap().clone();
    journal.sort();
    assert_eq!(journal, answered.into_iter().collect::<Vec<_>>());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_drains_an_open_listen_stream_and_removes_discovery() {
    let root = TempDir::new().unwrap();
    let dir = root.path().join("agent-control");
    let config = ControlServerConfig {
        app_id: "dev.example.conformance".to_owned(),
        discovery_dir: dir.clone(),
        port: 0,
    };

    let (shutdown, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let mut server = tokio::spawn(serve_control_surface(
        config,
        StubHandler::default(),
        SelectionRegistry::new("dev.example.conformance"),
        async {
            let _ = shutdown_rx.await;
        },
    ));

    // The file appears on serve, carrying the real bound port and the token
    // an agent would read.
    let record = {
        let mut found = None;
        for _ in 0..200 {
            let scan = enumerate_discovery(&dir).unwrap();
            if let Some(record) = scan.instances.into_iter().next() {
                found = Some(record);
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        found.expect("discovery file appears while serving")
    };
    assert!(record.is_live());
    assert_eq!(record.file().pid, std::process::id());
    let port = record.file().port;
    assert_ne!(port, 0, "the ephemeral port must be resolved");
    let token = record.file().token.clone();

    // One real-loopback request: the wired stack answers, still stateless.
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/list",
        "params": { "_meta": meta() },
    })
    .to_string();
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nAuthorization: Bearer {}\r\nMcp-Protocol-Version: 2026-07-28\r\nMcp-Method: tools/list\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        token.as_str(),
        body.len(),
    );
    tokio::io::AsyncWriteExt::write_all(&mut stream, request.as_bytes())
        .await
        .unwrap();
    let mut raw = Vec::new();
    tokio::io::AsyncReadExt::read_to_end(&mut stream, &mut raw)
        .await
        .unwrap();
    let raw = String::from_utf8(raw).unwrap();
    assert!(raw.starts_with("HTTP/1.1 200"), "{raw}");
    assert!(raw.contains("\"evaluate\""), "{raw}");
    assert!(!raw.to_ascii_lowercase().contains(SESSION_HEADER), "{raw}");

    let mut listener = BufReader::new(
        tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap(),
    );
    let body = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "subscriptions/listen",
        "params": {
            "notifications": {"resourceSubscriptions": ["longhorn://agent-control/selection"]},
            "_meta": meta(),
        },
    })
    .to_string();
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nAuthorization: Bearer {}\r\nMcp-Protocol-Version: 2026-07-28\r\nMcp-Method: subscriptions/listen\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        token.as_str(),
        body.len(),
    );
    listener.write_all(request.as_bytes()).await.unwrap();
    tokio::time::timeout(Duration::from_secs(30), async {
        let mut line = String::new();
        loop {
            line.clear();
            assert_ne!(
                listener.read_line(&mut line).await.unwrap(),
                0,
                "stream ended before acknowledgment"
            );
            if line.contains("notifications/subscriptions/acknowledged") {
                break;
            }
        }
    })
    .await
    .expect("listen stream acknowledged the subscription");

    // Keep the client connected until the server has finished shutting down.
    shutdown.send(()).unwrap();
    let Ok(result) = tokio::time::timeout(Duration::from_secs(30), &mut server).await else {
        server.abort();
        panic!("shutdown stalled on the open subscription");
    };
    let receipt = result.unwrap().unwrap();
    assert_eq!(receipt.bound.port(), port);
    assert!(enumerate_discovery(&dir).unwrap().instances.is_empty());
}

#[tokio::test]
async fn answer_selection_settles_a_pending_request_over_mcp() {
    use std::fs::File;

    use longhorn_agent_control::{BeginSelectionRequest, SelectionKind, path_string};

    let token = InstanceToken::generate().unwrap();
    let stub = StubHandler::default();
    let registry = SelectionRegistry::new("app:1");
    let app = control_router(stub, token.clone(), registry.clone());

    let dir = TempDir::new().unwrap();
    let file = dir.path().join("leaf.txt");
    File::create(&file).unwrap();

    let wait = registry
        .begin(BeginSelectionRequest {
            kind: SelectionKind::Open,
            directory: false,
            multiple: false,
            filters: Vec::new(),
            title: Some("Open".to_owned()),
            default_path: None,
            window: Some("main".to_owned()),
            webview: None,
        })
        .unwrap();
    let id = wait.id().as_str().to_owned();

    let listed = exchange(
        app.clone(),
        McpRequest::authed(&token).resources_read("longhorn://agent-control/selection"),
    )
    .await;
    assert_eq!(listed.status, StatusCode::OK, "{}", listed.body);
    let payload = listed.json();
    let text = payload["result"]["contents"][0]["text"]
        .as_str()
        .expect("selection resource text");
    let body: Value = serde_json::from_str(text).unwrap();
    assert_eq!(body["pending"][0]["id"], id);
    assert_eq!(body["pending"][0]["instance"], "app:1");
    assert_eq!(body["pending"][0]["kind"], "open");

    let answered = exchange(
        app.clone(),
        McpRequest::authed(&token).tools_call(
            "answer_selection",
            json!({ "id": id, "paths": [path_string(&file)] }),
        ),
    )
    .await;
    assert_eq!(answered.status, StatusCode::OK, "{}", answered.body);
    let answered_json = answered.json();
    assert_eq!(
        answered_json["result"]["isError"],
        json!(false),
        "{answered_json}"
    );

    let outcome = wait.await;
    assert!(
        matches!(outcome, longhorn_agent_control::SelectionOutcome::Answered(ref paths) if *paths == [path_string(&file)]),
        "{outcome:?}"
    );

    let duplicate = exchange(
        app,
        McpRequest::authed(&token).tools_call(
            "answer_selection",
            json!({ "id": id, "paths": [path_string(&file)] }),
        ),
    )
    .await;
    let dup_json = duplicate.json();
    assert_eq!(dup_json["result"]["isError"], json!(true), "{dup_json}");
    let error: Value =
        serde_json::from_str(dup_json["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(error["error"], "settledSelection");
}

#[tokio::test]
async fn reject_selection_resolves_the_waiter_as_plugin_null() {
    use longhorn_agent_control::{BeginSelectionRequest, SelectionKind};

    let token = InstanceToken::generate().unwrap();
    let stub = StubHandler::default();
    let registry = SelectionRegistry::new("app:1");
    let app = control_router(stub, token.clone(), registry.clone());

    let wait = registry
        .begin(BeginSelectionRequest {
            kind: SelectionKind::Open,
            directory: true,
            multiple: false,
            filters: Vec::new(),
            title: None,
            default_path: None,
            window: None,
            webview: None,
        })
        .unwrap();
    let id = wait.id().as_str().to_owned();

    let rejected = exchange(
        app,
        McpRequest::authed(&token).tools_call(
            "reject_selection",
            json!({ "id": id, "reason": "cancelled by agent" }),
        ),
    )
    .await;
    assert_eq!(rejected.status, StatusCode::OK, "{}", rejected.body);
    let rejected_json = rejected.json();
    assert_eq!(
        rejected_json["result"]["isError"],
        json!(false),
        "{rejected_json}"
    );
    assert_eq!(
        wait.await,
        longhorn_agent_control::SelectionOutcome::Rejected {
            reason: "cancelled by agent".to_owned()
        }
    );
}
