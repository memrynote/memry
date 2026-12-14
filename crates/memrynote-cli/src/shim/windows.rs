use super::SHIM_MARKER;

pub(super) fn render(target: &str) -> String {
    // cmd expands %VAR% even in quotes. Decode only the path as UTF-8;
    // restore the caller's code page before launching the app.
    let target = target.replace('%', "%%");
    let header = format!("@echo off\r\n@rem {SHIM_MARKER}\r\nsetlocal DisableDelayedExpansion\r\n");
    if target.is_ascii() {
        return format!("{header}\"{target}\" --cli %*\r\n");
    }
    format!(
        "{header}set \"oldcp=\"\r\n\
         for /f \"tokens=2 delims=:\" %%p in ('chcp') do set \"oldcp=%%p\"\r\n\
         if not defined oldcp exit /b 1\r\nchcp 65001 >nul || exit /b 1\r\n\
         set \"app={target}\"\r\nchcp %oldcp% >nul || exit /b 1\r\n\
         \"%app%\" --cli %*\r\n"
    )
}
