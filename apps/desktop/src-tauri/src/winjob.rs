//! Windows: the Node sidecars (API, migrations, matching) and whatever they start (ffmpeg,
//! exiftool) belong to one job that ends with the shell. TerminateProcess on Node leaves its
//! children running, and a running .exe blocks the installer from replacing it; KILL_ON_JOB_CLOSE
//! ends the whole tree when the shell exits, even on a force-quit. The embedded PostgreSQL stays
//! out: the shell starts it through pg_ctl, not through a sidecar, and stops it cleanly itself.
//! Elsewhere these do nothing: the sidecars watch the shell through their stdin.

#[cfg(windows)]
mod imp {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    struct Job(HANDLE);
    // SAFETY: the handle is only passed to thread-safe Win32 calls.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    // Never closed on purpose: the OS closes it when the shell exits, which ends the job.
    static JOB: OnceLock<Option<Job>> = OnceLock::new();

    pub(super) fn job() -> Option<HANDLE> {
        JOB.get_or_init(|| {
            // SAFETY: plain Win32 calls on a fresh job handle.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let set = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const core::ffi::c_void,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if set == 0 {
                    CloseHandle(handle);
                    return None;
                }
                Some(Job(handle))
            }
        })
        .as_ref()
        .map(|j| j.0)
    }

    pub fn adopt(pid: u32) {
        let Some(job) = job() else {
            eprintln!("[winjob] couldn't create the job object");
            return;
        };
        // SAFETY: the process handle is opened, used once and closed here.
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                eprintln!("[winjob] couldn't open process {pid}");
                return;
            }
            if AssignProcessToJobObject(job, process) == 0 {
                eprintln!("[winjob] couldn't add process {pid} to the job");
            }
            CloseHandle(process);
        }
    }

    pub fn end_all() {
        if let Some(job) = job() {
            // SAFETY: a live job handle from job().
            unsafe { TerminateJobObject(job, 1) };
        }
    }
}

/// Puts a just-started sidecar into the job (Windows only).
pub fn adopt(pid: u32) {
    #[cfg(windows)]
    imp::adopt(pid);
    #[cfg(not(windows))]
    let _ = pid;
}

/// Ends every process in the job: the sidecars and whatever they started (Windows only).
pub fn end_all() {
    #[cfg(windows)]
    imp::end_all();
}

#[cfg(all(test, windows))]
mod tests {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;

    #[test]
    fn an_adopted_process_is_in_the_job_and_ends_with_it() {
        let mut child = std::process::Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        super::adopt(child.id());
        let mut in_job = 0;
        // SAFETY: both handles are live for the call.
        unsafe {
            IsProcessInJob(
                child.as_raw_handle() as _,
                super::imp::job().unwrap(),
                &mut in_job,
            )
        };
        assert_ne!(in_job, 0);
        super::end_all();
        assert_eq!(child.wait().unwrap().code(), Some(1));
    }
}
