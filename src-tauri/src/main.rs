#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    if std::env::args().nth(1).as_deref() == Some("--capture-helper") {
        return pandora_lib::capture::helper::run_capture_helper_cli();
    }
    pandora_lib::run();
    std::process::ExitCode::SUCCESS
}
