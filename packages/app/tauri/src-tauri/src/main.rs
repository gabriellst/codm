// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // NO GPU, NO GL COMPOSITING (2026-11-30 VPS incident) — on a Linux box without a GPU, WebKitGTK's
    // accelerated compositing runs through llvmpipe (GL emulated on the CPU): the page process sat at
    // 200–300% CPU from the first frame, the window froze and WebKit then killed the page (a white
    // window). With compositing off it idles at ~35%. The console is a mostly static page, so the
    // software path costs nothing visible on a machine that does have a GPU either.
    //
    // Set HERE, before `run()` builds anything: the web process inherits the environment when it is
    // spawned, and nothing else is running yet to read it concurrently. An operator who wants the GPU
    // path back sets `WEBKIT_DISABLE_COMPOSITING_MODE=0` — an explicit value is never overridden.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }
    codm_desktop_lib::run()
}
