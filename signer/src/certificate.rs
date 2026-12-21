// Only back up an existing InstallIPA identity. Do not call the signing
// library's retrieve() here: it can create a key or request a new certificate.
use crate::profiles::{self, Online, Profile};
use crate::{login, receive, send, storage, team_choice};
use isideload::{
    dev::developer_session::{CertificatesApi, TeamsApi},
    sideload::cert_identity::CertificateIdentity,
    util::storage::SideloadingStorage,
};
use rsa::{RsaPrivateKey, pkcs1::EncodeRsaPublicKey, pkcs8::DecodePrivateKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use x509_cert::{
    Certificate,
    der::{Decode, Encode},
};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, &'static str>;

fn existing_key(store: &dyn SideloadingStorage, account: &str) -> Result<RsaPrivateKey> {
    let bytes = Zeroizing::new(
        store
            .retrieve_data(&format!("{account}/key"))
            .map_err(|_| "keyring")?
            .ok_or("missingKey")?,
    );
    RsaPrivateKey::from_pkcs8_der(&bytes).map_err(|_| "keyring")
}

fn matches_key(cert: &Certificate, key: &RsaPrivateKey) -> bool {
    let Ok(public) = key.to_public_key().to_pkcs1_der() else {
        return false;
    };
    cert.tbs_certificate
        .subject_public_key_info
        .subject_public_key
        .as_bytes()
        == Some(public.as_bytes())
}

async fn query(email: &str, request: &Value, key: &RsaPrivateKey) -> Result<(Certificate, Online)> {
    let mut session = login(email, request).await?;
    let teams = session.list_teams().await.map_err(|_| "team")?;
    let team = match teams.as_slice() {
        [] => return Err("team"),
        [only] => only,
        _ => {
            let selected = team_choice(&teams).ok_or("team")?;
            teams.iter().find(|t| t.team_id == selected).ok_or("team")?
        }
    };
    send(json!({"type":"lookup"}));
    let certificate = session
        .list_ios_certs(team)
        .await
        .map_err(|_| "lookup")?
        .into_iter()
        .filter(|c| c.machine_name.as_deref() == Some("InstallIPA"))
        .filter_map(|c| Certificate::from_der(c.cert_content?.as_ref()).ok())
        .filter(|cert| matches_key(cert, key))
        .max_by_key(|c| c.tbs_certificate.validity.not_after.to_unix_duration())
        .ok_or("unmatched")?;
    Ok((
        certificate,
        Online {
            session,
            team: team.clone(),
            apps: None,
        },
    ))
}

fn info(identity: &CertificateIdentity) -> Value {
    let cert = &identity.certificate.tbs_certificate;
    let team = cert
        .subject
        .0
        .iter()
        .flat_map(|rdn| rdn.0.iter())
        .find(|attr| attr.oid.to_string() == "2.5.4.11")
        .and_then(|attr| std::str::from_utf8(attr.value.value()).ok())
        .unwrap_or("—");
    json!({"type":"certificate","team":team,"serial":identity.get_serial_number(),
        "expires":cert.validity.not_after.to_unix_duration().as_secs()})
}

async fn save(
    identity: &CertificateIdentity,
    dest: &Path,
    format: &str,
    password: &str,
    profile: Option<&Profile>,
) -> Result<()> {
    if !dest.is_absolute()
        || !dest
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case(format))
    {
        return Err("exportPath");
    }
    let selected = || -> Result<&Profile> {
        let p = profile.ok_or("profileInvalid")?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "expired")?
            .as_secs();
        let validity = identity.certificate.tbs_certificate.validity;
        if p.expires <= now
            || validity.not_after.to_unix_duration().as_secs() <= now
            || validity.not_before.to_unix_duration().as_secs() > now
        {
            return Err("expired");
        }
        Ok(p)
    };
    let data = match format {
        "cer" => identity.certificate.to_der().map_err(|_| "encode")?,
        "mobileprovision" => return profiles::write_atomic(dest, &selected()?.bytes),
        "p12" | "zip"
            if password.trim().chars().count() >= 8
                && password.len() <= 512
                && !password.contains('\0') =>
        {
            let p12 = identity.as_p12(password).await.map_err(|_| "encode")?;
            if format == "zip" {
                profiles::feather(&p12, &selected()?.bytes).map_err(|_| "encode")?
            } else {
                p12
            }
        }
        _ => return Err("exportPassword"),
    };
    profiles::write_atomic(dest, &data)
}

pub async fn export(mut request: Value) -> Result<()> {
    let email = request["email"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("input")?;
    let account = hex::encode(Sha256::digest(email.as_bytes()));
    let store = storage();
    let key = existing_key(store.as_ref(), &account)?;
    let cache = format!("{account}/last-cert");
    let dir = profiles::cache_dir(&request, &account);
    let mut online = None;
    let certificate = if request["password"].is_string() {
        let (cert, mut remote) = query(email, &request, &key).await?;
        remote.list().await;
        online = Some(remote);
        if let Ok(bytes) = cert.to_der() {
            let _ = store.store_data(&cache, &bytes);
        }
        cert
    } else {
        let der = store
            .retrieve_data(&cache)
            .map_err(|_| "keyring")?
            .ok_or("noCache")?;
        Certificate::from_der(&der).map_err(|_| "noCache")?
    };
    request.take();
    if !matches_key(&certificate, &key) {
        return Err("unmatched");
    }
    let identity = CertificateIdentity {
        machine_id: String::new(),
        machine_name: "InstallIPA".into(),
        private_key: key,
        certificate,
    };
    let mut msg = info(&identity);
    let der = identity.certificate.to_der().map_err(|_| "encode")?;
    let team = msg["team"].as_str().ok_or("unmatched")?.to_owned();
    if online.as_ref().is_some_and(|r| r.team.team_id != team) {
        return Err("unmatched");
    }
    let mut available = dir
        .as_ref()
        .map(|path| profiles::cached(path, &team, &der))
        .unwrap_or_default();
    let mut answer = loop {
        msg["profiles"] = Value::Array(available.iter().map(Profile::summary).collect());
        msg["online"] = json!(online.is_some());
        msg["apps"] = json!(online.as_ref().and_then(|r| r.apps.as_ref()).map(|list| {
            list.iter()
                .map(|a| a.identifier.as_str())
                .collect::<Vec<_>>()
        }));
        send(msg.clone());
        let reply = receive().ok_or("input")?;
        if reply["action"] != "fetch" {
            break reply;
        }
        let remote = online.as_mut().ok_or("appList")?;
        let app = reply["app"].as_str().ok_or("appList")?;
        let create = reply["create"] == true;
        msg["type"] = json!("profiles");
        msg["error"] = Value::Null;
        match remote.fetch(app, create, &der).await {
            Ok(p) => {
                if !dir
                    .as_ref()
                    .is_some_and(|path| profiles::cache(path, &p, &der).is_ok())
                {
                    msg["error"] = json!("cacheFailed");
                }
                available.retain(|old| old.app != p.app);
                available.insert(0, p);
            }
            Err(reason) => msg["error"] = json!(reason),
        }
    };
    let profile = answer["profile"]
        .as_str()
        .and_then(|id| available.iter().find(|p| p.app == id));
    let password = Zeroizing::new(match answer["passphrase"].take() {
        Value::String(s) => s,
        _ => String::new(),
    });
    let path = Path::new(answer["destination"].as_str().ok_or("exportPath")?);
    save(
        &identity,
        path,
        answer["format"].as_str().ok_or("input")?,
        &password,
        profile,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use isideload::util::storage::InMemoryStorage;
    use isideload_p12_keystore::{KeyStore, KeyStoreEntry, Pkcs12ImportPolicy};
    use rsa::pkcs8::EncodePrivateKey;

    #[test]
    fn missing_key_never_creates_a_signing_identity() {
        let store = InMemoryStorage::default();
        assert!(matches!(existing_key(&store, "test"), Err("missingKey")));
        assert!(store.retrieve_data("test/key").unwrap().is_none());
    }

    #[test]
    fn public_certificate_and_password_protected_backup_round_trip() {
        let key = RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap();
        let der = key.to_pkcs8_der().unwrap();
        let pair = rcgen::KeyPair::from_pkcs8_der_and_sign_algo(
            &der.as_bytes().into(),
            &rcgen::PKCS_RSA_SHA256,
        )
        .unwrap();
        let mut params = rcgen::CertificateParams::default();
        params
            .distinguished_name
            .push(rcgen::DnType::OrganizationalUnitName, "DEMO123456");
        let generated = params.self_signed(&pair).unwrap();
        let cert = Certificate::from_der(generated.der()).unwrap();
        let store = InMemoryStorage::default();
        store.store_data("test/key", der.as_bytes()).unwrap();
        assert!(matches_key(&cert, &existing_key(&store, "test").unwrap()));
        assert!(!matches_key(
            &cert,
            &RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap()
        ));
        let id = CertificateIdentity {
            machine_id: String::new(),
            machine_name: "InstallIPA".into(),
            private_key: key,
            certificate: cert,
        };
        assert_eq!(info(&id)["team"], "DEMO123456");
        let folder = tempfile::tempdir().unwrap();
        let public = folder.path().join("demo.cer");
        let archive = folder.path().join("demo.p12");
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            assert!(
                save(&id, &public, "p12", "sample-pass", None)
                    .await
                    .is_err()
            );
            assert!(save(&id, &archive, "p12", "", None).await.is_err());
            assert!(!archive.exists() && !public.exists());
            save(&id, &public, "cer", "", None).await.unwrap();
            save(&id, &archive, "p12", "sample-pass", None)
                .await
                .unwrap();
        });
        let bytes = std::fs::read(&archive).unwrap();
        assert_eq!(std::fs::read(&public).unwrap(), generated.der().as_ref());
        assert!(KeyStore::from_pkcs12(&bytes, "wrong", Pkcs12ImportPolicy::Strict).is_err());
        let restored =
            KeyStore::from_pkcs12(&bytes, "sample-pass", Pkcs12ImportPolicy::Strict).unwrap();
        let (_, KeyStoreEntry::PrivateKeyChain(chain)) = restored.entries().next().unwrap() else {
            panic!("missing identity")
        };
        assert_eq!(chain.certs()[0].as_der(), generated.der().as_ref());
        assert!(chain.key().as_der() == der.as_bytes());
        // Both export paths preserve the exact profile. Only the ZIP has a P12.
        use std::io::Read;
        let profile_bytes = profiles::tests::fixture(generated.der(), "*", vec!["device"], true);
        let mut profile =
            Profile::read(profile_bytes.clone(), "DEMO123456", generated.der()).unwrap();
        let kit = folder.path().join("Feather.zip");
        let standalone = folder.path().join("InstallIPA.mobileprovision");
        rt.block_on(async {
            assert!(save(&id, &kit, "zip", "sample-pass", None).await.is_err());
            save(&id, &kit, "zip", "sample-pass", Some(&profile))
                .await
                .unwrap();
            save(&id, &standalone, "mobileprovision", "", Some(&profile))
                .await
                .unwrap();
            profile.expires = 1;
            assert_eq!(
                save(&id, &standalone, "mobileprovision", "", Some(&profile)).await,
                Err("expired")
            );
        });
        assert_eq!(std::fs::read(standalone).unwrap(), profile_bytes);
        let mut zip = zip::ZipArchive::new(std::fs::File::open(kit).unwrap()).unwrap();
        assert_eq!(zip.len(), 2);
        let mut original = Vec::new();
        zip.by_name("InstallIPA.mobileprovision")
            .unwrap()
            .read_to_end(&mut original)
            .unwrap();
        assert_eq!(original, profile_bytes);
        let mut encrypted = Vec::new();
        zip.by_name("InstallIPA.p12")
            .unwrap()
            .read_to_end(&mut encrypted)
            .unwrap();
        let recovered =
            KeyStore::from_pkcs12(&encrypted, "sample-pass", Pkcs12ImportPolicy::Strict).unwrap();
        let (_, KeyStoreEntry::PrivateKeyChain(entry)) = recovered.entries().next().unwrap() else {
            panic!("missing identity")
        };
        assert!(entry.key().as_der() == der.as_bytes());
        assert_eq!(entry.certs()[0].as_der(), generated.der().as_ref());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(archive).unwrap().permissions().mode() & 0o077,
                0
            );
        }
    }
}
