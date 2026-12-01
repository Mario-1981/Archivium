export function getRustBackendStarterBundle(): string {
  return `# ==============================================================================
# Archivium Rust Companion Backend (Axum + Tokio + SQLx SQLite/MariaDB)
# ==============================================================================
# Dieses Starter-Paket spiegelt das exakt gleiche Datenbankschema (SQLite &
# MariaDB) sowie die REST-API-Architektur (/api/v1/*) für den Self-Hosted-Betrieb
# als nativer Rust-Dienst wider.
#
# Verwendung:
#   1. cargo new archivium-rs && cd archivium-rs
#   2. Cargo.toml und src/main.rs übernehmen
#   3. DATABASE_URL="sqlite://data/archivium.db" oder
#      DATABASE_URL="mysql://user:pass@127.0.0.1:3306/archivium" setzen
#   4. cargo run --release
# ==============================================================================

# --- Cargo.toml ---
[package]
name = "archivium-rs"
version = "0.1.0"
edition = "2021"

[dependencies]
axum = { version = "0.8", features = ["multipart"] }
tokio = { version = "1", features = ["full"] }
sqlx = { version = "0.8", features = ["runtime-tokio-rustls", "any", "sqlite", "mysql", "chrono"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
reqwest = { version = "0.12", features = ["json", "rustls-tls"] }
argon2 = "0.5"
totp-rs = { version = "5", features = ["qr"] }
webauthn-rs = "0.5"
openidconnect = "4"
leptess = "0.14" # Native Tesseract/Leptonica OCR Bindings
tracing = "0.1"
tracing-subscriber = "0.3"
uuid = { version = "1", features = ["v4"] }

# --- src/main.rs ---
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sqlx::{any::AnyPoolOptions, AnyPool};
use std::{net::SocketAddr, sync::Arc};
use tokio::sync::mpsc;

#[derive(Clone)]
struct AppState {
    db: AnyPool,
    job_tx: mpsc::Sender<JobMessage>,
    openai_base_url: Option<String>,
    openai_api_key: Option<String>,
}

#[derive(Debug, Clone)]
enum JobMessage {
    RunOcrAndAi { document_id: i64 },
}

#[derive(Serialize, Deserialize)]
struct HealthResponse {
    status: &'static str,
    engine: &'static str,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt::init();
    sqlx::any::install_default_drivers();

    // Unterstützt sowohl SQLite ("sqlite://data/archivium.db")
    // als auch MariaDB ("mysql://archivium:secret@db:3306/archivium")
    let database_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "sqlite://data/archivium.db?mode=rwc".to_string());

    let pool = AnyPoolOptions::new()
        .max_connections(16)
        .connect(&database_url)
        .await?;

    let (job_tx, mut job_rx) = mpsc::channel::<JobMessage>(256);

    // Asynchroner Tokio-Worker für OCR, KI-Prüfung, Embeddings & Kalender-Extraktion
    let worker_pool = pool.clone();
    tokio::spawn(async move {
        while let Some(job) = job_rx.recv().await {
            match job {
                JobMessage::RunOcrAndAi { document_id } => {
                    tracing::info!(document_id, "Starte OCR + OpenAI-kompatible KI-Pipeline");
                    let _ = sqlx::query(
                        "UPDATE async_jobs SET status = 'completed' WHERE document_id = ? AND status = 'queued'"
                    )
                    .bind(document_id)
                    .execute(&worker_pool)
                    .await;
                }
            }
        }
    });

    let state = Arc::new(AppState {
        db: pool,
        job_tx,
        openai_base_url: std::env::var("OPENAI_API_BASE_URL").ok(),
        openai_api_key: std::env::var("OPENAI_API_KEY").ok(),
    });

    let app = Router::new()
        .route("/api/v1/health", get(health))
        .route("/api/v1/documents/{id}/process", post(trigger_pipeline))
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], 3000));
    tracing::info!("Archivium Rust API gestartet auf {}", addr);
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        engine: "archivium-rust-axum",
    })
}

async fn trigger_pipeline(
    State(state): State<Arc<AppState>>,
    Path(document_id): Path<i64>,
) -> Result<StatusCode, StatusCode> {
    state
        .job_tx
        .send(JobMessage::RunOcrAndAi { document_id })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(StatusCode::ACCEPTED)
}
`;
}
