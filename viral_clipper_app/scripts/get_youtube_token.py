"""Локальный одноразовый скрипт для получения YT_REFRESH_TOKEN через OAuth2."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv, set_key
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = ["https://www.googleapis.com/auth/youtube.upload"]


def main() -> None:
    load_dotenv()

    client_id = os.getenv("YT_CLIENT_ID") or input("Введите YT_CLIENT_ID: ").strip()
    client_secret = os.getenv("YT_CLIENT_SECRET") or input("Введите YT_CLIENT_SECRET: ").strip()

    if not client_id or not client_secret:
        raise SystemExit("Необходимо указать YT_CLIENT_ID и YT_CLIENT_SECRET.")

    client_config = {
        "installed": {
            "client_id": client_id,
            "client_secret": client_secret,
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": ["http://localhost"],
        }
    }

    flow = InstalledAppFlow.from_client_config(client_config, scopes=SCOPES)
    creds = flow.run_local_server(
        port=0,
        access_type="offline",
        prompt="consent",
    )

    if not creds.refresh_token:
        raise SystemExit(
            "Google не вернул refresh_token. Отзовите доступ приложения в настройках "
            "Google-аккаунта (https://myaccount.google.com/permissions) и повторите запуск."
        )

    env_path = Path(".env")
    if not env_path.exists():
        env_path.write_text("", encoding="utf-8")

    set_key(str(env_path), "YT_CLIENT_ID", client_id)
    set_key(str(env_path), "YT_CLIENT_SECRET", client_secret)
    set_key(str(env_path), "YT_REFRESH_TOKEN", creds.refresh_token)
    os.environ["YT_REFRESH_TOKEN"] = creds.refresh_token

    print("\nYT_REFRESH_TOKEN успешно получен и сохранён в .env.")
    print("Добавьте это значение в GitHub Secrets как YT_REFRESH_TOKEN:\n")
    print(creds.refresh_token)


if __name__ == "__main__":
    main()
