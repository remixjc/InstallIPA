// One invocation per signing request. stdin/stdout are private pipes to Electron.
// Never include raw library errors, account data or authentication tokens in output.
mod auth;
mod certificate;
mod profiles;
use isideload::{
    anisette::remote_v3::RemoteV3AnisetteProvider,
    auth::apple_account::AppleAccount,
    dev::{developer_session::DeveloperSession, devices::DevicesApi, teams::DeveloperTeam},
    sideload::{
        SideloaderBuilder, TeamSelection,
        application::Application,
        builder::{ExtensionsBehavior, ExtensionsBehaviorSelection, MaxCertsBehavior},
    },
    util::{
        callbacks::{ExtensionsBehaviorCallbackBox, MaxCertsCallbackBox},
        keyring_storage::KeyringStorage,
        storage::SideloadingStorage,
    },
};
use serde_json::{Value, json};
use std::{
    io::{self, Write},
    path::PathBuf,
};

fn send(msg: Value) {
    println!("{msg}");
    let _ = io::stdout().flush();
}

fn receive() -> Option<Value> {
    let mut line = String::new();
    io::stdin().read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

fn team_choice(teams: &Vec<DeveloperTeam>) -> Option<String> {
    let choices: Vec<_> = teams
        .iter()
        .map(|team| json!({"id":team.team_id,"name":team.name}))
        .collect();
    send(json!({"type":"team","choices":choices}));
    let selected = receive()?;
    teams
        .iter()
        .find(|t| Some(t.team_id.as_str()) == selected["team"].as_str())
        .map(|t| t.team_id.clone())
}

fn storage() -> Box<KeyringStorage> {
    Box::new(KeyringStorage::new("io.github.remixjc.installipa".into()))
}

// Bundle metadata comes from the archive. No executable may point outside it.
fn check_paths(dir: &std::path::Path) -> Option<()> {
    for entry in std::fs::read_dir(dir).ok()? {
        let path = entry.ok()?.path();
        if path.is_symlink() {
            return None;
        }
        if path.is_dir() {
            check_paths(&path)?;
        } else if path
            .file_name()?
            .to_str()?
            .eq_ignore_ascii_case("Info.plist")
        {
            let info = plist::Value::from_file(&path).ok()?;
            if let Some(name) = info.as_dictionary()?.get("CFBundleExecutable") {
                let name = name.as_string()?;
                if name.is_empty() || name.contains(['/', '\\', ':']) || name == "." || name == ".."
                {
                    return None;
                }
            }
        }
    }
    Some(())
}

async fn login(email: &str, request: &Value) -> Result<DeveloperSession, &'static str> {
    let provider = RemoteV3AnisetteProvider::new("https://ani.iloader.app", storage(), "2".into())
        .map_err(|_| "network")?;
    send(json!({"type":"login"}));
    let mut account = AppleAccount::builder(email)
        .anisette_provider(provider)
        .err_429_retries(Some(0))
        .login(
            request["password"].as_str().ok_or("input")?,
            async |params| {
                auth::challenge(params, |prompt| {
                    send(prompt);
                    receive().unwrap_or_default()
                })
            },
        )
        .await
        .map_err(auth::login_error)?;

    send(json!({"type":"prepare"}));
    DeveloperSession::from_account(&mut account)
        .await
        .map_err(|_| "developer")
}

async fn sign() -> Result<(), &'static str> {
    let mut request = receive().ok_or("input")?;
    if request["operation"] == "export" {
        return certificate::export(request).await;
    }
    let path = PathBuf::from(request["path"].as_str().ok_or("input")?);
    let email = request["email"].as_str().ok_or("input")?.to_owned();
    let udid = request["udid"].as_str().ok_or("input")?.to_owned();
    if !path.is_dir() || path.extension().and_then(|s| s.to_str()) != Some("app") {
        return Err("bundle");
    }
    check_paths(&path).ok_or("bundle")?;
    let app = Application::new(path.clone()).map_err(|_| "bundle")?;
    // Do not allow library-specific certificate or pairing-file injection.
    if app.get_special_app().is_some() {
        return Err("special");
    }
    app.main_bundle_id().map_err(|_| "bundle")?;
    app.main_app_name().map_err(|_| "bundle")?;
    drop(app);
    use sha2::{Digest, Sha256};
    let account = hex::encode(Sha256::digest(email.as_bytes()));
    let cache_dir = profiles::cache_dir(&request, &account);
    let session = login(&email, &request).await?;
    request.take();
    let mut loader = SideloaderBuilder::<MaxCertsCallbackBox, ExtensionsBehaviorCallbackBox>::new(
        session, email,
    )
    .team_selection(TeamSelection::PromptAlways(team_choice))
    .max_certs_behavior(MaxCertsBehavior::Error)
    .extensions_behavior(ExtensionsBehaviorSelection::Fixed(
        ExtensionsBehavior::RegisterAll,
    ))
    .storage(storage())
    .machine_name("InstallIPA".to_owned())
    .build();
    let team = loader.get_team().await.map_err(|_| "team")?;
    send(json!({"type":"register"}));
    loader
        .get_dev_session()
        .ensure_device_registered(&team, "InstallIPA", &udid, None)
        .await
        .map_err(|_| "device")?;
    send(json!({"type":"sign"}));
    let team_id = team.team_id.clone();
    let (signed_path, _) = loader
        .sign_app(
            path,
            Some(team),
            false,
            None::<fn(f32) -> std::future::Ready<()>>,
            None,
            None,
        )
        .await
        .map_err(|e| {
            let text = e.to_string().to_lowercase();
            if text.contains("keyring") || text.contains("keychain") {
                "keyring"
            } else if text.contains("certificat") {
                "certificate"
            } else {
                "sign"
            }
        })?;
    // Cache only the main profile written by the signer, never an input IPA's profile.
    if let Some(dir) = cache_dir
        && let Ok(Some(der)) = storage().retrieve_data(&format!("{account}/last-cert"))
        && let Ok(bytes) = std::fs::read(signed_path.join("embedded.mobileprovision"))
        && let Ok(profile) = profiles::Profile::read(bytes, &team_id, &der)
    {
        let _ = profiles::cache(&dir, &profile, &der);
    }
    Ok(())
}

fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    if rustls::crypto::ring::default_provider()
        .install_default()
        .is_err()
        || isideload::init().is_err()
    {
        std::process::exit(1);
    }
    let runtime = tokio::runtime::Runtime::new().expect("runtime");
    match runtime.block_on(sign()) {
        Ok(()) => send(json!({"type":"done"})),
        Err(reason) => {
            send(json!({"type":"error","reason":reason}));
            std::process::exit(1);
        }
    }
}
