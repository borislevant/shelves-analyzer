"""
stages/analyze.py — Stage 3: LLM shelf audit via shelves-analyzer CLI.

Calls shelves-analyzer/analyze_cli.js as a subprocess so the Node.js
runtime handles the LLM API calls while Python orchestrates the pipeline.
Writes the JSON result to output_path and returns it as a dict.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

# ── Paths ──────────────────────────────────────────────────────────────────────
_SCRIPT_DIR    = Path(__file__).parent.parent
_ANALYZER_DIR  = _SCRIPT_DIR / "shelves-analyzer"
_CLI_SCRIPT    = _ANALYZER_DIR / "analyze_cli.js"
_PLANOGRAM_DIR = _ANALYZER_DIR / "data" / "planogram_json"


def _find_planogram(shelf_name: str) -> Path | None:
    """Return the planogram JSON path for *shelf_name*, or None if absent."""
    candidate = _PLANOGRAM_DIR / f"{shelf_name}_planogram.json"
    return candidate if candidate.exists() else None


def run(
    shelf_name: str,
    panorama_path: Path,
    output_path: Path,
    *,
    provider: str = "gemini",
    no_cache: bool = False,
) -> dict:
    """
    Run the LLM shelf audit for a single panorama image.

    Parameters
    ----------
    shelf_name    : Name of the shelf folder (used for planogram lookup and logging).
    panorama_path : Absolute path to the stitched panorama JPEG.
    output_path   : Where to write analysis.json.
    provider      : LLM provider — "openai", "gemini", or "claude".
    no_cache      : If True, bypasses the 72-hour result cache.

    Returns
    -------
    dict  — Parsed contents of the written analysis.json.

    Raises
    ------
    FileNotFoundError      if panorama_path does not exist.
    subprocess.CalledProcessError if Node exits with a non-zero code.
    """
    if not panorama_path.exists():
        raise FileNotFoundError(f"Panorama not found: {panorama_path}")

    # Ensure the Node CLI script exists
    if not _CLI_SCRIPT.exists():
        raise FileNotFoundError(
            f"analyze_cli.js not found at {_CLI_SCRIPT}.\n"
            "This file should be created as part of the pipeline setup."
        )

    print(f"\n[Stage 3 – Analyze]  {shelf_name}  (provider={provider})")
    print(f"  Input  : {panorama_path}")
    print(f"  Output : {output_path}")

    planogram = _find_planogram(shelf_name)
    if planogram:
        print(f"  Planogram: {planogram}")
    else:
        print(f"  Planogram: none (proceeding without planogram reference)")

    # ── Build subprocess command ───────────────────────────────────────────────
    cmd = [
        "node",
        str(_CLI_SCRIPT),
        "--image",    str(panorama_path.resolve()),
        "--output",   str(output_path.resolve()),
        "--provider", provider,
    ]
    if planogram:
        cmd += ["--planogram", str(planogram.resolve())]
    if no_cache:
        cmd += ["--no-cache"]

    # ── Run (cwd=shelves-analyzer/ so dotenv and cache paths resolve correctly) ─
    try:
        subprocess.run(
            cmd,
            cwd=str(_ANALYZER_DIR),
            check=True,
            env={**os.environ},   # pass through shell env (API keys, etc.)
        )
    except FileNotFoundError:
        print(
            "\n[ERROR] 'node' not found. Make sure Node.js is installed and on PATH.",
            file=sys.stderr,
        )
        raise
    except subprocess.CalledProcessError as exc:
        print(
            f"\n[ERROR] analyze_cli.js exited with code {exc.returncode}",
            file=sys.stderr,
        )
        raise

    # ── Parse and return result ────────────────────────────────────────────────
    result = json.loads(output_path.read_text(encoding="utf-8"))

    missing   = result.get("result", {}).get("totals", {}).get("missing_units_estimate", "?")
    messiness = result.get("result", {}).get("messiness", {}).get("score_0_100", "?")
    level     = result.get("result", {}).get("messiness", {}).get("level", "?")
    cached    = " (cached)" if result.get("diagnostics", {}).get("cache_hit") else ""
    print(f"  Done — missing={missing}  messiness={messiness}/100 ({level}){cached}")

    return result
