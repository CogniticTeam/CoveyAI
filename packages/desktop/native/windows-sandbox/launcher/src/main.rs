//! Covey's way into the Windows sandbox of the Codex CLI (OpenAI, Apache License 2.0; see ../../README.md for what is changed).
//!
//!   covey-sandbox status <home>      prints {"ready":true|false}
//!   covey-sandbox setup <home>       once, with the administrator prompt; prints {"ok":true} or {"ok":false,"code":…,"message":…}
//!   covey-sandbox run <policy.json> -- <program> <arguments…>
//!   covey-sandbox uninstall          as administrator: removes the accounts, firewall rules and filters
//!
//! `home` is Covey's folder for the sandbox. The policy is read once, before the program starts.
#[cfg(windows)]
mod win {
    use anyhow::{Context, Result, bail};
    use codex_protocol::config_types::{WindowsSandboxLevel, WindowsSandboxProxySettingsMode};
    use codex_protocol::models::{ManagedFileSystemPermissions, PermissionProfile};
    use codex_protocol::permissions::{FileSystemAccessMode, FileSystemPath, FileSystemSandboxEntry, FileSystemSpecialPath, NetworkSandboxPolicy};
    use codex_utils_absolute_path::AbsolutePathBuf;
    use codex_windows_sandbox as sandbox;
    use serde::Deserialize;
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Policy {
        home: PathBuf,
        cwd: PathBuf,
        /// Folders the program may change. Everything else is read-only at most.
        writable: Vec<PathBuf>,
        /// The only places of the person that can be read, besides Windows and installed programs.
        readable: Vec<PathBuf>,
        denied_read: Vec<PathBuf>,
        denied_write: Vec<PathBuf>,
        /// Letters and digits that stand for `denied_write`: see prepare.mjs.
        scope: String,
        /// Covey touches this file every few seconds. Once that stops, Covey is gone, and the program ends too.
        alive: Option<PathBuf>,
        network: bool,
        env: HashMap<String, String>,
    }

    fn absolute(paths: &[PathBuf]) -> Result<Vec<AbsolutePathBuf>> {
        paths.iter().map(|path| AbsolutePathBuf::from_absolute_path(path).with_context(|| format!("not an absolute path: {}", path.display()))).collect()
    }

    /// Reading is granted by `readable` below. Codex asks for the root here because its own rule is "read everything but a few folders".
    fn profile(writable: &[AbsolutePathBuf], network: bool) -> PermissionProfile {
        let mut entries = vec![FileSystemSandboxEntry::new(FileSystemPath::Special { value: FileSystemSpecialPath::Root }, FileSystemAccessMode::Read)];
        entries.extend(writable.iter().map(|path| FileSystemSandboxEntry::new(FileSystemPath::from(path.clone()), FileSystemAccessMode::Write)));
        PermissionProfile::Managed {
            file_system: ManagedFileSystemPermissions::Restricted { entries, glob_scan_max_depth: None },
            network: if network { NetworkSandboxPolicy::Enabled } else { NetworkSandboxPolicy::Restricted },
        }
    }

    /// Programs look at every folder above the one they work in, and PowerShell starts in C:\ when it may not. Codex lets them read nearly
    /// all of the person's files, so it never meets this. Here the accounts may see that such a folder is there: not what is in it, and
    /// nothing below it. Only folders of the person's own are touched; the others are open to every account anyway.
    fn show_parents(policy: &Policy) -> Result<()> {
        const READ_ATTRIBUTES: u32 = 0x80;
        const SYNCHRONIZE: u32 = 0x0010_0000;
        let Some(profile) = std::env::var_os("USERPROFILE").map(|path| sandbox::canonicalize_path(Path::new(&path))) else { return Ok(()) };
        let mut group = sandbox::resolve_sid(sandbox::SANDBOX_USERS_GROUP)?;
        let mut parents = std::collections::BTreeSet::new();
        for path in policy.writable.iter().chain(&policy.readable).chain([&policy.cwd]) {
            let mut parent = path.parent();
            while let Some(folder) = parent {
                if !starts_with(folder, &profile) { break; }
                parents.insert(folder.to_path_buf());
                parent = folder.parent();
            }
        }
        for folder in parents {
            // SAFETY: the group's id lives until the end of this function, and the folder is only named.
            if let Err(error) = unsafe { sandbox::ensure_allow_mask_aces_with_inheritance(&folder, &[group.as_mut_ptr().cast()], READ_ATTRIBUTES | SYNCHRONIZE, 0) } {
                eprintln!("covey-sandbox: {} stays out of sight: {error:#}", folder.display());
            }
        }
        Ok(())
    }
    /// Windows compares paths without case.
    fn starts_with(path: &Path, root: &Path) -> bool {
        Path::new(&path.as_os_str().to_ascii_lowercase()).starts_with(root.as_os_str().to_ascii_lowercase())
    }

    fn setup(home: &Path) -> Result<()> {
        std::fs::create_dir_all(home)?;
        let permissions = sandbox::ResolvedWindowsSandboxPermissions::try_from_permission_profile_for_workspace_roots(&profile(&[], false), &[])?;
        sandbox::run_elevated_setup(sandbox::SandboxSetupRequest { permissions: &permissions, command_cwd: home, env_map: &HashMap::new(), codex_home: home, proxy_enforced: false })
    }

    fn read(policy: &Path) -> Result<Policy> {
        let policy: Policy = serde_json::from_slice(&std::fs::read(policy).context("read the policy")?).context("the policy is not valid")?;
        if !policy.scope.chars().all(|letter| letter.is_ascii_alphanumeric()) { bail!("not a scope"); }
        // SAFETY: nothing else runs in this process yet.
        unsafe { std::env::set_var("COVEY_SANDBOX_SCOPE", format!("_{}", policy.scope)) };
        if let Some(alive) = policy.alive.clone() { std::thread::spawn(move || end_without(&alive)); }
        Ok(policy)
    }
    /// The program's own process sees this one end and ends everything the program started.
    fn end_without(alive: &Path) {
        let touched = || std::fs::metadata(alive).and_then(|file| file.modified()).ok();
        let (mut last, mut same) = (touched(), 0);
        while same < 8 {
            std::thread::sleep(std::time::Duration::from_secs(5));
            let now = touched();
            if now == last { same += 1 } else { same = 0; last = now }
        }
        std::process::exit(125);
    }

    async fn run(policy: Policy, command: Vec<String>) -> Result<i32> {
        if command.is_empty() { bail!("no program to run"); }
        // Without the accounts there is no protection. Setup asks the person and never happens on the way to a command.
        if !sandbox::sandbox_setup_is_complete(&policy.home) { bail!("the sandbox is not set up"); }
        show_parents(&policy)?;
        let writable = absolute(&policy.writable)?;
        // Codex keeps .git from being changed unless a rule names it. Here `denied_write` alone decides: a commit is not in it.
        let mut changeable = writable.clone();
        changeable.extend(writable.iter().map(|root| root.join(".git")).filter(|git| git.as_path().exists() && !policy.denied_write.iter().any(|path| starts_with(git.as_path(), path))));
        let spawned = sandbox::spawn_windows_sandbox_session_for_level(sandbox::WindowsSandboxSessionRequest {
            permission_profile: &profile(&changeable, policy.network),
            workspace_roots: &writable,
            codex_home: &policy.home,
            command,
            cwd: &policy.cwd,
            env_map: policy.env,
            windows_sandbox_level: WindowsSandboxLevel::Elevated,
            proxy_enforced: false,
            network_proxy_restricting_sid: None,
            proxy_settings_mode: WindowsSandboxProxySettingsMode::Reconcile,
            timeout_ms: None,
            read_roots_override: Some(&policy.readable),
            read_roots_include_platform_defaults: true,
            write_roots_override: Some(&policy.writable),
            deny_read_paths_override: &absolute(&policy.denied_read)?,
            deny_write_paths_override: &absolute(&policy.denied_write)?,
            tty: false,
            stdin_open: true,
        }).await?;
        Ok(sandbox::forward_sandbox_session_stdio(spawned).await)
    }

    pub fn main() -> i32 {
        let mut args = std::env::args().skip(1);
        let result = match (args.next().as_deref(), args.next()) {
            (Some("status"), Some(home)) => { println!("{}", serde_json::json!({ "ready": sandbox::sandbox_setup_is_complete(Path::new(&home)) })); Ok(0) }
            (Some("setup"), Some(home)) => match setup(Path::new(&home)) {
                Ok(()) => { println!("{}", serde_json::json!({ "ok": true })); Ok(0) }
                Err(error) => {
                    let code = sandbox::extract_setup_failure(&error).map(|failure| failure.code.as_str().to_string());
                    println!("{}", serde_json::json!({ "ok": false, "code": code, "message": format!("{error:#}") })); Ok(1)
                }
            },
            (Some("run"), Some(policy)) => {
                let command = args.skip_while(|arg| arg != "--").skip(1).collect();
                read(Path::new(&policy)).and_then(|policy| {
                    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
                    let result = runtime.block_on(run(policy, command));
                    // A runtime that is put away waits for the thread that reads our input, which may never end.
                    std::mem::forget(runtime);
                    result
                })
            }
            (Some("uninstall"), None) => sandbox::clean_up_legacy_windows_sandbox().map(|()| 0),
            _ => Err(anyhow::anyhow!("usage: status <home> | setup <home> | run <policy.json> -- <program> … | uninstall")),
        };
        // A mark of its own, so that Covey can tell "never started" from a program that failed.
        result.unwrap_or_else(|error| { eprintln!("covey-sandbox: {error:#}"); 125 })
    }
}

#[cfg(windows)]
fn main() { std::process::exit(win::main()) }
#[cfg(not(windows))]
fn main() { eprintln!("Windows only"); std::process::exit(1) }
