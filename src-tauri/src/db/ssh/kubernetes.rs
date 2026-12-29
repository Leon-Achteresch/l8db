use std::path::{Path, PathBuf};

use base64::Engine;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::Manager;

use super::command::PORT_PLACEHOLDER;

const MAX_CERTIFICATE: usize = 16 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KubernetesTunnel {
    pub cluster: String,
    pub server: String,
    #[serde(default)]
    pub ca: Option<String>,
    pub issuer: String,
    pub client_id: String,
    pub namespace: String,
    pub service: String,
    pub port: u16,
}

fn dns_label(value: &str) -> bool {
    let bytes = value.as_bytes();
    let edge = |byte: Option<&u8>| {
        byte.is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    };
    bytes.len() <= 63
        && edge(bytes.first())
        && edge(bytes.last())
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}

fn https_url(value: &str, label: &str) -> Result<String, String> {
    url::Url::parse(value)
        .ok()
        .filter(|url| {
            url.scheme() == "https"
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        })
        .map(|url| url.as_str().trim_end_matches('/').to_string())
        .ok_or_else(|| format!("Der Link enthält keine gültige https-Adresse für {label}."))
}

fn certificate(value: &str) -> Result<String, String> {
    let text = value.trim();
    let valid = text.len() <= MAX_CERTIFICATE
        && text.starts_with("-----BEGIN CERTIFICATE-----")
        && text.ends_with("-----END CERTIFICATE-----")
        && !text.contains("PRIVATE KEY");
    if !valid {
        return Err("Der Link enthält kein gültiges CA-Zertifikat.".to_string());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(format!("{text}\n")))
}

fn kubeconfig(tunnel: &KubernetesTunnel) -> Result<String, String> {
    for (value, label) in [
        (&tunnel.cluster, "Cluster"),
        (&tunnel.namespace, "Namespace"),
        (&tunnel.service, "Dienst"),
        (&tunnel.client_id, "Client"),
    ] {
        if !dns_label(value) {
            return Err(format!("Der Link enthält einen ungültigen Namen: {label}."));
        }
    }
    if tunnel.port == 0 {
        return Err("Der Link enthält keinen gültigen Port.".to_string());
    }
    let mut cluster =
        serde_json::json!({ "server": https_url(&tunnel.server, "den Kubernetes-Server")? });
    if let Some(ca) = &tunnel.ca {
        cluster["certificate-authority-data"] = certificate(ca)?.into();
    }
    let issuer = https_url(&tunnel.issuer, "die Anmeldung")?;
    let config = serde_json::json!({
        "apiVersion": "v1",
        "kind": "Config",
        "clusters": [{ "name": tunnel.cluster, "cluster": cluster }],
        "users": [{
            "name": "oidc",
            "user": {
                "exec": {
                    "apiVersion": "client.authentication.k8s.io/v1",
                    "command": "kubectl",
                    "args": [
                        "oidc-login",
                        "get-token",
                        format!("--oidc-issuer-url={issuer}"),
                        format!("--oidc-client-id={}", tunnel.client_id),
                    ],
                    "interactiveMode": "IfAvailable",
                },
            },
        }],
        "contexts": [{
            "name": tunnel.cluster,
            "context": { "cluster": tunnel.cluster, "user": "oidc" },
        }],
        "current-context": tunnel.cluster,
    });
    serde_json::to_string_pretty(&config).map_err(|error| error.to_string())
}

fn kubeconfig_path(directory: &Path, cluster: &str, config: &str) -> PathBuf {
    let hash: String = Sha256::digest(config.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    directory.join(format!("{cluster}-{hash}.kubeconfig"))
}

fn shell_quote(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        format!("\"{text}\"")
    } else {
        format!("'{}'", text.replace('\'', "'\\''"))
    }
}

fn port_forward(path: &Path, tunnel: &KubernetesTunnel) -> String {
    format!(
        "kubectl --kubeconfig {} port-forward svc/{} {PORT_PLACEHOLDER}:{} -n {}",
        shell_quote(path),
        tunnel.service,
        tunnel.port,
        tunnel.namespace
    )
}

async fn prepare(
    directory: &Path,
    tunnel: &KubernetesTunnel,
    save: bool,
) -> Result<String, String> {
    let config = kubeconfig(tunnel)?;
    let path = kubeconfig_path(directory, &tunnel.cluster, &config);
    if save {
        let failed =
            |error: std::io::Error| format!("Die Kubeconfig ließ sich nicht speichern: {error}");
        tokio::fs::create_dir_all(directory).await.map_err(failed)?;
        tokio::fs::write(&path, config).await.map_err(failed)?;
    }
    Ok(port_forward(&path, tunnel))
}

#[tauri::command]
pub async fn kubernetes_tunnel_command(
    app: tauri::AppHandle,
    tunnel: KubernetesTunnel,
    save: bool,
) -> Result<String, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("kube");
    prepare(&directory, &tunnel, save).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const CA: &str = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----";

    fn tunnel() -> KubernetesTunnel {
        serde_json::from_value(serde_json::json!({
            "cluster": "demo",
            "server": "https://kube.example.com:6443",
            "ca": CA,
            "issuer": "https://login.example.com/realms/demo",
            "clientId": "kubernetes",
            "namespace": "shop-test",
            "service": "shop-postgres",
            "port": 5432,
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn writes_the_kubeconfig_only_when_saving_and_names_it_by_content() {
        let directory = std::env::temp_dir().join(format!("l8db kube {}", std::process::id()));
        let preview = prepare(&directory, &tunnel(), false).await.unwrap();
        assert!(!directory.exists());
        let saved = prepare(&directory, &tunnel(), true).await.unwrap();
        assert_eq!(preview, saved);
        assert!(
            saved.ends_with("port-forward svc/shop-postgres {localPort}:5432 -n shop-test"),
            "{saved}"
        );
        let other = KubernetesTunnel {
            server: "https://other.example.com".into(),
            ..tunnel()
        };
        assert_ne!(prepare(&directory, &other, true).await.unwrap(), saved);
        let files: Vec<_> = std::fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        assert_eq!(files.len(), 2);
        let file = files
            .iter()
            .find(|path| saved.contains(&*path.to_string_lossy()))
            .unwrap();
        let config: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        std::fs::remove_dir_all(&directory).unwrap();
        assert_eq!(
            config["clusters"][0]["cluster"]["server"],
            "https://kube.example.com:6443"
        );
        assert_eq!(config["users"][0]["user"]["exec"]["command"], "kubectl");
        let ca = config["clusters"][0]["cluster"]["certificate-authority-data"]
            .as_str()
            .unwrap();
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(ca)
                .unwrap(),
            format!("{CA}\n").as_bytes()
        );
    }

    #[test]
    fn refuses_values_that_could_leave_their_place_in_the_command() {
        for hostile in [
            "", "a b", "a&calc", "a;id", "$(id)", "`id`", "a\"b", "a|b", "%PATH%", "../x", "-n",
            "a\nb", "A",
        ] {
            for field in 0..4 {
                let mut bad = tunnel();
                let target = match field {
                    0 => &mut bad.cluster,
                    1 => &mut bad.namespace,
                    2 => &mut bad.service,
                    _ => &mut bad.client_id,
                };
                *target = hostile.into();
                assert!(kubeconfig(&bad).is_err(), "{field}: {hostile:?}");
            }
        }
        for url in [
            "http://kube.example.com",
            "https://user:pw@kube.example.com",
            "https://kube.example.com/?x=1",
            "file:///etc/passwd",
            "kube.example.com",
        ] {
            let server = KubernetesTunnel {
                server: url.into(),
                ..tunnel()
            };
            let issuer = KubernetesTunnel {
                issuer: url.into(),
                ..tunnel()
            };
            assert!(kubeconfig(&server).is_err(), "{url}");
            assert!(kubeconfig(&issuer).is_err(), "{url}");
        }
        let key = "-----BEGIN PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY-----";
        for ca in ["", "QUJD", key] {
            let bad = KubernetesTunnel {
                ca: Some(ca.into()),
                ..tunnel()
            };
            assert!(kubeconfig(&bad).is_err(), "{ca}");
        }
        assert!(kubeconfig(&KubernetesTunnel {
            port: 0,
            ..tunnel()
        })
        .is_err());
    }
}
