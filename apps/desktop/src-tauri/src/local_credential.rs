// Per-launch values for the local API sidecar (api.rs passes both to it):
//   - launch_token: the desktop credential (LIFER_LAUNCH_TOKEN). Secret. Only the API process and
//     this app know it; the local library's window gets it through local_api_credential (commands.rs)
//     and trades it for an HttpOnly cookie (apps/api/src/auth/localCredential.ts).
//   - launch_id: not secret (LIFER_LAUNCH_ID). The API's GET /health echoes it, so the app can
//     tell its own API apart from a previous launch's still on the port.
use std::sync::OnceLock;

// 64 hex characters. The OS random number generator failing means nothing on this computer can
// make a secret; there's no safe fallback.
fn random_hex() -> String {
    crate::local_inference::random_token().expect("the OS random number generator failed")
}

pub fn launch_token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(random_hex)
}

// The shell's own credential (LIFER_SHELL_TOKEN). Secret, and unlike launch_token never handed to a
// page: the API trusts it for what only the shell can vouch for, like the files picked in its
// Choose files dialog (commands.rs pick_import_files).
pub fn shell_token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(random_hex)
}

// Signs a call to a shell-only API route: the launch token passes requireAuth, the shell token
// requireShell (apps/api/src/plugins/routes.ts).
pub fn as_shell(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request
        .header("x-lifer-client", "1")
        .header("x-lifer-launch-token", launch_token())
        .header("x-lifer-shell-token", shell_token())
}

// Passed to the API as LIFER_LAUNCH_ID; api.rs checks /health's launchId against it to confirm it reached its own API.
pub fn launch_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| random_hex()[..32].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_random_hex_and_stable_for_the_launch() {
        assert_eq!(launch_token().len(), 64);
        assert_eq!(launch_id().len(), 32);
        assert!(launch_token().chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(launch_token(), launch_token());
        assert!(!launch_token().starts_with(launch_id()));
        assert_eq!(shell_token().len(), 64);
        assert_ne!(shell_token(), launch_token());
        assert_ne!(random_hex(), random_hex());
    }

    #[test]
    fn shell_calls_carry_the_shell_token() {
        let request = as_shell(reqwest::Client::new().get("http://127.0.0.1:1/api"))
            .build()
            .unwrap();
        let header = |name| request.headers()[name].to_str().unwrap();
        assert_eq!(header("x-lifer-shell-token"), shell_token());
        assert_eq!(header("x-lifer-launch-token"), launch_token());
    }
}
