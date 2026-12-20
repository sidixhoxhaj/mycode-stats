//! The user's date and time formats, as set in the OS. The webview only knows the UI language, so on
//! a Mac in English with a Dutch region, or with 24-hour time turned on, it would show US dates and
//! 12-hour times. We ask the OS instead (no extra crates: CoreFoundation / kernel32 directly).

use serde::Serialize;

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct SystemFormats {
    /// BCP 47 tag for the region's formats, e.g. "en-NL". Empty when unknown.
    pub locale: String,
    /// True for 12-hour, false for 24-hour, None when unknown.
    pub hour12: Option<bool>,
    /// The short numeric date pattern, ICU style ("dd-MM-y"). Empty when unknown.
    pub date: String,
}

#[tauri::command]
pub fn system_formats() -> SystemFormats {
    let (id, date, time) = os::read();
    SystemFormats {
        locale: bcp47(&id),
        hour12: hour12(&time),
        date: date.replace("yyyy", "y").replace('\'', ""),
    }
}

/// "en_US@rg=nlzzzz" → "en-NL" (a region override wins), "de_DE.UTF-8" → "de-DE", "C" → "".
fn bcp47(id: &str) -> String {
    let (base, extra) = id.split_once('@').unwrap_or((id, ""));
    let base = base.split('.').next().unwrap_or("");
    if base.is_empty() || base == "C" || base == "POSIX" {
        return String::new();
    }
    let mut parts: Vec<String> = base.split(['_', '-']).map(str::to_string).collect();
    let region = extra
        .split(';')
        .find_map(|kv| kv.strip_prefix("rg="))
        .filter(|r| r.len() >= 2 && r.is_char_boundary(2))
        .map(|r| r[..2].to_ascii_uppercase());
    if let Some(r) = region {
        parts.truncate(1);
        parts.push(r);
    }
    let ok = parts
        .iter()
        .all(|p| !p.is_empty() && p.len() <= 8 && p.chars().all(|c| c.is_ascii_alphanumeric()));
    if ok {
        parts.join("-")
    } else {
        String::new()
    }
}

/// From a time pattern: "h:mm a" / "h:mm tt" → 12-hour, "HH:mm" → 24-hour. Quoted text is skipped.
fn hour12(pattern: &str) -> Option<bool> {
    let mut quoted = false;
    for c in pattern.chars() {
        match c {
            '\'' => quoted = !quoted,
            'h' | 'K' | 'a' | 't' if !quoted => return Some(true),
            'H' | 'k' if !quoted => return Some(false),
            _ => {}
        }
    }
    None
}

#[cfg(target_os = "macos")]
mod os {
    use std::ffi::{c_char, c_void, CStr};
    type Ref = *const c_void;
    const UTF8: u32 = 0x0800_0100;
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFLocaleCopyCurrent() -> Ref;
        fn CFLocaleGetIdentifier(locale: Ref) -> Ref;
        fn CFDateFormatterCreate(alloc: Ref, locale: Ref, date: isize, time: isize) -> Ref;
        fn CFDateFormatterGetFormat(f: Ref) -> Ref;
        fn CFStringGetCString(s: Ref, buf: *mut c_char, size: isize, enc: u32) -> u8;
        fn CFRelease(o: Ref);
    }

    fn text(s: Ref) -> String {
        if s.is_null() {
            return String::new();
        }
        let mut buf = [0 as c_char; 256];
        // SAFETY: `s` is a valid CFString; the buffer size is passed, and the result is NUL-terminated.
        unsafe {
            if CFStringGetCString(s, buf.as_mut_ptr(), buf.len() as isize, UTF8) == 0 {
                return String::new();
            }
            CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned()
        }
    }

    /// Pattern of a formatter with only a date (short) or only a time (short).
    fn pattern(locale: Ref, date: isize, time: isize) -> String {
        // SAFETY: Create returns an owned formatter (released here); GetFormat's string is borrowed from it.
        unsafe {
            let f = CFDateFormatterCreate(std::ptr::null(), locale, date, time);
            if f.is_null() {
                return String::new();
            }
            let s = text(CFDateFormatterGetFormat(f));
            CFRelease(f);
            s
        }
    }

    /// (locale id, short date pattern, short time pattern). The current locale carries the user's
    /// overrides from System Settings (region, 24-hour time, date format).
    pub fn read() -> (String, String, String) {
        // SAFETY: CopyCurrent returns an owned locale (released here); GetIdentifier's string is borrowed.
        unsafe {
            let l = CFLocaleCopyCurrent();
            if l.is_null() {
                return Default::default();
            }
            let out = (
                text(CFLocaleGetIdentifier(l)),
                pattern(l, 1, 0),
                pattern(l, 0, 1),
            );
            CFRelease(l);
            out
        }
    }
}

#[cfg(windows)]
mod os {
    const LOCALE_SNAME: u32 = 0x5c;
    const LOCALE_SSHORTDATE: u32 = 0x1f;
    const LOCALE_SSHORTTIME: u32 = 0x79;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocaleInfoEx(name: *const u16, kind: u32, data: *mut u16, len: i32) -> i32;
    }

    /// One value of the user's default locale (a null name means "the user's settings").
    fn info(kind: u32) -> String {
        let mut buf = [0u16; 128];
        // SAFETY: the buffer and its length are passed; the call writes at most that many units.
        let n =
            unsafe { GetLocaleInfoEx(std::ptr::null(), kind, buf.as_mut_ptr(), buf.len() as i32) };
        if n <= 1 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..(n as usize - 1)])
    }

    /// Windows patterns ("dd-MM-yyyy", "HH:mm", "h:mm tt") read the same way as ICU's here.
    pub fn read() -> (String, String, String) {
        (
            info(LOCALE_SNAME),
            info(LOCALE_SSHORTDATE),
            info(LOCALE_SSHORTTIME),
        )
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod os {
    /// Linux: the locale for times, from the environment. No separate 12/24-hour setting.
    pub fn read() -> (String, String, String) {
        let id = ["LC_ALL", "LC_TIME", "LANG"]
            .iter()
            .filter_map(|k| std::env::var(k).ok())
            .find(|v| !v.is_empty())
            .unwrap_or_default();
        (id, String::new(), String::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_ids_become_bcp47() {
        assert_eq!(bcp47("en_NL"), "en-NL");
        assert_eq!(bcp47("en_US@rg=nlzzzz"), "en-NL");
        assert_eq!(bcp47("de_DE.UTF-8"), "de-DE");
        assert_eq!(bcp47("nl-NL"), "nl-NL");
        assert_eq!(bcp47("C"), "");
        assert_eq!(bcp47("zh-Hans-CN"), "zh-Hans-CN");
        assert_eq!(bcp47("x;rm -rf"), "");
    }

    #[test]
    fn reads_this_machine() {
        let f = system_formats();
        println!("{f:?}");
        assert!(f.locale.is_empty() || f.locale.contains('-') || f.locale.len() == 2);
    }

    #[test]
    fn time_patterns_tell_the_hour_cycle() {
        assert_eq!(hour12("HH:mm"), Some(false));
        assert_eq!(hour12("h:mm a"), Some(true));
        assert_eq!(hour12("h:mm tt"), Some(true));
        assert_eq!(hour12("'h' HH:mm"), Some(false));
        assert_eq!(hour12(""), None);
    }
}
