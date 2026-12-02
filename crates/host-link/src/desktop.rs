//! Short-lived ICE configuration issued to the machine's current serve session.

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize, Serializer};

use crate::Error;

/// A WebRTC ICE server and optional ephemeral TURN credentials.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct IceServer {
    urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<IceCredential>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credential: Option<IceCredential>,
}

#[derive(Clone, Debug, Deserialize)]
struct IceCredential(SecretString);

impl Serialize for IceCredential {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0.expose_secret())
    }
}

/// Center response. Expiry is expressed in Unix seconds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IceGrant {
    ice_servers: Vec<IceServer>,
    expires_at: i64,
}

impl IceGrant {
    /// Validate the center's response at the given Unix timestamp.
    /// # Errors
    /// Returns a protocol error for malformed or expired credentials.
    pub fn into_servers(self, now: i64) -> Result<Vec<IceServer>, Error> {
        if self.ice_servers.len() > 4
            || (!self.ice_servers.is_empty() && self.expires_at <= now)
            || !self.ice_servers.iter().all(IceServer::valid)
        {
            return Err(Error::Protocol);
        }
        Ok(self.ice_servers)
    }
}

impl IceServer {
    fn valid(&self) -> bool {
        let secrets = [self.username.as_ref(), self.credential.as_ref()];
        (1..=4).contains(&self.urls.len())
            && self.urls.iter().all(|url| valid_url(url))
            && (!self.urls.iter().any(|url| url.starts_with("turn"))
                || secrets.iter().all(Option::is_some))
            && secrets.into_iter().flatten().all(|secret| {
                let value = secret.0.expose_secret();
                (1..=512).contains(&value.len()) && !value.chars().any(char::is_control)
            })
    }
}

fn valid_url(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once(':') else {
        return false;
    };
    if !matches!(scheme, "stun" | "stuns" | "turn" | "turns")
        || value.len() > 512
        || !value.bytes().all(|b| b.is_ascii_graphic())
    {
        return false;
    }
    let (address, query) = rest
        .split_once('?')
        .map_or((rest, None), |(a, q)| (a, Some(q)));
    if query.is_some_and(|q| {
        !scheme.starts_with("turn") || !matches!(q, "transport=tcp" | "transport=udp")
    }) {
        return false;
    }
    let port = if let Some(ip) = address.strip_prefix('[') {
        let Some((ip, suffix)) = ip.split_once(']') else {
            return false;
        };
        if ip.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        suffix
    } else {
        let host = address.split(':').next().unwrap_or_default();
        if host.is_empty()
            || !host
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.'))
        {
            return false;
        }
        &address[host.len()..]
    };
    port.is_empty()
        || port.strip_prefix(':').is_some_and(|digits| {
            digits.bytes().all(|b| b.is_ascii_digit()) && digits.parse::<u16>().is_ok_and(|p| p > 0)
        })
}

#[cfg(test)]
mod tests;
