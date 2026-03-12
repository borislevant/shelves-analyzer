import cv2
import numpy as np
from pathlib import Path
import sys


# ─────────────────────────────────────────────
# Step 1: Camera tilt correction (Deskew)
# ─────────────────────────────────────────────

def detect_skew_angle(image: np.ndarray) -> float:
    """
    Returns the skew angle of the image in degrees.
    Uses Hough Lines on horizontal edges only.
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 50, 150, apertureSize=3)

    lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 180,
        threshold=100,
        minLineLength=int(image.shape[1] * 0.25),
        maxLineGap=30
    )

    if lines is None:
        return 0.0

    angles = []
    for line in lines:
        x1, y1, x2, y2 = line[0]
        if x2 == x1:
            continue
        angle = np.degrees(np.arctan2(y2 - y1, x2 - x1))
        if -15 < angle < 15:
            angles.append(angle)

    if not angles:
        return 0.0

    return float(np.median(angles))


def deskew(image: np.ndarray, angle: float) -> np.ndarray:
    """Rotates the image to correct skew."""
    if abs(angle) < 0.3:
        return image

    h, w = image.shape[:2]
    cx, cy = w // 2, h // 2

    # Rotate in the opposite direction of the detected tilt
    M = cv2.getRotationMatrix2D((cx, cy), angle, 1.0)

    cos_a = abs(M[0, 0])
    sin_a = abs(M[0, 1])
    new_w = int(h * sin_a + w * cos_a)
    new_h = int(h * cos_a + w * sin_a)

    M[0, 2] += (new_w - w) / 2
    M[1, 2] += (new_h - h) / 2

    rotated = cv2.warpAffine(
        image,
        M,
        (new_w, new_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REPLICATE
    )
    return rotated


# ─────────────────────────────────────────────
# Step 2: Detect horizontal shelf structure
# ─────────────────────────────────────────────

def detect_shelf_lines(image: np.ndarray) -> list[int]:
    """
    Detects likely horizontal shelf lines.

    Method:
    - grayscale + blur
    - edge detection
    - morphology that strengthens horizontal structures
    - build a per-row horizontal-strength profile
    - find strong peaks and merge nearby ones
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape

    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blurred, 50, 150)

    horizontal_kernel = cv2.getStructuringElement(
        cv2.MORPH_RECT, (max(25, w // 20), 3)
    )

    horiz = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, horizontal_kernel)
    horiz = cv2.dilate(horiz, horizontal_kernel, iterations=1)

    profile = horiz.sum(axis=1).astype(np.float32)

    smooth_win = max(9, h // 80)
    if smooth_win % 2 == 0:
        smooth_win += 1

    profile_smooth = cv2.GaussianBlur(
        profile.reshape(-1, 1), (1, smooth_win), 0
    ).ravel()

    margin_top = int(h * 0.05)
    margin_bottom = int(h * 0.95)

    threshold = max(
        profile_smooth.mean() + 0.8 * profile_smooth.std(),
        profile_smooth.max() * 0.25
    )

    ys = np.arange(h)
    candidate_rows = np.where(
        (profile_smooth >= threshold) &
        (ys >= margin_top) &
        (ys <= margin_bottom)
    )[0]

    if len(candidate_rows) == 0:
        return []

    clusters = []
    current = [candidate_rows[0]]

    cluster_gap = max(6, h // 100)
    for y in candidate_rows[1:]:
        if y - current[-1] <= cluster_gap:
            current.append(y)
        else:
            clusters.append(current)
            current = [y]
    clusters.append(current)

    shelf_lines = []
    for cluster in clusters:
        cluster_ys = np.array(cluster)
        weights = profile_smooth[cluster_ys]
        rep_y = int(np.average(cluster_ys, weights=weights))
        strength = float(weights.mean())
        shelf_lines.append((rep_y, strength))

    if not shelf_lines:
        return []

    shelf_lines.sort(key=lambda x: x[0])

    filtered = []
    min_sep = max(20, h // 25)

    for y, strength in shelf_lines:
        if not filtered:
            filtered.append((y, strength))
            continue

        prev_y, prev_strength = filtered[-1]
        if abs(y - prev_y) < min_sep:
            if strength > prev_strength:
                filtered[-1] = (y, strength)
        else:
            filtered.append((y, strength))

    return [y for y, _ in filtered]


def detect_shelf_bounds(image: np.ndarray) -> tuple[int, int]:
    """
    Detects the top and bottom crop bounds so that the result keeps
    only the shelf area and its contents, without ceiling/floor.
    """
    h = image.shape[0]
    lines = detect_shelf_lines(image)

    if len(lines) < 2:
        return int(h * 0.10), int(h * 0.85)

    padding = int(h * 0.025)
    top_y = max(0, lines[0] - padding)
    bottom_y = min(h, lines[-1] + padding)

    if (bottom_y - top_y) < h * 0.35:
        return int(h * 0.10), int(h * 0.85)

    return top_y, bottom_y


# ─────────────────────────────────────────────
# Optional debug preview
# ─────────────────────────────────────────────

def draw_shelf_debug(image: np.ndarray, lines: list[int], top_y: int, bottom_y: int) -> np.ndarray:
    """
    Returns a debug preview image with detected shelf lines and crop bounds.
    """
    preview = image.copy()
    h, w = preview.shape[:2]

    for y in lines:
        cv2.line(preview, (0, y), (w - 1, y), (0, 255, 0), 2)

    cv2.line(preview, (0, top_y), (w - 1, top_y), (255, 0, 0), 3)
    cv2.line(preview, (0, bottom_y), (w - 1, bottom_y), (0, 0, 255), 3)

    cv2.putText(preview, "TOP CROP", (20, max(30, top_y - 10)),
                cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 0, 0), 2, cv2.LINE_AA)
    cv2.putText(preview, "BOTTOM CROP", (20, min(h - 20, bottom_y + 30)),
                cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 255), 2, cv2.LINE_AA)

    return preview


# ─────────────────────────────────────────────
# Main processing function
# ─────────────────────────────────────────────

def process_image(
    input_path: str,
    output_path: str = None,
    top_pct: float = None,
    bottom_pct: float = None,
    no_deskew: bool = False,
    save_debug: bool = False
) -> str:
    """
    Straightens and crops a shelf image.

    Parameters:
        input_path  - source image path
        output_path - output path (default: <name>_cropped.<ext>)
        top_pct     - manually crop from top (0-1)
        bottom_pct  - manually crop from bottom (0-1)
        no_deskew   - if True, skip tilt correction
        save_debug  - if True, save a preview image with detected lines/crop bounds
    """
    img = cv2.imread(input_path)
    if img is None:
        raise FileNotFoundError(f"Cannot load: {input_path}")

    h0, w0 = img.shape[:2]

    if not no_deskew:
        angle = detect_skew_angle(img)
        if abs(angle) >= 0.3:
            print(f"  Deskew angle: {angle:.2f}°")
        img = deskew(img, angle)

    h, w = img.shape[:2]

    if top_pct is not None and bottom_pct is not None:
        top_y = int(h * top_pct)
        bottom_y = int(h * (1 - bottom_pct))
        lines = []
    else:
        lines = detect_shelf_lines(img)
        top_y, bottom_y = detect_shelf_bounds(img)

    cropped = img[top_y:bottom_y, 0:w]

    if output_path is None:
        p = Path(input_path)
        output_path = str(p.parent / f"{p.stem}_cropped{p.suffix}")

    cv2.imwrite(output_path, cropped)

    if save_debug:
        p = Path(output_path)
        debug_path = str(p.parent / f"{p.stem}_debug{p.suffix}")
        debug_img = draw_shelf_debug(img, lines, top_y, bottom_y)
        cv2.imwrite(debug_path, debug_img)

    if lines:
        print(f"  Detected shelf lines: {lines}")

    print(
        f"[OK] {Path(input_path).name}  =>  {Path(output_path).name}  "
        f"({w0}x{h0}  ->  {w}x{bottom_y - top_y}  [crop: {top_y}-{bottom_y}])"
    )

    return output_path


def process_folder(
    folder: str,
    output_folder: str = None,
    top_pct: float = None,
    bottom_pct: float = None,
    no_deskew: bool = False,
    save_debug: bool = False
):
    """Processes all images in a folder."""
    folder_path = Path(folder)
    extensions = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}

    images = [f for f in folder_path.iterdir() if f.suffix.lower() in extensions]
    if not images:
        print("No images found in the folder.")
        return

    out_dir = Path(output_folder) if output_folder else folder_path / "cropped"
    out_dir.mkdir(exist_ok=True)

    for img_path in sorted(images):
        out_path = str(out_dir / img_path.name)
        try:
            process_image(
                str(img_path),
                out_path,
                top_pct,
                bottom_pct,
                no_deskew,
                save_debug
            )
        except Exception as e:
            print(f"[ERROR] {img_path.name}: {e}")


def process_all_subfolders(
    root: str,
    top_pct: float = None,
    bottom_pct: float = None,
    no_deskew: bool = False,
    save_debug: bool = False
):
    """Processes all images in every subfolder of root."""
    root_path = Path(root)
    extensions = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}

    subfolders = sorted([d for d in root_path.iterdir() if d.is_dir()])
    if not subfolders:
        print("No subfolders found.")
        return

    for subfolder in subfolders:
        images = [f for f in subfolder.iterdir() if f.suffix.lower() in extensions]
        if not images:
            print(f"[SKIP] {subfolder.name} – no images")
            continue
        print(f"\n── {subfolder.name} ({len(images)} images) ──")
        process_folder(str(subfolder), None, top_pct, bottom_pct, no_deskew, save_debug)


# ─────────────────────────────────────────────
# Command-line execution
# ─────────────────────────────────────────────

if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(
        description="Straighten and crop supermarket shelf images so only the shelves and their contents remain"
    )
    parser.add_argument(
        "input",
        help="Path to a single image or a folder"
    )
    parser.add_argument(
        "-o", "--output", default=None,
        help="Output path (file or folder)"
    )
    parser.add_argument(
        "--top", type=float, default=None,
        help="Manual crop from top, e.g. 0.08 = 8%% (default: automatic)"
    )
    parser.add_argument(
        "--bottom", type=float, default=None,
        help="Manual crop from bottom, e.g. 0.12 = 12%% (default: automatic)"
    )
    parser.add_argument(
        "--no-deskew", action="store_true",
        help="Disable tilt correction"
    )
    parser.add_argument(
        "--debug", action="store_true",
        help="Save debug preview image with detected shelf lines and crop bounds"
    )

    args = parser.parse_args()
    target = Path(args.input)

    if target.is_dir():
        subfolders = [d for d in target.iterdir() if d.is_dir()]
        if subfolders and args.output is None:
            process_all_subfolders(
                str(target),
                args.top,
                args.bottom,
                args.no_deskew,
                args.debug
            )
        else:
            process_folder(
                str(target),
                args.output,
                args.top,
                args.bottom,
                args.no_deskew,
                args.debug
            )
    elif target.is_file():
        process_image(
            str(target),
            args.output,
            args.top,
            args.bottom,
            args.no_deskew,
            args.debug
        )
    else:
        print(f"Error: '{args.input}' does not exist.")
        sys.exit(1)