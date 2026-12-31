#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    if std::env::args_os().nth(1).as_deref().and_then(std::ffi::OsStr::to_str) == Some("--capture-helper") {
        return endurance_lib::capture::helper::run_capture_helper_cli();
    }
    if std::env::args_os().nth(1).as_deref().and_then(std::ffi::OsStr::to_str) == Some("--debug-capture") {
        return endurance_lib::capture::debug::run();
    }
    endurance_lib::run();
    std::process::ExitCode::SUCCESS
}
