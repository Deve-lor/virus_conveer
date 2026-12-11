"""CLI-точка входа для запуска пакета `python -m viral_clipper`."""

from __future__ import annotations

import logging
import sys

from .config import AppConfig
from .pipeline import ViralPipeline


def configure_logging() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=[logging.StreamHandler(sys.stdout)],
    )


def main() -> int:
    configure_logging()
    config = AppConfig.from_env()
    pipeline = ViralPipeline(config)
    pipeline.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
