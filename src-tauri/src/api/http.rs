use reqwest::{header, Response};
use serde::Deserialize;

pub(super) fn de_vec_skip_invalid<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    let opt = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(serde_json::Value::Array(items)) = opt else {
        return Ok(Vec::new());
    };
    Ok(items
        .into_iter()
        .filter_map(|v| serde_json::from_value::<T>(v).ok())
        .collect())
}

pub(crate) fn json_headers() -> header::HeaderMap {
    let mut headers = header::HeaderMap::new();
    headers.insert(
        header::ACCEPT,
        header::HeaderValue::from_static("application/json"),
    );
    headers
}

/// Bound the decompressed bytes, including chunked responses. Do not copy
/// third-party error pages or request URLs into user-facing diagnostics.
pub(crate) async fn json_bytes(
    mut response: Response,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    const INVALID: &str = "Respuesta incompleta. Inténtalo más tarde.";
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("Muchas consultas seguidas. Espera unos segundos.");
    }
    if !response.status().is_success() {
        return Err("Servicio no disponible temporalmente.");
    }
    let mut data = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(|_| INVALID)? {
        if bytes.len() > limit.saturating_sub(data.len()) {
            return Err(INVALID);
        }
        data.extend_from_slice(&bytes);
    }
    if !matches!(data.trim_ascii_start().first(), Some(b'[' | b'{')) {
        return Err(INVALID);
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http;

    #[tokio::test]
    async fn rejects_empty_html_rate_limits_and_oversized_bodies_without_echoing_content() {
        for (status, body) in [
            (200, ""),
            (200, " \n<html>private"),
            (503, "private"),
            (429, "{}"),
            (200, "[1234567]"),
        ] {
            let response = http::Response::builder()
                .status(status)
                .body(body)
                .unwrap()
                .into();
            let error = json_bytes(response, 8).await.unwrap_err();
            assert!(!error.contains("private"));
            assert_eq!(error.contains("consultas"), status == 429);
        }
        let response = http::Response::new(" \n[]").into();
        assert_eq!(json_bytes(response, 4).await.unwrap(), b" \n[]");
    }
}
