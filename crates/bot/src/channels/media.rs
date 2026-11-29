//! Markdown image extraction and bounded image loading for rich channel replies.

use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use domain::bot::Turn;
use model::ErrorCode;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::{Client, Response};
use tokio::io::AsyncReadExt;
use url::{Host, Url};

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
/// Longest padded base64 text that can decode to an image within the limit.
const MAX_DATA_URL_BYTES: usize = MAX_IMAGE_BYTES.div_ceil(3) * 4;

/// One user-visible part of a Bot reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ReplyPart {
    /// Markdown text that a channel can render using its normal text path.
    Text(String),
    /// A Markdown image whose source can be sent as a native image attachment.
    Image { alt: String, source: String },
}

/// Image bytes and metadata ready for a channel upload endpoint.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ImageData {
    /// The bounded image bytes.
    pub(crate) bytes: Vec<u8>,
    /// A supported image MIME type.
    pub(crate) mime_type: &'static str,
    /// A safe filename for multipart upload APIs.
    pub(crate) file_name: String,
}

/// Split each visible assistant message into text and native-image parts.
pub(crate) fn reply_parts(turn: &Turn) -> Vec<ReplyPart> {
    let messages = if turn.messages.is_empty() {
        turn.reply.as_deref().into_iter().collect::<Vec<_>>()
    } else {
        turn.messages
            .iter()
            .filter(|message| !message.text.trim().is_empty())
            .map(|message| message.text.as_str())
            .collect()
    };
    messages
        .into_iter()
        .flat_map(parse_markdown_images)
        .collect()
}

/// Parse the simple image form produced by provider image stores while retaining surrounding
/// Markdown text. Malformed image syntax remains ordinary text.
fn parse_markdown_images(markdown: &str) -> Vec<ReplyPart> {
    let mut parts = Vec::new();
    let mut cursor = 0;
    while let Some(relative) = markdown[cursor..].find("![") {
        let start = cursor + relative;
        if start > 0 && markdown.as_bytes()[start - 1] == b'\\' {
            cursor = start + 2;
            continue;
        }
        let Some(label_end) = markdown[start + 2..].find("](") else {
            break;
        };
        let label_end = start + 2 + label_end;
        let source_start = label_end + 2;
        let Some(source_end) = closing_parenthesis(markdown, source_start) else {
            break;
        };
        let source = markdown[source_start..source_end]
            .trim()
            .split_once(char::is_whitespace)
            .map_or_else(
                || markdown[source_start..source_end].trim(),
                |(source, _)| source,
            )
            .trim_matches(|character| character == '<' || character == '>');
        if source.is_empty() {
            cursor = source_end + 1;
            continue;
        }
        push_text(&mut parts, &markdown[cursor..start]);
        parts.push(ReplyPart::Image {
            alt: markdown[start + 2..label_end].to_owned(),
            source: source.to_owned(),
        });
        cursor = source_end + 1;
    }
    push_text(&mut parts, &markdown[cursor..]);
    parts
}

fn closing_parenthesis(markdown: &str, source_start: usize) -> Option<usize> {
    let mut depth = 0;
    let mut escaped = false;
    for (offset, character) in markdown[source_start..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
            continue;
        }
        match character {
            '(' => depth += 1,
            ')' if depth == 0 => return Some(source_start + offset),
            ')' => depth -= 1,
            _ => {}
        }
    }
    None
}

fn push_text(parts: &mut Vec<ReplyPart>, text: &str) {
    if text.is_empty() {
        return;
    }
    if let Some(ReplyPart::Text(previous)) = parts.last_mut() {
        previous.push_str(text);
    } else {
        parts.push(ReplyPart::Text(text.to_owned()));
    }
}

/// Whether a source is a URL that a channel can fetch directly.
pub(crate) fn is_remote_source(source: &str) -> bool {
    Url::parse(source).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
}

/// Load a remote or provider-owned local image for a channel upload.
///
/// Remote images are fetched only from public addresses, because the source may come from
/// untrusted reply text and the bytes are re-uploaded to an external channel.
pub(crate) async fn load_image(
    image_directory: Option<&Path>,
    source: &str,
) -> Result<ImageData, ErrorCode> {
    if let Some(data_url) = source.strip_prefix("data:") {
        return decode_data_url(data_url);
    }
    if is_remote_source(source) {
        return load_remote_image(source).await;
    }
    let image_directory = image_directory.ok_or(ErrorCode::BotIo)?;
    let path = local_path(source)?;
    let root = std::fs::canonicalize(image_directory).map_err(|_| ErrorCode::BotIo)?;
    let path = std::fs::canonicalize(path).map_err(|_| ErrorCode::BotIo)?;
    if !path.starts_with(&root) {
        return Err(ErrorCode::BotIo);
    }
    let mut bytes = Vec::new();
    tokio::fs::File::open(&path)
        .await
        .map_err(|_| ErrorCode::BotIo)?
        .take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| ErrorCode::BotIo)?;
    image_data(bytes, mime_from_path(&path), file_name(&path))
}

fn local_path(source: &str) -> Result<PathBuf, ErrorCode> {
    if source.starts_with('/') {
        let url = Url::parse(&format!("file://{source}")).map_err(|_| ErrorCode::BotIo)?;
        return url.to_file_path().map_err(|()| ErrorCode::BotIo);
    }
    Ok(PathBuf::from(source))
}

async fn load_remote_image(source: &str) -> Result<ImageData, ErrorCode> {
    let url = Url::parse(source).map_err(|_| ErrorCode::BotIo)?;
    // Literal addresses bypass the resolver, so check them here.
    let literal = match url.host() {
        Some(Host::Domain(_)) => None,
        Some(Host::Ipv4(address)) => Some(IpAddr::V4(address)),
        Some(Host::Ipv6(address)) => Some(IpAddr::V6(address)),
        None => return Err(ErrorCode::BotIo),
    };
    if literal.is_some_and(|address| !is_public(address)) {
        return Err(ErrorCode::BotIo);
    }
    let response = image_client()?
        .get(url.clone())
        .send()
        .await
        .map_err(|_| ErrorCode::BotIo)?;
    if !response.status().is_success() {
        return Err(ErrorCode::BotIo);
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .and_then(supported_mime);
    let bytes = bounded_body(response).await?;
    image_data(
        bytes,
        content_type.or_else(|| mime_from_path(Path::new(url.path()))),
        url.path()
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .map_or_else(|| "image".to_owned(), str::to_owned),
    )
}

/// HTTP client for untrusted image URLs: no redirects, no proxy and public addresses only.
///
/// A proxy would resolve the host itself, so it is bypassed to keep the address check.
fn image_client() -> Result<Client, ErrorCode> {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .dns_resolver(Arc::new(PublicResolver))
        .build()
        .map_err(|_| ErrorCode::BotIo)
}

/// Read a response body, stopping as soon as it exceeds the image limit.
///
/// A chunked response has no declared length, so the limit is enforced while reading.
async fn bounded_body(mut response: Response) -> Result<Vec<u8>, ErrorCode> {
    let declared = response.content_length().unwrap_or(0);
    if declared > MAX_IMAGE_BYTES as u64 {
        return Err(ErrorCode::BotIo);
    }
    let mut bytes = Vec::with_capacity(usize::try_from(declared).unwrap_or(0));
    while let Some(chunk) = response.chunk().await.map_err(|_| ErrorCode::BotIo)? {
        if bytes.len() + chunk.len() > MAX_IMAGE_BYTES {
            return Err(ErrorCode::BotIo);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Resolver that drops loopback, private, link-local and other non-public addresses.
struct PublicResolver;

impl Resolve for PublicResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addresses: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|address| is_public(address.ip()))
                .collect();
            if addresses.is_empty() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "image host has no public address",
                )
                .into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

/// Whether `address` is globally routable rather than local, private or reserved.
fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => is_public_v4(address),
        IpAddr::V6(address) => address
            .to_ipv4_mapped()
            .map_or_else(|| is_public_v6(address), is_public_v4),
    }
}

fn is_public_v4(address: Ipv4Addr) -> bool {
    let [first, second, third, _] = address.octets();
    !(address.is_unspecified()
        || address.is_loopback()
        || address.is_private()
        || address.is_link_local()
        || address.is_broadcast()
        || address.is_documentation()
        || address.is_multicast()
        || first == 0
        || first >= 240
        // Shared address space (RFC 6598), IETF assignments and benchmarking.
        || (first == 100 && (64..128).contains(&second))
        || (first == 192 && second == 0 && third == 0)
        || (first == 198 && (18..20).contains(&second)))
}

fn is_public_v6(address: Ipv6Addr) -> bool {
    let segments = address.segments();
    // NAT64 (RFC 6052) reaches the embedded IPv4 address.
    if segments[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        let embedded = (u32::from(segments[6]) << 16) | u32::from(segments[7]);
        return is_public_v4(Ipv4Addr::from(embedded));
    }
    !(address.is_unspecified()
        || address.is_loopback()
        || address.is_multicast()
        || address.is_unique_local()
        || address.is_unicast_link_local()
        // IPv4-compatible and other reserved addresses below `::/96`.
        || segments[..6] == [0; 6]
        // Documentation (RFC 3849).
        || segments[..2] == [0x2001, 0xdb8])
}

fn decode_data_url(data_url: &str) -> Result<ImageData, ErrorCode> {
    let (header, data) = data_url.split_once(',').ok_or(ErrorCode::BotIo)?;
    if data.len() > MAX_DATA_URL_BYTES {
        return Err(ErrorCode::BotIo);
    }
    let mime = header
        .strip_suffix(";base64")
        .and_then(supported_mime)
        .ok_or(ErrorCode::BotIo)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| ErrorCode::BotIo)?;
    image_data(bytes, Some(mime), "image".to_owned())
}

fn image_data(
    bytes: Vec<u8>,
    mime_type: Option<&'static str>,
    file_name: String,
) -> Result<ImageData, ErrorCode> {
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err(ErrorCode::BotIo);
    }
    let mime_type = mime_type.ok_or(ErrorCode::BotIo)?;
    let extension = extension_for_mime(mime_type);
    let file_name = if Path::new(&file_name).extension().is_some() {
        file_name
    } else {
        format!("{file_name}.{extension}")
    };
    Ok(ImageData {
        bytes,
        mime_type,
        file_name,
    })
}

fn mime_from_path(path: &Path) -> Option<&'static str> {
    supported_mime(match path.extension()?.to_str()? {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        _ => return None,
    })
}

fn supported_mime(mime_type: &str) -> Option<&'static str> {
    match mime_type {
        "image/png" => Some("image/png"),
        "image/jpeg" => Some("image/jpeg"),
        "image/gif" => Some("image/gif"),
        "image/webp" => Some("image/webp"),
        "image/bmp" => Some("image/bmp"),
        "image/tiff" => Some("image/tiff"),
        _ => None,
    }
}

fn extension_for_mime(mime_type: &str) -> &str {
    match mime_type {
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/tiff" => "tiff",
        _ => "png",
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map_or_else(|| "image".to_owned(), str::to_owned)
}

#[cfg(test)]
mod tests;
