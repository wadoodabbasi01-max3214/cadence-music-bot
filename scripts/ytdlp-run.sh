#!/usr/bin/env bash
# Linux/macOS launcher for the yt-dlp cache wrapper (see scripts/ytdlp-run.mjs).
exec node "$(cd "$(dirname "$0")" && pwd)/ytdlp-run.mjs" "$@"
