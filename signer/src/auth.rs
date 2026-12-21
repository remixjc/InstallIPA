use isideload::{
    SideloadError,
    auth::apple_account::{TwoFactorCallbackParams as Params, TwoFactorCallbackResponse as Answer},
};
use rootcause::prelude::*;
use serde_json::{Value, json};

// The callback may include phone numbers and unfiltered server messages.
// Limit the IPC payload to option IDs, the last two digits and UI flags.
pub fn challenge(params: Params, ask: impl FnOnce(Value) -> Value) -> Result<Answer, Report> {
    let retry = params.last_error.is_some();
    if params.unknown {
        let mut choices = vec![json!({"id":"device","name":"受信任设备"})];
        for number in &params.numbers {
            let suffix = &number.last_two_digits;
            let label = if suffix.len() == 2 && suffix.bytes().all(|b| b.is_ascii_digit()) {
                format!("短信 · 尾号 {suffix}")
            } else {
                "短信".to_owned()
            };
            choices.push(json!({"id":format!("sms:{}",number.id),"name":label}));
        }
        if params.numbers.is_empty() && !retry {
            choices.push(json!({"id":"sms:1","name":"短信 · 默认号码"}));
        }
        let reply = ask(json!({"type":"method","choices":choices,"retry":retry}));
        let selected = reply["method"].as_str().unwrap_or_default();
        if selected == "device" {
            return Ok(Answer::SendToDevices);
        }
        if choices.iter().any(|c| c["id"] == selected)
            && let Some(id) = selected.strip_prefix("sms:").and_then(|s| s.parse().ok())
        {
            return Ok(Answer::SendSms(id));
        }
        bail!("Invalid verification method");
    }
    let reply = ask(json!({"type":"code","sms":params.sms,"retry":retry}));
    if let Some(code) = reply["code"]
        .as_str()
        .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_digit()))
    {
        return Ok(Answer::SubmitCode(code.to_owned()));
    }
    bail!("Invalid verification input");
}

// Never forward raw errors, headers, URLs, or response bodies to Electron.
pub fn login_error(error: Report) -> &'static str {
    let mut reason = "login";
    for cause in error.iter_reports() {
        if let Some(err) = cause.downcast_current_context::<reqwest::Error>() {
            match err.status().map(|s| s.as_u16()) {
                Some(429) => return "limited",
                Some(500..=599) => return "unavailable",
                _ if err.is_timeout() || err.is_connect() => return "network",
                _ => {}
            }
        }
        if let Some(SideloadError::AuthWithMessage(-21669, _)) =
            cause.downcast_current_context::<SideloadError>()
        {
            return "invalidCode";
        }
        let context = cause.format_current_context_unhooked().to_string();
        let text = context.to_ascii_lowercase();
        if text.starts_with("repeated 2fa after verification") {
            return "repeated";
        }
        if text.starts_with("received 429 ") || text.contains("http status 429") {
            return "limited";
        }
        if text.contains("keyring") || text.contains("keychain") {
            return "keyring";
        }
        if text.contains("anisette") {
            reason = "anisette"
        } else if text.starts_with("additional authentication required") {
            return "extraStep";
        } else if text.starts_with("failed to login again") {
            reason = "afterCode"
        } else if text.starts_with("failed to complete sms 2fa") {
            reason = "smsSend"
        } else if text.starts_with("failed to complete trusted device 2fa") {
            reason = "deviceSend"
        } else if text.starts_with("failed to verify trusted device 2fa") {
            reason = "verify"
        } else if text.starts_with("couldn't login after") {
            reason = "attempts"
        }
    }
    reason
}

#[cfg(test)]
mod tests {
    use super::*;
    use isideload::auth::apple_account::{LoginState, TrustedNumber};

    fn params() -> Params {
        Params {
            unknown: true,
            sms: false,
            selected_number_id: None,
            last_error: None,
            numbers: vec![TrustedNumber {
                id: 7,
                last_two_digits: "86".into(),
                number_with_dial_code: "private-number".into(),
                push_mode: "sms".into(),
            }],
        }
    }

    #[test]
    fn select_only_offered_methods_without_revealing_numbers() {
        let reply = challenge(params(), |msg| {
            assert_eq!(
                msg["choices"],
                json!([{"id":"device","name":"受信任设备"},{"id":"sms:7","name":"短信 · 尾号 86"}])
            );
            assert!(!msg.to_string().contains("private-number"));
            json!({"method":"sms:7"})
        })
        .unwrap();
        assert!(matches!(reply, Answer::SendSms(7)));
        assert!(matches!(
            challenge(params(), |_| json!({"method":"device"})),
            Ok(Answer::SendToDevices)
        ));
        assert!(challenge(params(), |_| json!({"method":"sms:1"})).is_err());
    }

    #[test]
    fn failed_default_number_does_not_prompt_for_it_again() {
        let mut p = params();
        p.numbers.clear();
        assert!(matches!(
            challenge(p.clone(), |_| json!({"method":"sms:1"})),
            Ok(Answer::SendSms(1))
        ));
        p.last_error = Some("private-error".into());
        assert!(
            challenge(p, |msg| {
                assert_eq!(msg["choices"].as_array().unwrap().len(), 1);
                assert!(!msg.to_string().contains("private-error"));
                json!({"method":"sms:1"})
            })
            .is_err()
        );
    }

    #[test]
    fn retry_keeps_sms_channel_and_leading_zeroes() {
        let mut p = params();
        p.unknown = false;
        p.sms = true;
        p.last_error = Some("private-error".into());
        assert!(challenge(p.clone(), |_| json!({"code":"12345x"})).is_err());
        let answer = challenge(p, |msg| {
            assert_eq!(msg, json!({"type":"code","retry":true,"sms":true}));
            json!({"code":"001234"})
        })
        .unwrap();
        assert!(matches!(answer,Answer::SubmitCode(code) if code=="001234"));
    }

    #[test]
    fn repeated_challenges_stop_before_a_second_send() {
        use LoginState::*;
        for state in [
            NeedsDevice2FA,
            NeedsDevice2FAVerification,
            NeedsSMS2FA(1),
            NeedsSMS2FAVerification(1),
            NeedsUnknown2FA,
            NeedsLogin,
        ] {
            assert_eq!(
                login_error(state.after_verification().unwrap_err()),
                "repeated"
            );
        }
        assert!(LoggedIn.after_verification().is_ok());
        assert!(matches!(
            NeedsExtraStep("check".into()).after_verification(),
            Ok(NeedsExtraStep(_))
        ));
    }

    #[test]
    fn only_return_safe_error_categories() {
        let error = report!("Received 429 Too Many Requests, no retries left")
            .context("Failed to login again");
        assert_eq!(login_error(error.into()), "limited");
        assert_eq!(login_error(report!("Failed to login again")), "afterCode");
        assert_eq!(
            login_error(report!("Failed to get anisette data for 2FA")),
            "anisette"
        );
        assert_eq!(
            login_error(report!("Failed to verify trusted device 2FA")),
            "verify"
        );
        assert_eq!(login_error(report!("private-server-message")), "login");
    }
}
