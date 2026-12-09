//! `rocky-server`: serves the vault in `ROCKY_VAULT` and the web app on
//! `ROCKY_ADDR` (`127.0.0.1:8080` by default). See `rocky_server::Config`
//! for the other settings.

use std::process::ExitCode;

use rocky_server::{Config, app};

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("rocky-server: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let config = Config::from_env()?;
    let addr = std::env::var("ROCKY_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".to_owned());
    let vault = config.vault.display().to_string();
    let secure = config.secure_cookie;
    let router = app(config).await?;
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .map_err(|error| format!("Cannot listen on {addr}: {error}"))?;
    eprintln!("rocky-server: serving {vault} on http://{addr}");
    if secure {
        eprintln!(
            "rocky-server: the session cookie needs HTTPS (a reverse proxy); \
             set ROCKY_SECURE_COOKIE=false to sign in over plain HTTP"
        );
    }
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|error| error.to_string())
}
