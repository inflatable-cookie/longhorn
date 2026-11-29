The command, config, history, history-tree, licence, notifications, operation,
settings, transfer (including Surface transfer), and update Tauri commands
now take `tauri::Webview<R>` so the main UI can invoke them in windows that
host native-content islands. Child webviews receive a typed refusal. For Rust
calls and custom command wrappers, pass the invoking `Webview<R>`. When
calling from native code with a `WebviewWindow<R>`, use
`window.as_ref().clone()`. Existing Tauri command registrations and renderer
invokes use the same names and payloads.
