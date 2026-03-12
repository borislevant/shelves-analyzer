#!/usr/bin/env python3
"""
pipeline.py — Two-stage supermarket shelf image processing pipeline.

Stage 1 – Crop
    For every subfolder in data/, crop each image to the shelf area only
    and save results to  data/<folder>/cropped/

Stage 2 – Stitch
    For every subfolder whose cropped/ directory was produced by Stage 1,
    stitch all cropped images into a single panorama and save to
    shelves-analyzer/data/images/<folder>.jpg

Usage
-----
    python pipeline.py                          # both stages, all folders
    python pipeline.py --stage crop             # Stage 1 only
    python pipeline.py --stage stitch           # Stage 2 only (uses existing cropped/)
    python pipeline.py --folder dganim          # one specific folder, both stages
    python pipeline.py --folder dganim --stage crop
    python pipeline.py --debug                  # save debug overlays during crop
    python pipeline.py --top 0.08 --bottom 0.12 # manual crop fractions

Extending the pipeline
----------------------
Add Stage 3 (model analysis, planogram comparison, …) by defining a new
run_stage3() function and calling it inside run_pipeline() after Stage 2.
Each stage receives the folder path and the panorama path so you can
chain results naturally.
"""

import argparse
import sys
from pathlib import Path

import cv2

# ── Project paths ─────────────────────────────────────────────────────────────
SCRIPT_DIR  = Path(__file__).parent
DATA_ROOT   = SCRIPT_DIR / "data"
OUTPUT_DIR  = SCRIPT_DIR / "output"
IMAGES_DIR  = SCRIPT_DIR / "shelves-analyzer" / "data" / "images"

# ── Import stage implementations from existing modules ─────────────────────────
# crop.py  → Stage 1
# stitch_panorama.py → Stage 2
from crop import process_folder as _crop_folder          # type: ignore
from stitch_panorama import _process_folder as _stitch_folder  # type: ignore


# ─────────────────────────────────────────────────────────────────────────────
# Stage 1 — Crop shelf images
# ─────────────────────────────────────────────────────────────────────────────

def run_stage1_crop(
    folder: Path,
    *,
    top_pct: float | None = None,
    bottom_pct: float | None = None,
    no_deskew: bool = False,
    save_debug: bool = False,
) -> Path:
    """
    Crop all images in *folder* to the shelf area only.

    Saves cropped images to  <folder>/cropped/
    Returns the path to the cropped directory.
    """
    cropped_dir = folder / "cropped"

    print(f"\n[Stage 1 – Crop]  {folder.name}")
    print(f"  Input  : {folder}")
    print(f"  Output : {cropped_dir}")

    _crop_folder(
        str(folder),
        str(cropped_dir),
        top_pct=top_pct,
        bottom_pct=bottom_pct,
        no_deskew=no_deskew,
        save_debug=save_debug,
    )

    n = len(list(cropped_dir.glob("*.jpg")) + list(cropped_dir.glob("*.jpeg")) +
            list(cropped_dir.glob("*.png")))
    print(f"  Saved {n} cropped image(s) → {cropped_dir}")
    return cropped_dir


# ─────────────────────────────────────────────────────────────────────────────
# Stage 2 — Stitch per folder
# ─────────────────────────────────────────────────────────────────────────────

def run_stage2_stitch(folder: Path, cropped_dir: Path) -> Path:
    """
    Stitch all images in *cropped_dir* into a single panorama.

    Saves the result to  shelves-analyzer/data/images/<folder_name>.jpg
    Returns the path to the panorama file.
    """
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    out_file = IMAGES_DIR / f"{folder.name}.jpg"

    print(f"\n[Stage 2 – Stitch]  {folder.name}")
    print(f"  Input  : {cropped_dir}")
    print(f"  Output : {out_file}")

    _stitch_folder(cropped_dir, out_file)

    return out_file


# ─────────────────────────────────────────────────────────────────────────────
# Pipeline orchestration
# ─────────────────────────────────────────────────────────────────────────────

def _discover_folders(only: str | None) -> list[Path]:
    """Return the list of data subfolders to process."""
    if not DATA_ROOT.exists():
        print(f"ERROR: data root does not exist: {DATA_ROOT}")
        sys.exit(1)

    if only:
        target = DATA_ROOT / only
        if not target.is_dir():
            print(f"ERROR: folder not found: {target}")
            sys.exit(1)
        return [target]

    folders = sorted(p for p in DATA_ROOT.iterdir() if p.is_dir())
    if not folders:
        print(f"No subfolders found in {DATA_ROOT}")
        sys.exit(1)
    return folders


def _has_raw_images(folder: Path) -> bool:
    """Return True if *folder* contains at least one image file."""
    exts = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
    return any(f.suffix.lower() in exts for f in folder.iterdir() if f.is_file())


def run_pipeline(
    *,
    stage: str = "both",          # "crop" | "stitch" | "both"
    only_folder: str | None = None,
    top_pct: float | None = None,
    bottom_pct: float | None = None,
    no_deskew: bool = False,
    save_debug: bool = False,
) -> None:
    """
    Run the full pipeline (or a single stage) across all data folders.

    Parameters
    ----------
    stage        : which stage(s) to execute
    only_folder  : if set, process only this subfolder name under data/
    top_pct      : manual top-crop fraction (0-1); None = automatic
    bottom_pct   : manual bottom-crop fraction (0-1); None = automatic
    no_deskew    : skip tilt correction in Stage 1
    save_debug   : save crop-debug overlay images
    """
    folders = _discover_folders(only_folder)
    print(f"\nFolders to process: {[f.name for f in folders]}")
    print(f"Stage(s)           : {stage}")

    results: list[dict] = []

    for folder in folders:
        entry: dict = {"folder": folder.name, "status": "ok"}

        try:
            # ── Stage 1 ───────────────────────────────────────────────────────
            if stage in ("crop", "both"):
                if not _has_raw_images(folder):
                    print(f"\n[SKIP] {folder.name} – no images in folder")
                    entry["status"] = "skipped"
                    results.append(entry)
                    continue

                cropped_dir = run_stage1_crop(
                    folder,
                    top_pct=top_pct,
                    bottom_pct=bottom_pct,
                    no_deskew=no_deskew,
                    save_debug=save_debug,
                )
                entry["cropped_dir"] = str(cropped_dir)
            else:
                # stitch-only: expect an existing cropped/ directory
                cropped_dir = folder / "cropped"

            # ── Stage 2 ───────────────────────────────────────────────────────
            if stage in ("stitch", "both"):
                if not cropped_dir.is_dir():
                    print(f"\n[SKIP] {folder.name} – no cropped/ directory found")
                    entry["status"] = "skipped"
                    results.append(entry)
                    continue

                pano_path = run_stage2_stitch(folder, cropped_dir)
                entry["panorama"] = str(pano_path)

            # ── Future stages go here ─────────────────────────────────────────
            # e.g. run_stage3_analyze(folder, pano_path)

        except Exception as exc:
            print(f"\n[ERROR] {folder.name}: {exc}")
            entry["status"] = f"error: {exc}"

        results.append(entry)

    # ── Summary ───────────────────────────────────────────────────────────────
    print("\n" + "=" * 60)
    print("  Pipeline summary")
    print("=" * 60)
    for r in results:
        status  = r["status"]
        pano    = r.get("panorama", "—")
        cropped = r.get("cropped_dir", "—")
        print(f"  {r['folder']:<35}  {status}")
        if status == "ok":
            if cropped != "—":
                print(f"    cropped  → {cropped}")
            if pano != "—":
                print(f"    panorama → {pano}")
    print()


# ─────────────────────────────────────────────────────────────────────────────
# CLI
# ─────────────────────────────────────────────────────────────────────────────

def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Shelf image pipeline: crop → stitch → (future stages)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    p.add_argument(
        "--stage",
        choices=["crop", "stitch", "both"],
        default="both",
        help="Which stage(s) to run (default: both)",
    )
    p.add_argument(
        "--folder",
        default=None,
        metavar="NAME",
        help="Process only this subfolder inside data/ (default: all)",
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
        help="Disable tilt correction in Stage 1",
    )
    p.add_argument(
        "--debug", action="store_true",
        help="Save debug overlay images during Stage 1 (crop)",
    )
    return p


def main() -> None:
    args = _build_parser().parse_args()
    run_pipeline(
        stage=args.stage,
        only_folder=args.folder,
        top_pct=args.top,
        bottom_pct=args.bottom,
        no_deskew=args.no_deskew,
        save_debug=args.debug,
    )


if __name__ == "__main__":
    main()
