use anyhow::{Context, Result, ensure};
use kino_core::*;
use openssl::{
    asn1::Asn1Time,
    bn::BigNum,
    hash::MessageDigest,
    pkey::{PKey, Private, Public},
    rsa::Rsa,
    x509::{
        X509, X509Name, X509Req,
        extension::{BasicConstraints, ExtendedKeyUsage, KeyUsage, SubjectAlternativeName},
    },
};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::{env, fs, path::Path};
use tonic::transport::{Certificate, Identity, ServerTlsConfig};
type Issuer = (X509, PKey<Private>);
fn env_or(key: &str, def: &str) -> String {
    env::var(key).unwrap_or(def.into())
}
fn generate() -> Result<PKey<Private>> {
    Ok(PKey::from_rsa(Rsa::generate(3072)?)?)
}
fn issue(
    name: &str,
    key: &PKey<Public>,
    parent: Option<&Issuer>,
    signer: &PKey<Private>,
    days: u32,
    server: bool,
) -> Result<X509> {
    let mut b = X509::builder()?;
    b.set_version(2)?;
    let mut serial = BigNum::new()?;
    serial.rand(128, openssl::bn::MsbOption::ONE, false)?;
    b.set_serial_number(serial.to_asn1_integer()?.as_ref())?;
    let mut dn = X509Name::builder()?;
    dn.append_entry_by_text("CN", name)?;
    let dn = dn.build();
    b.set_subject_name(&dn)?;
    b.set_issuer_name(parent.map(|i| i.0.subject_name()).unwrap_or(&dn))?;
    b.set_pubkey(key)?;
    b.set_not_before(Asn1Time::from_unix(now() - 60)?.as_ref())?;
    b.set_not_after(Asn1Time::days_from_now(days)?.as_ref())?;
    if parent.is_none() {
        b.append_extension(BasicConstraints::new().critical().ca().pathlen(0).build()?)?;
        b.append_extension(
            KeyUsage::new()
                .critical()
                .key_cert_sign()
                .crl_sign()
                .build()?,
        )?;
    } else {
        b.append_extension(BasicConstraints::new().critical().build()?)?;
        b.append_extension(KeyUsage::new().critical().digital_signature().build()?)?;
        let mut usage = ExtendedKeyUsage::new();
        if server {
            usage.server_auth();
        } else {
            usage.client_auth();
        }
        b.append_extension(usage.build()?)?;
        let mut san = SubjectAlternativeName::new();
        if name.parse::<std::net::IpAddr>().is_ok() {
            san.ip(name);
        } else {
            san.dns(name);
        }
        let ext = san.build(&b.x509v3_context(parent.map(|i| i.0.as_ref()), None))?;
        b.append_extension(ext)?;
    }
    b.sign(signer, MessageDigest::sha256())?;
    Ok(b.build())
}
fn pubkey(key: &PKey<Private>) -> Result<PKey<Public>> {
    Ok(PKey::public_key_from_der(&key.public_key_to_der()?)?)
}
fn root(name: &str) -> Result<Issuer> {
    let key = generate()?;
    Ok((issue(name, &pubkey(&key)?, None, &key, 3650, false)?, key))
}
pub fn fingerprint(cert: &X509) -> Result<String> {
    Ok(hex::encode(openssl::sha::sha256(
        &cert.public_key()?.public_key_to_der()?,
    )))
}
pub struct Pki {
    pub tls: ServerTlsConfig,
    url: String,
    server_ca: String,
    issuer: Option<Issuer>,
    vault: Option<Vault>,
}
struct Vault {
    http: reqwest::Client,
    login: String,
    sign: String,
    role: String,
    jwt: String,
}
impl Vault {
    fn new() -> Result<Self> {
        let addr = env::var("KINO_VAULT_ADDR")?;
        let url = url::Url::parse(&addr)?;
        ensure!(
            url.scheme() == "https" && url.path() == "/" && url.query().is_none(),
            "Expected Vault HTTPS origin"
        );
        ensure!(
            env_or("KINO_VAULT_AUTH_METHOD", "jwt") == "jwt",
            "Expected JWT auth"
        );
        let mut client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(12));
        if let Ok(path) = env::var("KINO_VAULT_CACERT") {
            client = client.add_root_certificate(reqwest::Certificate::from_pem(&fs::read(path)?)?);
        }
        let addr = addr.trim_end_matches('/');
        let auth = env_or("KINO_VAULT_AUTH_MOUNT", "k3s");
        let mount = env_or("KINO_VAULT_PKI_MOUNT", "kino-pki");
        let pki = env_or("KINO_VAULT_PKI_ROLE", "kino-worker");
        Ok(Self {
            http: client.build()?,
            login: format!("{addr}/v1/auth/{auth}/login"),
            sign: format!("{addr}/v1/{mount}/sign/{pki}"),
            role: env_or("KINO_VAULT_AUTH_ROLE", "kino-server"),
            jwt: env::var("KINO_VAULT_JWT_FILE")?,
        })
    }
    async fn sign(&self, csr: &str, name: &str) -> Result<(String, i64)> {
        let jwt = tokio::fs::read_to_string(&self.jwt).await?;
        let login: Value = self
            .http
            .post(&self.login)
            .json(&json!({"jwt":jwt.trim(),"role":self.role}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let token = login["auth"]["client_token"]
            .as_str()
            .context("Missing Vault client token")?;
        let res: Value = self
            .http
            .post(&self.sign)
            .header("X-Vault-Token", token)
            .json(&json!({"csr":csr,"common_name":name,"alt_names":name,"ttl":"168h"}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let data = &res["data"];
        let mut chain = data["certificate"]
            .as_str()
            .context("Missing Vault certificate")?
            .to_owned();
        if let Some(certs) = data["ca_chain"].as_array() {
            for ca in certs.iter().filter_map(Value::as_str) {
                chain.push('\n');
                chain.push_str(ca);
            }
        }
        Ok((
            chain,
            data["expiration"]
                .as_i64()
                .context("Missing certificate expiry")?,
        ))
    }
}
impl Pki {
    pub async fn load(dir: &Path, db: &SqlitePool, url: String) -> Result<Self> {
        let parsed = url::Url::parse(&url)?;
        ensure!(parsed.scheme() == "https", "Worker URL requires TLS");
        let host = parsed.host_str().context("Missing worker host")?;
        let provider = env_or("KINO_WORKER_PKI_PROVIDER", "builtin");
        let current: Option<String> =
            sqlx::query_scalar("SELECT value FROM config WHERE name='pki'")
                .fetch_optional(db)
                .await?;
        let vault = match provider.as_str() {
            "builtin" => None,
            "vault" => Some(Vault::new()?),
            _ => anyhow::bail!("Unknown worker PKI provider"),
        };
        let server = dir.join("rpc.pem");
        let workers = dir.join("worker-ca.pem");
        if current.is_none() && !server.exists() {
            let ca = root("Kino RPC")?;
            let key = generate()?;
            let leaf = issue(host, &pubkey(&key)?, Some(&ca), &ca.1, 1825, true)?;
            write_secret(
                &server,
                &[
                    leaf.to_pem()?,
                    ca.0.to_pem()?,
                    key.private_key_to_pem_pkcs8()?,
                ]
                .concat(),
            )?;
        }
        let bytes = fs::read(server)?;
        let certs = X509::stack_from_pem(&bytes)?;
        ensure!(certs.len() == 2);
        let server_ca = String::from_utf8(certs[1].to_pem()?)?;
        let (issuer, trust) = if vault.is_some() {
            (None, fs::read(env::var("KINO_WORKER_CA_FILE")?)?)
        } else {
            if current.is_none() && !workers.exists() {
                let ca = root("Kino Worker CA")?;
                write_secret(
                    &workers,
                    &[ca.0.to_pem()?, ca.1.private_key_to_pem_pkcs8()?].concat(),
                )?;
            }
            let b = fs::read(workers)?;
            let ca = X509::from_pem(&b)?;
            let key = PKey::private_key_from_pem(&b)?;
            ensure!(ca.public_key()?.public_eq(&key));
            let pem = ca.to_pem()?;
            (Some((ca, key)), pem)
        };
        let pin = format!(
            "{provider}:{}:{}",
            digest(&String::from_utf8(trust.clone())?),
            digest(&server_ca)
        );
        if let Some(existing) = current {
            ensure!(
                existing == pin,
                "PKI configuration changed. Restore the original provider and CA files."
            );
        } else {
            sqlx::query("INSERT INTO config VALUES ('pki',?)")
                .bind(pin)
                .execute(db)
                .await?;
        }
        let tls = ServerTlsConfig::new()
            .identity(Identity::from_pem(certs[0].to_pem()?, bytes))
            .client_ca_root(Certificate::from_pem(trust));
        Ok(Self {
            tls,
            url,
            server_ca,
            issuer,
            vault,
        })
    }
    pub async fn sign(
        &self,
        id: &str,
        pem: &str,
        expected: Option<&str>,
    ) -> Result<(Credentials, String)> {
        ensure!(pem.len() < 16384);
        let req = X509Req::from_pem(pem.as_bytes())?;
        let key = req.public_key()?;
        ensure!(
            req.verify(&key)? && key.security_bits() >= 112,
            "Invalid CSR"
        );
        ensure!(
            req.extensions().map_or(true, |e| e.is_empty()),
            "CSR extensions are forbidden"
        );
        let fp = hex::encode(openssl::sha::sha256(&key.public_key_to_der()?));
        ensure!(expected.is_none_or(|s| s == fp), "Key mismatch");
        let name = format!("{id}.worker.kino");
        let (certificate, expires) = match &self.issuer {
            Some(ca) => (
                String::from_utf8(issue(&name, &key, Some(ca), &ca.1, 7, false)?.to_pem()?)?,
                now() + 604800,
            ),
            None => self.vault.as_ref().unwrap().sign(pem, &name).await?,
        };
        let cert = X509::from_pem(certificate.as_bytes())?;
        ensure!(fingerprint(&cert)? == fp && expires > now() && expires <= now() + 605100);
        ensure!(
            cert.subject_alt_names()
                .is_some_and(|sans| sans.len() == 1 && sans[0].dnsname() == Some(name.as_str())),
            "Unexpected worker SAN"
        );
        Ok((
            Credentials {
                id: id.into(),
                url: self.url.clone(),
                certificate,
                expires,
                server_ca: self.server_ca.clone(),
            },
            fp,
        ))
    }
}
