//! Pictures crossing a Bot's Channels: Markdown image extraction and bounded loading for rich
//! replies, and bounded download and storage of pictures sent to the Bot.

use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use domain::bot::{Turn, TurnImage};
use model::ErrorCode;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::{Client, Response};
use tokio::io::AsyncReadExt;
use url::{Host, Url};

/// Largest picture a reply may send or an input may carry.
pub(crate) const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
/// Longest padded base64 text that can decode to an image within the limit.
const MAX_DATA_URL_BYTES: usize = MAX_IMAGE_BYTES.div_ceil(3) * 4;
/// Media types a picture of an input may have; the ones every image-capable Provider takes.
pub(crate) const INPUT_MIME_TYPES: [&str; 4] =
    ["image/png", "image/jpeg", "image/gif", "image/webp"];
/// Most pictures one input may carry.
pub(crate) const MAX_INPUT_IMAGES: usize = 8;
/// Most bytes the pictures of one input may hold together, so that their base64 form stays
/// inside the Provider's prompt limit.
pub(crate) const MAX_INPUT_IMAGES_BYTES: usize = 40 * 1024 * 1024;
/// Largest picture handed to a Provider inline: 5 MiB once base64-encoded, the smallest
/// per-picture limit among the model APIs behind the Providers. A larger picture reaches the
/// Bot by its path only.
pub(crate) const MAX_INLINE_IMAGE_BYTES: usize = 5 * 1024 * 1024 / 4 * 3;
/// Longest the pictures of one Channel message may hold up the messages behind it.
const RECEIVE_TIMEOUT: Duration = Duration::from_secs(20);
/// Subdirectory of the Provider image directory that holds the pictures sent to Bots. Only
/// Bot inputs are stored here. A timeline that shows one of these pictures names the file here
/// instead of a second copy, so removing a file costs such a preview and nothing else.
const INPUT_DIRECTORY: &str = provider_core::protocol::prompt::BOT_INPUT_IMAGES;
/// Most bytes the stored pictures of all Bot inputs hold together; the oldest make room.
/// Channels take pictures from anyone, so without a bound a stranger could fill the disk.
const INPUT_STORE_BYTES: u64 = 1024 * 1024 * 1024;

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
        let destination = markdown[source_start..source_end].trim();
        // Between angle brackets a source may hold spaces, as a file path can.
        let source = destination
            .strip_prefix('<')
            .and_then(|rest| rest.split_once('>'))
            .map_or_else(
                || {
                    destination
                        .split_once(char::is_whitespace)
                        .map_or(destination, |(source, _)| source)
                        .trim_matches(|character| character == '<' || character == '>')
                },
                |(source, _)| source,
            );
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
    load_local(image_directory, source).await
}

/// Load a picture stored by [`store_image`] from its recorded `path`.
///
/// # Errors
/// Returns `BotIo` without a directory, for a path outside it, and for a file that is missing,
/// oversized or not an image.
pub(crate) async fn load_stored(
    image_directory: Option<&Path>,
    path: &str,
) -> Result<ImageData, ErrorCode> {
    read_inside(image_directory, Path::new(path)).await
}

/// Load the image file a Markdown `source` names, which must lie inside `image_directory`.
///
/// The source is tried as the path it spells first, because a Bot passes on the path of a
/// picture it received unchanged, and a `#`, `?` or `%` in it would not survive URL parsing.
async fn load_local(image_directory: Option<&Path>, source: &str) -> Result<ImageData, ErrorCode> {
    if let Ok(image) = read_inside(image_directory, Path::new(source)).await {
        return Ok(image);
    }
    read_inside(image_directory, &local_path(source)?).await
}

/// Read the image file at `path` after resolving it to a location inside `image_directory`.
async fn read_inside(image_directory: Option<&Path>, path: &Path) -> Result<ImageData, ErrorCode> {
    let image_directory = image_directory.ok_or(ErrorCode::BotIo)?;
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

/// The file a Markdown image source names. An absolute source is read as the path of a
/// `file:` URL, because Provider image stores percent-encode the paths they render.
fn local_path(source: &str) -> Result<PathBuf, ErrorCode> {
    if source.starts_with('/') {
        let url = Url::parse(&format!("file://{source}")).map_err(|_| ErrorCode::BotIo)?;
        return url.to_file_path().map_err(|()| ErrorCode::BotIo);
    }
    Ok(PathBuf::from(source))
}

/// Request `source` over HTTP(S) from a public address and return its successful response.
async fn public_response(source: &str) -> Result<Response, ErrorCode> {
    let url = Url::parse(source).map_err(|_| ErrorCode::BotIo)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ErrorCode::BotIo);
    }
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
        .get(url)
        .send()
        .await
        .map_err(|_| ErrorCode::BotIo)?;
    if !response.status().is_success() {
        return Err(ErrorCode::BotIo);
    }
    Ok(response)
}

async fn load_remote_image(source: &str) -> Result<ImageData, ErrorCode> {
    let response = public_response(source).await?;
    let url = response.url().clone();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .and_then(supported_mime);
    let bytes = bounded_bytes(response, MAX_IMAGE_BYTES)
        .await
        .map_err(|_| ErrorCode::BotIo)?;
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

/// Read a response body, stopping as soon as it exceeds `limit` bytes.
///
/// A chunked response has no declared length, so the limit is enforced while reading.
/// # Errors
/// Returns `ResourceExhausted` for a body over `limit` and `BotIo` when reading fails.
pub(crate) async fn bounded_bytes(
    mut response: Response,
    limit: usize,
) -> Result<Vec<u8>, ErrorCode> {
    let declared = response.content_length().unwrap_or(0);
    if declared > limit as u64 {
        return Err(ErrorCode::ResourceExhausted);
    }
    let mut bytes = Vec::with_capacity(usize::try_from(declared).unwrap_or(0));
    while let Some(chunk) = response.chunk().await.map_err(|_| ErrorCode::BotIo)? {
        if bytes.len() + chunk.len() > limit {
            return Err(ErrorCode::ResourceExhausted);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Download a picture someone sent from a URL the platform named, at most `limit` bytes.
///
/// The URL comes from message content, so it is fetched like an untrusted reply image: no
/// redirects, no proxy and public addresses only.
/// # Errors
/// Returns `ResourceExhausted` for an oversized body and `BotIo` for every other failure.
pub(crate) async fn fetch_public(url: &str, limit: usize) -> Result<Vec<u8>, ErrorCode> {
    let response = public_response(url).await?;
    bounded_bytes(response, limit).await
}

/// The media type of a picture an input may carry, decided from its leading bytes; what the
/// sender or the platform declared is not trusted.
pub(crate) fn sniff(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        _ => None,
    }
}

/// Decode and store the base64 pictures of one built-in message, keeping their order.
///
/// # Errors
/// Returns `InvalidMessage` for too many pictures, malformed base64, more than
/// [`MAX_INPUT_IMAGES_BYTES`] in total, or a picture [`store_image`] refuses, and `BotIo` when
/// storage fails. Nothing is stored unless every picture decodes within the limits.
pub(crate) async fn store_inline(
    directory: Option<&Path>,
    images: impl ExactSizeIterator<Item = String>,
) -> Result<Vec<TurnImage>, ErrorCode> {
    if images.len() > MAX_INPUT_IMAGES {
        return Err(ErrorCode::InvalidMessage);
    }
    let mut decoded = Vec::with_capacity(images.len());
    let mut total = 0;
    for data in images {
        if data.len() > MAX_DATA_URL_BYTES {
            return Err(ErrorCode::InvalidMessage);
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| ErrorCode::InvalidMessage)?;
        total += bytes.len();
        if total > MAX_INPUT_IMAGES_BYTES {
            return Err(ErrorCode::InvalidMessage);
        }
        decoded.push(bytes);
    }
    let mut stored = Vec::with_capacity(decoded.len());
    for bytes in decoded {
        stored.push(store_image(directory, bytes).await?);
    }
    Ok(stored)
}

/// Download the pictures of one inbound Channel message, one after another.
///
/// `fetch` downloads the picture a key names and must stop at the byte limit it is given, which
/// is what the input still has room for. All pictures share [`RECEIVE_TIMEOUT`], because the
/// Channel reads no other message meanwhile; a picture beyond the count, the bytes or the time
/// of one input is not requested and comes back as an error, in the position of its key.
pub(crate) async fn download_each<K, F, Fut>(
    keys: impl IntoIterator<Item = K>,
    fetch: F,
) -> Vec<Result<Vec<u8>, ErrorCode>>
where
    F: Fn(K, usize) -> Fut,
    Fut: Future<Output = Result<Vec<u8>, ErrorCode>>,
{
    let deadline = tokio::time::Instant::now() + RECEIVE_TIMEOUT;
    let mut remaining = MAX_INPUT_IMAGES_BYTES;
    let mut downloads = Vec::new();
    for key in keys {
        let limit = remaining.min(MAX_IMAGE_BYTES);
        let download = if downloads.len() >= MAX_INPUT_IMAGES || limit == 0 {
            Err(ErrorCode::ResourceExhausted)
        } else if tokio::time::Instant::now() >= deadline {
            Err(ErrorCode::BotIo)
        } else {
            tokio::time::timeout_at(deadline, fetch(key, limit))
                .await
                .unwrap_or(Err(ErrorCode::BotIo))
        };
        if let Ok(bytes) = &download {
            remaining = remaining.saturating_sub(bytes.len());
        }
        downloads.push(download);
    }
    downloads
}

/// Store the pictures of one inbound Channel message that could be downloaded.
///
/// `downloads` holds one entry per picture in message order. A picture that failed to
/// download, is not a supported picture, or no longer fits the limits of one input is left out
/// and counted, so one bad picture never costs the sender the rest of the message.
///
/// Returns the stored records and how many pictures were left out.
pub(crate) async fn receive_images(
    directory: Option<&Path>,
    downloads: Vec<Result<Vec<u8>, ErrorCode>>,
) -> (Vec<TurnImage>, usize) {
    let mut stored = Vec::new();
    let (mut total, mut missing) = (0, 0);
    for download in downloads {
        let Ok(bytes) = download else {
            missing += 1;
            continue;
        };
        let size = bytes.len();
        if stored.len() == MAX_INPUT_IMAGES || total + size > MAX_INPUT_IMAGES_BYTES {
            missing += 1;
            continue;
        }
        if let Ok(image) = store_image(directory, bytes).await {
            total += size;
            stored.push(image);
        } else {
            missing += 1;
        }
    }
    (stored, missing)
}

/// `text` followed by a line telling the Bot that `missing` pictures of the message could not
/// be read, so it can say so instead of answering as if they were never sent.
pub(crate) fn with_missing_note(text: &str, missing: usize) -> String {
    let note = match missing {
        0 => return text.to_owned(),
        1 => "[1 attached picture could not be read]".to_owned(),
        _ => format!("[{missing} attached pictures could not be read]"),
    };
    if text.trim().is_empty() {
        note
    } else {
        format!("{text}\n\n{note}")
    }
}

/// Store one picture of a Bot input and return its record.
///
/// The file goes into the `bot` subdirectory of `directory`, the Provider's image directory,
/// under the SHA-256 of its bytes. Whatever may read a Provider picture may read it there: the
/// client's previews, sandboxed Agents and outbound Channel delivery. Storing the same bytes
/// again returns the same record. The oldest stored pictures are removed to keep the
/// subdirectory within [`INPUT_STORE_BYTES`], so the path of an old turn may name no file.
/// # Errors
/// Returns `InvalidMessage` for empty or oversized bytes or an unsupported format, and `BotIo`
/// when there is no directory or the file cannot be written.
pub(crate) async fn store_image(
    directory: Option<&Path>,
    bytes: Vec<u8>,
) -> Result<TurnImage, ErrorCode> {
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err(ErrorCode::InvalidMessage);
    }
    let mime_type = sniff(&bytes).ok_or(ErrorCode::InvalidMessage)?;
    let directory = directory.ok_or(ErrorCode::BotIo)?.join(INPUT_DIRECTORY);
    let path = tokio::task::spawn_blocking(move || {
        write_once(&directory, &bytes, mime_type, INPUT_STORE_BYTES)
    })
    .await
    .map_err(|_| ErrorCode::BotIo)?
    .map_err(|_| ErrorCode::BotIo)?;
    Ok(TurnImage {
        path: path
            .into_os_string()
            .into_string()
            .map_err(|_| ErrorCode::BotIo)?,
        mime_type: mime_type.to_owned(),
    })
}

/// Write `bytes` to their content-addressed file in the private `directory`, unless it is
/// already there, after removing the oldest files that would push the directory over `budget`.
fn write_once(directory: &Path, bytes: &[u8], mime_type: &str, budget: u64) -> io::Result<PathBuf> {
    // One writer at a time: making room reads the whole directory.
    static WRITING: Mutex<()> = Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    // Providers refuse to store pictures in a directory other users can enter.
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(directory)?;
    let digest = <sha2::Sha256 as sha2::Digest>::digest(bytes);
    let name = format!("{digest:x}.{}", extension_for_mime(mime_type));
    let path = directory.join(&name);
    let stored = path.symlink_metadata().is_ok_and(|metadata| {
        metadata.is_file()
            && metadata.len() == bytes.len() as u64
            && std::fs::read(&path).is_ok_and(|existing| existing == bytes)
    });
    if stored {
        // A picture sent again is as recent as a new one.
        let _ = std::fs::File::options()
            .write(true)
            .open(&path)
            .and_then(|file| file.set_modified(std::time::SystemTime::now()));
        return Ok(path);
    }
    // Anything else under this name is a write that a crash cut short, and is replaced.
    make_room(directory, bytes.len() as u64, budget)?;
    // A partial file must never be visible under the final name, nor survive a power loss
    // there, so the bytes reach the disk before the rename.
    let temporary = directory.join(format!(".{name}.{}", uuid::Uuid::new_v4()));
    let written = std::fs::File::create(&temporary)
        .and_then(|mut file| {
            io::Write::write_all(&mut file, bytes)?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&temporary, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written.map(|()| path)
}

/// Remove the oldest files of `directory` until `incoming` more bytes fit within `budget`.
fn make_room(directory: &Path, incoming: u64, budget: u64) -> io::Result<()> {
    let mut files = Vec::new();
    let mut used = 0_u64;
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let metadata = entry.metadata()?;
        if metadata.is_file() {
            used = used.saturating_add(metadata.len());
            files.push((metadata.modified()?, entry.path(), metadata.len()));
        }
    }
    files.sort();
    for (_, path, size) in files {
        if used.saturating_add(incoming) <= budget {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            used = used.saturating_sub(size);
        }
    }
    Ok(())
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
