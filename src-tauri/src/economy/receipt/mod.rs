//! Receipts have one foreground, laid out and rasterized exclusively on the CPU.
//! The editor moves its photograph under this same transparent PNG.
mod layout;

#[cfg(any(dev, test))]
use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine};
use resvg::tiny_skia::{Color, FilterQuality, Pixmap, PixmapPaint, Transform};
use serde::{Deserialize, Serialize};

use crate::core::i18n::Language;

#[derive(Deserialize)]
pub(crate) struct Receipt {
    language: Language,
    context: String,
    title: String,
    stamp: String,
    folio: String,
    base: i64,
    players: u32,
    #[serde(default)]
    subtitle: String,
    #[serde(default)]
    audit: bool,
    #[serde(default)]
    deposit: bool,
    #[serde(default)]
    headings: Option<AuditHeadings>,
    total: i64,
    summary: Vec<Entry>,
    payouts: Vec<Payout>,
    pending: String,
}

#[derive(Deserialize)]
struct AuditHeadings {
    pending: String,
    players: String,
    silver: String,
    items: String,
    detail: String,
}

#[derive(Deserialize)]
struct Entry {
    #[serde(default, rename = "showZero")]
    show_zero: bool,
    label: String,
    amount: i64,
}

#[derive(Deserialize)]
struct Payout {
    name: String,
    badge: String,
    #[serde(default)]
    pending: String,
    attention: bool,
    #[serde(default)]
    silver: i64,
    #[serde(default)]
    missing: Vec<String>,
    amount: i64,
}

#[derive(Deserialize)]
pub(crate) struct Artwork {
    src: String,
    frame: Frame,
    safe: SafeArea,
}

#[derive(Deserialize)]
struct Frame {
    x: f32,
    y: f32,
    zoom: f32,
}

#[derive(Deserialize)]
struct SafeArea {
    top: f32,
    height: f32,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    png: String,
    layout: layout::Layout,
}

fn decode_art(bytes: &[u8]) -> Result<Pixmap, String> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Pixmap::decode_png(bytes).map_err(|e| e.to_string());
    }
    let mut decoder = jpeg_decoder::Decoder::new(bytes);
    decoder.set_max_decoding_buffer_size(32 * 1024 * 1024);
    let rgb = decoder.decode().map_err(|e| e.to_string())?;
    let info = decoder.info().ok_or("JPEG")?;
    if info.pixel_format != jpeg_decoder::PixelFormat::RGB24 {
        return Err("RGB".into());
    }
    let mut photo = Pixmap::new(info.width.into(), info.height.into()).ok_or("JPEG")?;
    for (out, pixel) in photo
        .data_mut()
        .as_chunks_mut::<4>().0.iter_mut()
        .zip(rgb.as_chunks::<3>().0)
    {
        *out = [pixel[0], pixel[1], pixel[2], 255];
    }
    Ok(photo)
}

// Identical safe-rectangle cover and pan math to computeBannerDrawRect.
// Scale only the draw transform. Even a full CTA image needs one output buffer.
fn composite(mut layer: Pixmap, art: &Artwork, bytes: &[u8]) -> Result<Vec<u8>, String> {
    if ![art.frame.x, art.frame.y, art.frame.zoom, art.safe.top, art.safe.height]
        .iter().all(|v| v.is_finite())
    {
        return Err("Invalid frame".into());
    }
    let image = decode_art(bytes)?;
    let (w, h) = (layer.width() as f32, layer.height() as f32);
    let (iw, ih) = (image.width() as f32, image.height() as f32);
    let safe = art.safe.height.clamp(0.5, 1.);
    let top = art.safe.top.clamp(0., 1. - safe);
    let scale = (w / iw).max(h / (ih * safe)) * art.frame.zoom.clamp(1., 2.5);
    let dx = -(iw * scale - w).max(0.) * art.frame.x.clamp(0., 100.) / 100.;
    let dy =
        -(ih * scale * safe - h).max(0.) * art.frame.y.clamp(0., 100.) / 100. - ih * scale * top;
    layer.draw_pixmap(
        0,
        0,
        image.as_ref(),
        &PixmapPaint {
            quality: FilterQuality::Bicubic,
            blend_mode: resvg::tiny_skia::BlendMode::DestinationOver,
            ..Default::default()
        },
        Transform::from_row(scale, 0., 0., scale, dx, dy),
        None,
    );
    // The catalog also contains a transparent PNG.
    layer.fill_rect(
        resvg::tiny_skia::Rect::from_xywh(0., 0., w, h).ok_or("PNG")?,
        &resvg::tiny_skia::Paint {
            shader: resvg::tiny_skia::Shader::SolidColor(Color::from_rgba8(15, 15, 19, 255)),
            blend_mode: resvg::tiny_skia::BlendMode::DestinationOver,
            ..Default::default()
        },
        Transform::identity(),
        None,
    );
    layer.encode_png().map_err(|e| e.to_string())
}

fn catalog_path(src: &str) -> Result<&str, String> {
    let file = src
        .strip_prefix("/assets/banners/")
        .ok_or("Fondo no válido")?;
    if !(file.starts_with("banner-") || file.starts_with("wallpaper-"))
        || !(file.ends_with(".jpg") || file.ends_with(".png"))
        || file.len() > 96
        || !file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
    {
        return Err("Fondo no válido".into());
    }
    Ok(src.trim_start_matches('/'))
}

#[tauri::command]
pub(crate) async fn cmd_preview_receipt(receipt: Receipt) -> Result<Preview, String> {
    tokio::task::spawn_blocking(move || {
        let (layer, layout) = layout::foreground(&receipt)?;
        let png = STANDARD.encode(layer.encode_png().map_err(|e| e.to_string())?);
        Ok(Preview { png, layout })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn cmd_export_receipt(
    app: tauri::AppHandle,
    receipt: Receipt,
    art: Artwork,
    save: bool,
) -> Result<tauri::ipc::Response, String> {
    tokio::task::spawn_blocking(move || {
        let path = catalog_path(&art.src)?;
        // Development uses the same source assets as Vite, even before a first build.
        #[cfg(dev)]
        let bytes = std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../public")
                .join(path),
        )
        .map_err(|e| e.to_string())?;
        #[cfg(not(dev))]
        let asset = app
            .asset_resolver()
            .get(path.to_owned())
            .ok_or("Fondo no disponible")?;
        #[cfg(not(dev))]
        let bytes = asset.bytes();
        let (layer, _) = layout::foreground(&receipt)?;
        let png = composite(layer, &art, bytes.as_ref())?;
        if save {
            let folder = crate::storage::exports::save_export(&app, Some(&receipt.folio), &png)
                .map_err(|e| e.to_string())?;
            return Ok(tauri::ipc::Response::new(folder.as_bytes().to_vec()));
        }
        Ok(tauri::ipc::Response::new(png))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests;
