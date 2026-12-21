// Profiles contain registered device IDs. Keep the original CMS bytes local,
// and accept only development profiles bound to the selected certificate.
use apple_codesign_quick::ProvisioningProfile;
use isideload::dev::developer_session::{AppId, AppIdsApi, DeveloperSession, DeveloperTeam};
use plist::Value as Plist;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zip::{ZipWriter, write::SimpleFileOptions};

type Result<T> = std::result::Result<T, &'static str>;
const LIMIT: u64 = 4 * 1024 * 1024;

pub struct Profile {
    pub bytes: Vec<u8>,
    pub app: String,
    pub expires: u64,
    pub devices: Vec<String>,
}

impl Profile {
    pub fn read(bytes: Vec<u8>, team: &str, certificate: &[u8]) -> Result<Self> {
        let parsed = ProvisioningProfile::parse(&bytes).map_err(|_| "profileInvalid")?;
        if parsed.team_id() != team {
            return Err("profileMismatch");
        }
        let plist = parsed.plist();
        let found = plist
            .get("DeveloperCertificates")
            .and_then(Plist::as_array)
            .is_some_and(|items| items.iter().any(|item| item.as_data() == Some(certificate)));
        if !found {
            return Err("profileMismatch");
        }
        let entitlements = parsed.entitlements();
        if entitlements
            .get("get-task-allow")
            .and_then(Plist::as_boolean)
            != Some(true)
        {
            return Err("notDevelopment");
        }
        let app = entitlements
            .get("application-identifier")
            .and_then(Plist::as_string)
            .and_then(|v| v.split_once('.'))
            .map(|(_, id)| id)
            .filter(|id| !id.is_empty())
            .ok_or("profileInvalid")?;
        let devices: Vec<_> = plist
            .get("ProvisionedDevices")
            .and_then(Plist::as_array)
            .ok_or("profileDevices")?
            .iter()
            .filter_map(Plist::as_string)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if devices.is_empty() {
            return Err("profileDevices");
        }
        let expires = SystemTime::from(
            plist
                .get("ExpirationDate")
                .and_then(Plist::as_date)
                .ok_or("profileInvalid")?,
        )
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "profileInvalid")?
        .as_secs();
        Ok(Self {
            bytes,
            app: app.to_owned(),
            expires,
            devices,
        })
    }

    pub fn summary(&self) -> Value {
        json!({"app":self.app,"expires":self.expires,"devices":self.devices})
    }
}

pub fn cache_dir(request: &Value, account: &str) -> Option<PathBuf> {
    let dir = Path::new(request["profilesDir"].as_str()?);
    dir.is_absolute().then(|| dir.join(account))
}

pub fn write_atomic(dest: &Path, data: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dest.parent().ok_or("exportPath")?)
        .map_err(|_| "exportPath")?;
    file.write_all(data)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| "exportPath")?;
    file.persist(dest).map_err(|_| "exportPath")?;
    Ok(())
}

pub fn cache(dir: &Path, profile: &Profile, certificate: &[u8]) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .recursive(true)
        .create(dir)
        .map_err(|_| "exportPath")?;
    let digest = hex::encode(
        Sha256::new()
            .chain_update(certificate)
            .chain_update(profile.app.as_bytes())
            .finalize(),
    );
    write_atomic(
        &dir.join(format!("{digest}.mobileprovision")),
        &profile.bytes,
    )
}

pub fn cached(dir: &Path, team: &str, certificate: &[u8]) -> Vec<Profile> {
    let mut results: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !entry.file_type().ok()?.is_file()
                || path.extension()? != "mobileprovision"
                || entry.metadata().ok()?.len() > LIMIT
            {
                return None;
            }
            let p = Profile::read(fs::read(&path).ok()?, team, certificate).ok()?;
            Some((entry.metadata().ok()?.modified().ok()?, p))
        })
        .collect();
    results.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
    results.into_iter().map(|(_, p)| p).collect()
}

pub struct Online {
    pub session: DeveloperSession,
    pub team: DeveloperTeam,
    pub apps: Option<Vec<AppId>>,
}

impl Online {
    pub async fn list(&mut self) {
        self.apps = self
            .session
            .list_app_ids(&self.team, None)
            .await
            .ok()
            .map(|list| list.app_ids);
    }

    pub async fn fetch(&mut self, id: &str, create: bool, certificate: &[u8]) -> Result<Profile> {
        let apps = self.apps.as_mut().ok_or("appList")?;
        if !apps.iter().any(|a| a.identifier == id) {
            // The desktop confirms the only registration supported by this route.
            if !create || id != "*" {
                return Err("appList");
            }
            let app = self
                .session
                .add_app_id(&self.team, "InstallIPA Wildcard", "*", None)
                .await
                .map_err(|_| "wildcard")?;
            apps.push(app);
        }
        let app = apps.iter().find(|a| a.identifier == id).ok_or("appList")?;
        let downloaded = self
            .session
            .download_team_provisioning_profile(&self.team, app, None)
            .await
            .map_err(|_| "profileDownload")?;
        let p = Profile::read(
            downloaded.encoded_profile.as_ref().to_vec(),
            &self.team.team_id,
            certificate,
        )?;
        if p.app != id {
            return Err("profileMismatch");
        }
        Ok(p)
    }
}

pub fn feather(p12: &[u8], profile: &[u8]) -> zip::result::ZipResult<Vec<u8>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .unix_permissions(0o600);
    writer.start_file("InstallIPA.p12", options)?;
    writer.write_all(p12)?;
    writer.start_file("InstallIPA.mobileprovision", options)?;
    writer.write_all(profile)?;
    Ok(writer.finish()?.into_inner())
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use cms::{
        content_info::{CmsVersion, ContentInfo},
        signed_data::{EncapsulatedContentInfo, SignedData, SignerInfos},
    };
    use const_oid::db::rfc5911::{ID_DATA, ID_SIGNED_DATA};
    use x509_cert::der::{Any, Encode, Tag};

    // Synthetic CMS container for testing plist parsing, no Apple material.
    pub fn fixture(certificate: &[u8], app: &str, devices: Vec<&str>, dev: bool) -> Vec<u8> {
        let mut entitlements = plist::Dictionary::new();
        entitlements.insert(
            "application-identifier".into(),
            Plist::String(format!("PREFIX.{app}")),
        );
        entitlements.insert("get-task-allow".into(), Plist::Boolean(dev));
        let mut payload = plist::Dictionary::new();
        payload.insert(
            "TeamIdentifier".into(),
            Plist::Array(vec!["DEMO123456".into()]),
        );
        payload.insert(
            "ProvisionedDevices".into(),
            Plist::Array(devices.into_iter().map(Plist::from).collect()),
        );
        payload.insert(
            "DeveloperCertificates".into(),
            Plist::Array(vec![Plist::Data(certificate.to_vec())]),
        );
        payload.insert("Entitlements".into(), Plist::Dictionary(entitlements));
        payload.insert(
            "ExpirationDate".into(),
            Plist::Date(plist::Date::from_xml_format("2099-07-11T00:00:00Z").unwrap()),
        );
        let mut xml = vec![];
        Plist::Dictionary(payload).to_writer_xml(&mut xml).unwrap();
        let sd = SignedData {
            version: CmsVersion::V1,
            digest_algorithms: Default::default(),
            certificates: None,
            crls: None,
            encap_content_info: EncapsulatedContentInfo {
                econtent_type: ID_DATA,
                econtent: Some(Any::new(Tag::OctetString, xml).unwrap()),
            },
            signer_infos: SignerInfos(Default::default()),
        };
        ContentInfo {
            content_type: ID_SIGNED_DATA,
            content: Any::encode_from(&sd).unwrap(),
        }
        .to_der()
        .unwrap()
    }

    #[test]
    fn filter_and_replace_cached_profiles() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("account");
        for app in ["com.example.demo", "com.example.*", "*", "*"] {
            let bytes = fixture(b"cert", app, vec!["test-device", "tablet"], true);
            let p = Profile::read(bytes.clone(), "DEMO123456", b"cert").unwrap();
            assert_eq!(p.summary()["devices"][1], "tablet");
            assert_eq!(p.app, app);
            assert_eq!(p.bytes, bytes);
            cache(&dir, &p, b"cert").unwrap();
        }
        assert_eq!(cached(&dir, "DEMO123456", b"cert").len(), 3);
        assert!(cached(&dir, "DEMO123456", b"different").is_empty());
        assert!(cached(&dir, "WRONG", b"cert").is_empty());
    }

    #[test]
    fn reject_missing_devices_distribution_and_corrupt_data() {
        for (bytes, error) in [
            (fixture(b"cert", "*", vec![], true), "profileDevices"),
            (
                fixture(b"cert", "*", vec!["test-device"], false),
                "notDevelopment",
            ),
            (vec![0, 1, 2], "profileInvalid"),
        ] {
            assert_eq!(
                Profile::read(bytes, "DEMO123456", b"cert").err(),
                Some(error)
            );
        }
    }
}
