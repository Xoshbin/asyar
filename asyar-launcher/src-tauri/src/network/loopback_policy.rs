use crate::error::AppError;
use std::net::IpAddr;

#[derive(Debug, Clone)]
pub struct LoopbackPolicy {
    endpoints: Vec<LoopbackEndpoint>,
}

#[derive(Debug, Clone)]
struct LoopbackEndpoint {
    host: String,
    port: u16,
}

/// Returns true only for loopback addresses (`127.0.0.0/8`, `::1`, and
/// IPv4-mapped `::ffff:127.x.x.x`). Never matches link-local, metadata,
/// unspecified (`0.0.0.0`, `::`), private LAN, or public addresses.
pub fn is_loopback_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback(),
        IpAddr::V6(ip) => {
            ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
    }
}

/// Returns true when the normalized host is the literal `localhost` hostname
/// or parses as a loopback IP address.
pub fn is_loopback_host(host: &str) -> bool {
    let normalized = normalize_host(host);
    normalized == "localhost"
        || normalized
            .parse::<IpAddr>()
            .is_ok_and(|ip| is_loopback_ip(&ip))
}

impl LoopbackPolicy {
    /// Parses `permissionArgs["network:loopback"]`. Tolerates `None` (bare
    /// `network:loopback`, user-approved hosts only) and empty arrays.
    pub fn from_manifest(value: Option<&serde_json::Value>) -> Result<Self, AppError> {
        let Some(value) = value else {
            return Ok(Self { endpoints: vec![] });
        };
        let entries = value
            .as_array()
            .ok_or_else(|| invalid("must be an array"))?;
        let endpoints = entries
            .iter()
            .map(|entry| {
                let entry = entry
                    .as_str()
                    .ok_or_else(|| invalid("entries must be strings"))?;
                parse_endpoint(entry)
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self { endpoints })
    }

    /// Merge user-approved loopback hosts into this policy.
    pub fn merge_user_hosts(
        &mut self,
        hosts: &[crate::storage::loopback_allowed_hosts::LoopbackAllowedHost],
    ) {
        for h in hosts {
            if let Ok(ep) = parse_endpoint(&format_host_port(&h.host, h.port)) {
                self.endpoints.push(ep);
            }
        }
    }

    /// Authorizes a loopback request only when:
    /// 1. Every resolved address is strictly a loopback IP (prevents DNS rebinding).
    /// 2. The normalized `(host, port)` matches a declared or user-approved endpoint.
    pub fn authorize(&self, host: &str, port: u16, addresses: &[IpAddr]) -> Result<(), AppError> {
        if addresses.is_empty() || !addresses.iter().all(is_loopback_ip) {
            return Err(denied(host, port));
        }
        let normalized_host = normalize_host(host);
        let allowed = self
            .endpoints
            .iter()
            .any(|endpoint| endpoint.port == port && endpoint.host == normalized_host);
        if allowed {
            Ok(())
        } else {
            Err(denied(host, port))
        }
    }
}

pub fn normalize_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn format_host_port(host: &str, port: u16) -> String {
    let normalized = normalize_host(host);
    if normalized.contains(':') {
        format!("[{normalized}]:{port}")
    } else {
        format!("{normalized}:{port}")
    }
}

fn parse_endpoint(entry: &str) -> Result<LoopbackEndpoint, AppError> {
    let (raw_host, raw_port) = if let Some(rest) = entry.strip_prefix('[') {
        let (host, suffix) = rest
            .split_once(']')
            .ok_or_else(|| invalid("IPv6 endpoints must use [::1]:port"))?;
        (
            host,
            suffix
                .strip_prefix(':')
                .ok_or_else(|| invalid("missing port"))?,
        )
    } else {
        entry
            .rsplit_once(':')
            .ok_or_else(|| invalid("missing port"))?
    };

    let port = raw_port
        .parse::<u16>()
        .ok()
        .filter(|port| *port != 0)
        .ok_or_else(|| invalid("port must be between 1 and 65535"))?;

    let host = normalize_host(raw_host);
    if host.is_empty() || host.contains('/') {
        return Err(invalid("host is invalid"));
    }

    if host != "localhost" {
        let ip = host.parse::<IpAddr>().map_err(|_| {
            invalid("endpoints must be localhost, 127.x.y.z, or [::1] with an explicit port")
        })?;
        if !is_loopback_ip(&ip) {
            return Err(invalid(
                "endpoints must be loopback addresses (localhost, 127.0.0.0/8, or [::1])",
            ));
        }
    }

    Ok(LoopbackEndpoint { host, port })
}

fn invalid(reason: &str) -> AppError {
    AppError::Validation(format!("permissionArgs.network:loopback {reason}"))
}

fn denied(host: &str, port: u16) -> AppError {
    AppError::Permission(format!(
        "Loopback endpoint '{host}:{port}' is not declared or approved under network:loopback"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn allows_exact_declared_loopback_host_and_port() {
        let policy = LoopbackPolicy::from_manifest(Some(&serde_json::json!([
            "127.0.0.1:8642",
            "localhost:11434",
            "[::1]:8080"
        ])))
        .expect("valid loopback policy");

        assert!(policy
            .authorize("127.0.0.1", 8642, &[IpAddr::V4(Ipv4Addr::LOCALHOST)])
            .is_ok());
        assert!(policy
            .authorize("localhost", 11434, &[IpAddr::V4(Ipv4Addr::LOCALHOST)])
            .is_ok());
        assert!(policy
            .authorize("::1", 8080, &[IpAddr::V6(Ipv6Addr::LOCALHOST)])
            .is_ok());
        assert!(policy
            .authorize("[::1]", 8080, &[IpAddr::V6(Ipv6Addr::LOCALHOST)])
            .is_ok());
        assert!(policy
            .authorize("127.0.0.1", 9999, &[IpAddr::V4(Ipv4Addr::LOCALHOST)])
            .is_err());
        assert!(policy
            .authorize(
                "127.0.0.2",
                8642,
                &[IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2))]
            )
            .is_err());
    }

    #[test]
    fn rejects_non_loopback_hosts_and_missing_ports() {
        for bad in [
            "127.0.0.1",
            "localhost",
            "192.168.1.10:8642",
            "10.0.0.1:8642",
            "169.254.169.254:80",
            "0.0.0.0:8642",
            "[::]:8642",
            "8.8.8.8:443",
            "example.com:8642",
            "127.0.0.1:0",
        ] {
            assert!(
                LoopbackPolicy::from_manifest(Some(&serde_json::json!([bad]))).is_err(),
                "{bad} must be rejected"
            );
        }
    }

    #[test]
    fn rejects_dns_rebinding_mixed_answers() {
        let policy = LoopbackPolicy::from_manifest(Some(&serde_json::json!(["localhost:8642"])))
            .expect("valid loopback policy");
        let mixed = [
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1)),
        ];
        assert!(policy.authorize("localhost", 8642, &mixed).is_err());
    }

    #[test]
    fn merge_user_hosts_adds_approved_endpoint() {
        let mut policy = LoopbackPolicy::from_manifest(None).unwrap();
        let row = crate::storage::loopback_allowed_hosts::LoopbackAllowedHost {
            id: "1".into(),
            extension_id: "io.github.itsrave.hermes".into(),
            host: "127.0.0.1".into(),
            port: 8642,
            label: "Hermes".into(),
            created_at: 0,
        };
        policy.merge_user_hosts(&[row]);
        assert!(policy
            .authorize("127.0.0.1", 8642, &[IpAddr::V4(Ipv4Addr::LOCALHOST)])
            .is_ok());
    }
}
