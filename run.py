#!/usr/bin/env python3
"""
run.py — Complete supermarket shelf analysis pipeline.

Stages
------
  1 – crop     Crop raw images to shelf area only
  2 – stitch   Stitch cropped images into a single panorama
                 (single-image folders: cropped image is copied directly)
  3 – analyze  LLM audit of the panorama (OpenAI / Gemini / Claude)
  4 – report   Generate a self-contained HTML visual report

Outputs per shelf
-----------------
  data/<shelf>/cropped/                             Stage 1: cropped individual images
  shelves-analyzer/data/images/<shelf>.jpg          Stage 2: stitched panorama
  outputs/<shelf>/analysis.json                     Stage 3: LLM audit result
  outputs/<shelf>/report.html                       Stage 4: visual HTML report (open in any browser)

Usage
-----
  python run.py                              # all shelves, all stages
  python run.py --folder cakes               # one shelf
  python run.py --provider openai            # choose LLM provider
  python run.py --no-cache                   # bypass the 72-hour LLM result cache
  python run.py --skip-crop                  # skip Stage 1 (use existing cropped/)
  python run.py --skip-stitch                # skip Stage 2 (use existing shelves-analyzer/data/images/<shelf>.jpg)
  python run.py --skip-analyze               # skip Stage 3 (use existing analysis.json)
  python run.py --debug                      # save crop debug overlays
  python run.py --top 0.08 --bottom 0.12    # manual crop fractions
"""

import argparse
import shutil
import sys
from pathlib import Path

# ── Project paths ──────────────────────────────────────────────────────────────
SCRIPT_DIR  = Path(__file__).parent
DATA_ROOT   = SCRIPT_DIR / "data"
OUTPUTS_DIR = SCRIPT_DIR / "outputs"
IMAGES_DIR  = SCRIPT_DIR / "shelves-analyzer" / "data" / "images"

_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}

# ── Import existing stage implementations ──────────────────────────────────────
# pipeline.py  → Stage 1 (crop)
# stitch_panorama.py → Stage 2 (stitch)  — called directly so we control out_file
from pipeline         import run_stage1_crop                          # type: ignore
from stitch_panorama  import _process_folder as _stitch_folder        # type: ignore
import stages.analyze as _analyze_stage
import stages.report  as _report_stage


# ── Helpers ────────────────────────────────────────────────────────────────────

def _count_raw_images(folder: Path) -> int:
    """Count image files directly inside *folder* (non-recursive)."""
    return sum(
        1 for f in folder.iterdir()
        if f.is_file() and f.suffix.lower() in _EXTS
    )


def _has_images(folder: Path) -> bool:
    return _count_raw_images(folder) > 0


def _discover_folders(only: str | None) -> list[Path]:
    if not DATA_ROOT.exists():
        print(f"ERROR: data directory not found: {DATA_ROOT}", file=sys.stderr)
        sys.exit(1)
    if only:
        target = DATA_ROOT / only
        if not target.is_dir():
            print(f"ERROR: folder not found: {target}", file=sys.stderr)
            sys.exit(1)
        return [target]
    folders = sorted(p for p in DATA_ROOT.iterdir() if p.is_dir())
    if not folders:
        print(f"No subfolders found in {DATA_ROOT}", file=sys.stderr)
        sys.exit(1)
    return folders


def _active_stages(
    *,
    skip_crop: bool,
    skip_stitch: bool,
    skip_analyze: bool,
) -> set[str]:
    stages = {"crop", "stitch", "analyze", "report"}
    if skip_crop:    stages.discard("crop")
    if skip_stitch:  stages.discard("stitch")
    if skip_analyze: stages.discard("analyze")
    return stages


# ── Per-shelf orchestration ────────────────────────────────────────────────────

def _run_shelf(
    folder: Path,
    *,
    stages: set[str],
    provider: str,
    no_cache: bool,
    top_pct: float | None,
    bottom_pct: float | None,
    no_deskew: bool,
    save_debug: bool,
) -> dict:
    shelf_name    = folder.name
    out_dir       = OUTPUTS_DIR / shelf_name
    out_dir.mkdir(parents=True, exist_ok=True)
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)

    cropped_dir   = folder / "cropped"
    pano_path     = IMAGES_DIR / f"{shelf_name}.jpg"
    analysis_path = out_dir / "analysis.json"
    report_path   = out_dir / "report.html"

    entry: dict = {"folder": shelf_name, "status": "ok"}

    # ── Stage 1: Crop ──────────────────────────────────────────────────────────
    if "crop" in stages:
        if not _has_images(folder):
            print(f"\n[SKIP] {shelf_name} – no raw images in folder")
            entry["status"] = "skipped"
            return entry

        run_stage1_crop(
            folder,
            top_pct=top_pct,
            bottom_pct=bottom_pct,
            no_deskew=no_deskew,
            save_debug=save_debug,
        )
        entry["cropped_dir"] = str(cropped_dir)

    # ── Stage 2: Stitch (or copy for single-image folders) ────────────────────
    if "stitch" in stages:
        if not cropped_dir.is_dir() or not any(
            f.is_file() and f.suffix.lower() in _EXTS
            for f in cropped_dir.iterdir()
        ):
            print(f"\n[SKIP] {shelf_name} – no cropped images found at {cropped_dir}")
            entry["status"] = "skipped"
            return entry

        n_raw = _count_raw_images(folder)
        # stitch_out is the working path inside outputs/<shelf>/; debug step
        # folders from stitch_panorama.py are placed next to this file so they
        # stay in outputs/ and do NOT pollute the GUI images folder.
        stitch_out = out_dir / "panorama.jpg"
        if n_raw <= 1:
            # Single-image folder: no stitching needed, just copy the cropped file
            src = next(
                f for f in sorted(cropped_dir.iterdir())
                if f.is_file() and f.suffix.lower() in _EXTS
            )
            shutil.copy2(src, stitch_out)
            print(f"\n[Stage 2 – Copy]  {shelf_name}  (single image)")
            print(f"  {src.name}  →  {stitch_out}")
        else:
            print(f"\n[Stage 2 – Stitch]  {shelf_name}  ({n_raw} images)")
            print(f"  Input  : {cropped_dir}")
            print(f"  Output : {stitch_out}")
            _stitch_folder(cropped_dir, stitch_out)
        # Copy result into the GUI images folder as <shelf_name>.jpg
        shutil.copy2(stitch_out, pano_path)
        print(f"  Copied : {stitch_out.name}  →  {pano_path}")

        entry["panorama"] = str(pano_path)

    # ── Stage 3: Analyze ───────────────────────────────────────────────────────
    if "analyze" in stages:
        if not pano_path.exists():
            print(
                f"\n[SKIP] {shelf_name} – panorama not found: {pano_path}\n"
                f"  Run with --skip-analyze or ensure Stage 2 has completed."
            )
            entry["status"] = "skipped"
            return entry

        _analyze_stage.run(
            shelf_name,
            pano_path,
            analysis_path,
            provider=provider,
            no_cache=no_cache,
        )
        entry["analysis"] = str(analysis_path)

    # ── Stage 4: Report ────────────────────────────────────────────────────────
    if "report" in stages:
        if not analysis_path.exists():
            print(
                f"\n[SKIP] {shelf_name} – analysis.json not found: {analysis_path}\n"
                f"  Run with --skip-analyze=False or ensure Stage 3 has completed."
            )
            entry["status"] = "skipped"
            return entry

        _report_stage.run(shelf_name, pano_path, analysis_path, report_path)
        entry["report"] = str(report_path)

    return entry


# ── Pipeline orchestration ─────────────────────────────────────────────────────

def run_pipeline(
    *,
    only_folder: str | None = None,
    stages: set[str],
    provider: str = "gemini",
    no_cache: bool = False,
    top_pct: float | None = None,
    bottom_pct: float | None = None,
    no_deskew: bool = False,
    save_debug: bool = False,
) -> None:
    folders = _discover_folders(only_folder)

    print(f"\n{'='*60}")
    print("  Shelf Analysis Pipeline")
    print(f"{'='*60}")
    print(f"  Folders  : {[f.name for f in folders]}")
    print(f"  Stages   : {sorted(stages)}")
    print(f"  Provider : {provider}")
    print(f"  Output   : {OUTPUTS_DIR}")
    print()

    results: list[dict] = []

    for folder in folders:
        sep = "─" * 60
        print(f"\n{sep}")
        print(f"  Processing shelf: {folder.name}")
        print(sep)
        try:
            entry = _run_shelf(
                folder,
                stages=stages,
                provider=provider,
                no_cache=no_cache,
                top_pct=top_pct,
                bottom_pct=bottom_pct,
                no_deskew=no_deskew,
                save_debug=save_debug,
            )
        except KeyboardInterrupt:
            print("\nInterrupted by user.")
            raise
        except Exception as exc:
            print(f"\n[ERROR] {folder.name}: {exc}", file=sys.stderr)
            entry = {"folder": folder.name, "status": f"error: {exc}"}

        results.append(entry)

    # ── Summary table ──────────────────────────────────────────────────────────
    print(f"\n{'='*60}")
    print("  Pipeline summary")
    print(f"{'='*60}")
    for r in results:
        status = r["status"]
        icon   = "✓" if status == "ok" else "✗" if "error" in status else "–"
        print(f"  {icon}  {r['folder']:<30}  {status}")
        for key, label in (
            ("cropped_dir", "cropped →"),
            ("panorama",    "panorama →"),
            ("analysis",    "analysis →"),
            ("report",      "report   →"),
        ):
            if key in r:
                print(f"       {label:<12} {r[key]}")
    print()


# ── CLI ────────────────────────────────────────────────────────────────────────

def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Shelf analysis pipeline: crop → stitch → LLM audit → HTML report",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    p.add_argument(
        "--folder", default=None, metavar="NAME",
        help="Process only this subfolder inside data/ (default: all)",
    )
    p.add_argument(
        "--provider", default="gemini",
        choices=["openai", "gemini", "claude"],
        help="LLM provider for Stage 3 analysis (default: gemini)",
    )
    p.add_argument(
        "--top", type=float, default=None, metavar="FRAC",
        help="Manual top-crop fraction, e.g. 0.08 (default: automatic)",
    )
    p.add_argument(
        "--bottom", type=float, default=None, metavar="FRAC",
        help="Manual bottom-crop fraction, e.g. 0.12 (default: automatic)",
    )
    p.add_argument(
        "--no-deskew", action="store_true",
        help="Disable tilt correction during Stage 1 (crop)",
    )
    p.add_argument(
        "--debug", action="store_true",
        help="Save crop-debug overlay images during Stage 1",
    )
    p.add_argument(
        "--no-cache", action="store_true",
        help="Bypass the 72-hour LLM result cache during Stage 3",
    )
    p.add_argument(
        "--skip-crop", action="store_true",
        help="Skip Stage 1 — use existing data/<shelf>/cropped/",
    )
    p.add_argument(
        "--skip-stitch", action="store_true",
        help="Skip Stage 2 — use existing outputs/<shelf>/panorama.jpg",
    )
    p.add_argument(
        "--skip-analyze", action="store_true",
        help="Skip Stage 3 — use existing outputs/<shelf>/analysis.json",
    )
    return p


def main() -> None:
    args = _build_parser().parse_args()
    stages = _active_stages(
        skip_crop=args.skip_crop,
        skip_stitch=args.skip_stitch,
        skip_analyze=args.skip_analyze,
    )
    run_pipeline(
        only_folder=args.folder,
        stages=stages,
        provider=args.provider,
        no_cache=args.no_cache,
        top_pct=args.top,
        bottom_pct=args.bottom,
        no_deskew=args.no_deskew,
        save_debug=args.debug,
    )


if __name__ == "__main__":
    main()
