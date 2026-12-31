//! Optional, read-only Npcap backend. No import library or SDK is linked.
//! Keep the small C ABI here so there is no path that can call an unprobed symbol.
use std::ffi::{c_char, c_int, c_void, CStr, CString, OsString};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut, NonNull};
use std::sync::{Arc, Mutex, OnceLock};

use libloading::os::windows::Library;
use windows_sys::Win32::{
    Globalization::{MultiByteToWideChar, CP_ACP},
    Networking::WinSock::{AF_INET, AF_INET6, SOCKADDR, SOCKADDR_IN, SOCKADDR_IN6},
    System::{
        LibraryLoader::{LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32},
        SystemInformation::GetSystemDirectoryW,
    },
};

use super::{
    classify_adapter_kind, classify_pcap_error, format_adapter_label, CaptureSourceError as Error,
    Frame, NetworkAdapterInfo, ALBION_BPF_FILTER, SNAPLEN,
};

type Handle = *mut c_void;
const PCAP_ERRBUF_SIZE: usize = 256;

// Npcap pcap.h. Windows C long (including both timeval fields) is 32 bits on x64.
#[repr(C)]
struct Header {
    seconds: i32,
    micros: i32,
    captured_len: u32,
    original_len: u32,
}

#[repr(C)]
struct Program {
    len: u32,
    instructions: *mut c_void,
}

#[repr(C)]
struct Device {
    next: *mut Device,
    name: *mut c_char,
    description: *mut c_char,
    addresses: *mut Address,
    flags: u32,
}

#[repr(C)]
struct Address {
    next: *mut Address,
    addr: *mut SOCKADDR,
    netmask: *mut SOCKADDR,
    broadcast: *mut SOCKADDR,
    destination: *mut SOCKADDR,
}

// Fail both MSVC and MinGW builds at compile time on an ABI mismatch.
// The ABI follows Npcap SDK Include/pcap/{pcap,bpf}.h (Windows LLP64).
const _: () = {
    use std::mem::{align_of, offset_of, size_of};
    assert!(PCAP_ERRBUF_SIZE == 256);
    assert!(size_of::<std::ffi::c_long>() == 4);
    assert!(size_of::<Header>() == 16 && align_of::<Header>() == 4);
    assert!(offset_of!(Header, seconds) == 0 && offset_of!(Header, micros) == 4);
    assert!(offset_of!(Header, captured_len) == 8 && offset_of!(Header, original_len) == 12);
    let ptr = size_of::<Handle>();
    assert!(size_of::<Program>() == 2 * ptr && align_of::<Program>() == ptr);
    assert!(offset_of!(Program, len) == 0 && offset_of!(Program, instructions) == ptr);
    assert!(size_of::<Device>() == 5 * ptr && align_of::<Device>() == ptr);
    assert!(offset_of!(Device, next) == 0 && offset_of!(Device, name) == ptr);
    assert!(offset_of!(Device, description) == 2 * ptr);
    assert!(offset_of!(Device, addresses) == 3 * ptr && offset_of!(Device, flags) == 4 * ptr);
    assert!(size_of::<Address>() == 5 * ptr && align_of::<Address>() == ptr);
    assert!(offset_of!(Address, next) == 0 && offset_of!(Address, addr) == ptr);
    assert!(offset_of!(Address, netmask) == 2 * ptr);
    assert!(offset_of!(Address, broadcast) == 3 * ptr && offset_of!(Address, destination) == 4 * ptr);
    assert!(size_of::<SOCKADDR_IN>() == 16 && offset_of!(SOCKADDR_IN, sin_addr) == 4);
    assert!(size_of::<SOCKADDR_IN6>() == 28 && offset_of!(SOCKADDR_IN6, sin6_addr) == 8);
};

macro_rules! npcap_api {
    ($($name:ident: $signature:ty),+ $(,)?) => {
        struct Api {
            $($name: $signature,)+
            _library: Library,
        }

        impl Api {
            fn load(path: &Path) -> Result<Self, Error> {
                if !path.is_absolute() {
                    return Err(missing("ruta no absoluta"));
                }
                // libloading::load_with_flags calls LoadLibraryExW for this DLL only.
                // SAFETY: path is absolute and provided by the system, never by a user
                // preference. Only Npcap and System32 may provide dependent DLLs.
                let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
                let lib = unsafe { Library::load_with_flags(path, flags) }.map_err(missing)?;
                // SAFETY: the signatures match the cdecl exports below. Api owns the
                // library, so every pointer remains valid until after its final call.
                Ok(Self {
                    $($name: *unsafe { lib.get::<$signature>(stringify!($name).as_bytes()) }
                        .map_err(missing)?,)+
                    _library: lib,
                })
            }
        }
    };
}

npcap_api! {
    pcap_findalldevs: unsafe extern "C" fn(*mut *mut Device, *mut c_char) -> c_int,
    pcap_freealldevs: unsafe extern "C" fn(*mut Device),
    pcap_open_live: unsafe extern "C" fn(*const c_char, c_int, c_int, c_int, *mut c_char) -> Handle,
    pcap_breakloop: unsafe extern "C" fn(Handle),
    pcap_close: unsafe extern "C" fn(Handle),
    pcap_geterr: unsafe extern "C" fn(Handle) -> *mut c_char,
    pcap_setnonblock: unsafe extern "C" fn(Handle, c_int, *mut c_char) -> c_int,
    pcap_setmintocopy: unsafe extern "C" fn(Handle, c_int) -> c_int,
    pcap_compile: unsafe extern "C" fn(Handle, *mut Program, *const c_char, c_int, u32) -> c_int,
    pcap_setfilter: unsafe extern "C" fn(Handle, *mut Program) -> c_int,
    pcap_freecode: unsafe extern "C" fn(*mut Program),
    pcap_datalink: unsafe extern "C" fn(Handle) -> c_int,
    pcap_next_ex: unsafe extern "C" fn(Handle, *mut *mut Header, *mut *const u8) -> c_int,
}

fn missing(reason: impl std::fmt::Display) -> Error {
    Error::DriverMissing(format!("Npcap (wpcap.dll): {reason}"))
}

fn system_directory() -> Result<PathBuf, Error> {
    let mut buffer = [0u16; 32768];
    // SAFETY: buffer has the given capacity in wide characters.
    let len = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if len == 0 || len >= buffer.len() {
        return Err(missing(std::io::Error::last_os_error()));
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len])))
}

fn api() -> Result<&'static Api, Error> {
    static API: OnceLock<Api> = OnceLock::new();
    if let Some(api) = API.get() {
        return Ok(api);
    }
    // Cache successes only. Installing the driver and retrying does not need a restart.
    static LOADING: Mutex<()> = Mutex::new(());
    let _guard = LOADING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(api) = API.get() {
        return Ok(api);
    }
    let path = system_directory()?.join("Npcap").join("wpcap.dll");
    let loaded = Api::load(&path)?;
    // pcap_init is optional on older Npcap. Request UTF-8 once before any
    // enumeration, preserving support for pre-1.10 local code page strings.
    type Init = unsafe extern "C" fn(u32, *mut c_char) -> c_int;
    const PCAP_CHAR_ENC_UTF_8: u32 = 1;
    // SAFETY: the module is alive, the buffer has PCAP_ERRBUF_SIZE bytes.
    if let Ok(init) = unsafe { loaded._library.get::<Init>(b"pcap_init") } {
        let mut buf = [0; PCAP_ERRBUF_SIZE];
        if unsafe { init(PCAP_CHAR_ENC_UTF_8, buf.as_mut_ptr()) } != 0 {
            return Err(error_buffer(&buf));
        }
    }
    Ok(API.get_or_init(|| loaded))
}

pub(super) fn ensure_available() -> Result<(), Error> {
    api().map(|_| ())
}

fn decode_text(bytes: &[u8]) -> String {
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_owned();
    }
    // Legacy Npcap returns descriptions and errors in the system ANSI code page.
    if let Ok(len) = i32::try_from(bytes.len()) {
        let mut wide = vec![0u16; bytes.len()];
        // SAFETY: both buffers are live and bounded by len, in bytes and u16s respectively.
        let n = unsafe { MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), len) };
        if n > 0 {
            return String::from_utf16_lossy(&wide[..n as usize]);
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn error_buffer(buf: &[c_char; PCAP_ERRBUF_SIZE]) -> Error {
    let bytes = buf.map(|c| c as u8);
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    classify_pcap_error(decode_text(&bytes[..end]))
}

struct Devices(&'static Api, *mut Device);

impl Drop for Devices {
    fn drop(&mut self) {
        if !self.1.is_null() {
            // SAFETY: this guard uniquely owns a successful pcap_findalldevs result.
            unsafe { (self.0.pcap_freealldevs)(self.1) }
        }
    }
}

pub(super) fn list_adapters() -> Result<Vec<NetworkAdapterInfo>, Error> {
    let api = api()?;
    let mut head = null_mut();
    let mut buf = [0; PCAP_ERRBUF_SIZE];
    // SAFETY: both out-parameters are writable for the requested sizes.
    if unsafe { (api.pcap_findalldevs)(&mut head, buf.as_mut_ptr()) } != 0 {
        return Err(error_buffer(&buf));
    }
    let devices = Devices(api, head);
    let mut current = devices.1;
    let mut adapters = Vec::new();
    // SAFETY: the list, NUL-terminated strings and family-specific sockaddr
    // values belong to the devices guard. Copy them all before dropping it.
    unsafe {
        while let Some(dev) = current.as_ref() {
            current = dev.next;
            if dev.name.is_null() {
                continue;
            }
            let id = CStr::from_ptr(dev.name).to_string_lossy().into_owned();
            let description = (!dev.description.is_null()).then(|| {
                decode_text(CStr::from_ptr(dev.description).to_bytes())
            });
            let kind = classify_adapter_kind(&id, description.as_deref());
            let mut addresses = Vec::new();
            let mut item = dev.addresses;
            while let Some(entry) = item.as_ref() {
                item = entry.next;
                let Some(addr) = entry.addr.as_ref() else {
                    continue;
                };
                match addr.sa_family {
                    AF_INET => {
                        let ip = (*entry.addr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr;
                        let ip = Ipv4Addr::from(ip.to_ne_bytes());
                        if !ip.is_unspecified() {
                            addresses.push(ip.to_string());
                        }
                    }
                    AF_INET6 => {
                        let ip =
                            Ipv6Addr::from((*entry.addr.cast::<SOCKADDR_IN6>()).sin6_addr.u.Byte);
                        if !ip.is_unspecified() && !ip.is_loopback() {
                            addresses.push(ip.to_string());
                        }
                    }
                    _ => {}
                }
            }
            adapters.push(NetworkAdapterInfo {
                label: format_adapter_label(&id, description.as_deref(), kind),
                id,
                description,
                kind,
                addresses,
                is_loopback: dev.flags & 1 != 0,
                is_up: dev.flags & 2 != 0,
                is_running: dev.flags & 4 != 0 || dev.flags & 0x30 == 0x10,
                recommended: false,
            });
        }
    }
    Ok(adapters)
}

// pcap_breakloop is the only Npcap operation allowed from the stopping thread.
// The mutex prevents an interrupt racing with a close or a handle being reused.
struct Interrupt(&'static Api, NonNull<c_void>);

// SAFETY: called only under the mutex while the capture owner is still alive.
unsafe impl Send for Interrupt {}

impl Interrupt {
    fn request(&self) {
        // SAFETY: the mutex prevents pcap_close during this thread-safe call.
        unsafe { (self.0.pcap_breakloop)(self.1.as_ptr()) }
    }
}

pub(super) struct Capture {
    interrupt: Arc<Mutex<Option<Interrupt>>>,
    api: &'static Api,
    handle: NonNull<c_void>,
}

// SAFETY: the handle is exclusively owned by one worker. Reads borrow it mutably
// and packet data cannot outlive the borrow or be shared with another worker.
unsafe impl Send for Capture {}

impl Drop for Capture {
    fn drop(&mut self) {
        if let Some(interrupt) = self.interrupt.lock().unwrap_or_else(|e| e.into_inner()).take() {
            interrupt.request();
        }
        // SAFETY: the only owner closes this successfully opened handle exactly once.
        unsafe { (self.api.pcap_close)(self.handle.as_ptr()) }
    }
}

impl Capture {
    pub(super) fn stop_hook(&self) -> super::StopHook {
        let signal = Arc::clone(&self.interrupt);
        Box::new(move || {
            let mut active = signal.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(interrupt) = active.take() {
                interrupt.request();
            }
        })
    }

    pub(super) fn open(id: &str) -> Result<(Self, i32), Error> {
        let api = api()?;
        let device = CString::new(id).map_err(classify_pcap_error)?;
        let filter = CString::new(ALBION_BPF_FILTER).map_err(classify_pcap_error)?;
        let mut buf = [0; PCAP_ERRBUF_SIZE];
        // SAFETY: device and filter remain live C strings, the error buffer has
        // PCAP_ERRBUF_SIZE bytes. The capture guard closes on every error path.
        unsafe {
            let raw = (api.pcap_open_live)(device.as_ptr(), SNAPLEN, 0, 25, buf.as_mut_ptr());
            let handle = NonNull::new(raw).ok_or_else(|| error_buffer(&buf))?;
            let capture = Self {
                api,
                handle,
                interrupt: Arc::new(Mutex::new(Some(Interrupt(api, handle)))),
            };
            if (api.pcap_setnonblock)(raw, 1, buf.as_mut_ptr()) != 0 {
                return Err(error_buffer(&buf));
            }
            if (api.pcap_setmintocopy)(raw, 0) != 0 {
                return Err(capture.error());
            }
            let mut program = Program {
                len: 0,
                instructions: null_mut(),
            };
            if (api.pcap_compile)(raw, &mut program, filter.as_ptr(), 1, u32::MAX) != 0 {
                return Err(capture.error());
            }
            let status = (api.pcap_setfilter)(raw, &mut program);
            (api.pcap_freecode)(&mut program);
            if status != 0 {
                return Err(capture.error());
            }
            let link = (api.pcap_datalink)(raw);
            if link < 0 {
                return Err(capture.error());
            }
            Ok((capture, link))
        }
    }

    fn error(&self) -> Error {
        // SAFETY: geterr returns a handle-owned string valid until the next call.
        let msg = unsafe { (self.api.pcap_geterr)(self.handle.as_ptr()) };
        if msg.is_null() {
            return Error::CaptureFailed("Npcap".into());
        }
        classify_pcap_error(decode_text(unsafe { CStr::from_ptr(msg) }.to_bytes()))
    }

    pub(super) fn next_frame(&mut self) -> Result<Option<Frame<'_>>, Error> {
        let mut header = null_mut();
        let mut data = null();
        // SAFETY: pcap_next_ex supplies both pointers on success, valid until the
        // next read/close. Frame borrows self exclusively for that entire lifetime.
        unsafe {
            match (self.api.pcap_next_ex)(self.handle.as_ptr(), &mut header, &mut data) {
                0 => Ok(None),
                1 => {
                    let Some(header) = header.as_ref() else {
                        return Ok(None);
                    };
                    if data.is_null()
                        || header.captured_len > SNAPLEN as u32
                        || header.captured_len > header.original_len
                    {
                        return Ok(None);
                    }
                    Ok(Some(Frame {
                        seconds: header.seconds.into(),
                        micros: header.micros.into(),
                        data: std::slice::from_raw_parts(data, header.captured_len as usize),
                    }))
                }
                _ => Err(self.error()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_abi_utf8_and_bounded_error_buffer() {
        use std::mem::{offset_of, size_of};
        assert_eq!((size_of::<Header>(), offset_of!(Header, captured_len)), (16, 8));
        if cfg!(target_pointer_width = "64") {
            assert_eq!((size_of::<Program>(), size_of::<Device>(), size_of::<Address>()), (16, 40, 40));
        }
        let name = "Conexión de José · 無線 LAN";
        assert_eq!(decode_text(name.as_bytes()), name);
        let mut bytes = [b'x' as c_char; PCAP_ERRBUF_SIZE];
        assert!(error_buffer(&bytes).to_string().ends_with(&"x".repeat(256)));
        bytes[4] = 0;
        assert!(error_buffer(&bytes).to_string().ends_with("xxxx"));
        assert!(Api::load(Path::new("wpcap.dll")).is_err());
    }

    #[test]
    fn unavailable_driver_or_incomplete_library_returns_a_recoverable_error() {
        let system = system_directory().unwrap();
        assert!(system.is_absolute());
        for path in [
            system.join("Npcap").join("missing-endurance-test.dll"),
            system.join("kernel32.dll"),
        ] {
            assert!(matches!(Api::load(&path), Err(Error::DriverMissing(_))));
        }
        if !system.join("Npcap").join("wpcap.dll").exists() {
            assert!(matches!(list_adapters(), Err(Error::DriverMissing(_))));
            assert!(matches!(
                Capture::open("auto"),
                Err(Error::DriverMissing(_))
            ));
        }
    }
}
