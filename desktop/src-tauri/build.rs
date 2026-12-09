fn main() {
  // 쌤드롭 화면이 부를 수 있는 명령 → capabilities/*.json 의 allow-… 권한이 만들어짐
  tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
    "desk_state",
    "desk_set_mode",
    "desk_set_width",
    "desk_hide",
    "desk_show",
    "desk_open_url",
    "desk_open_window",
    "desk_set_badge",
    "desk_set_hold",
    "desk_pause",
    "desk_set_monitor",
    "desk_show_file",
    "desk_quit",
    "desk_enter",
  ])))
  .expect("build script");
}
