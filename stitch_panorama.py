#!/usr/bin/env python3
"""
Panorama stitching script for supermarket shelf images.

Pipeline:
  1. Load images in sorted (left-to-right) order
  2. Straighten each image using Hough line detection on shelf edges
  3. Normalize lighting by histogram-matching all images to the middle one
  4. Stitch into panorama using scan-specific affine registration
     (SIFT/AKAZE features + robust affine estimation + seam-aware blending)
  5. Crop black borders
  6. Save result

Usage:
    python stitch_panorama.py [input_dir] [output_file]

Defaults:
    input_dir  = data/dganim
    output_file = output/panorama.jpg
"""

import os
import sys
from pathlib import Path

import cv2
import numpy as np

# ── Paths ────────────────────────────────────────────────────────────────────
SCRIPT_DIR = Path(__file__).parent
DATA_ROOT  = SCRIPT_DIR / "data"        # parent of all shelf folders
OUTPUT_DIR = SCRIPT_DIR / "output"

# Legacy single-folder defaults (used only when called with explicit args)
DATA_DIR   = DATA_ROOT / "chatif_dganim"
OUTPUT_FILE = OUTPUT_DIR / "panorama_chatif_dganim.jpg"

# ── Tunable parameters ───────────────────────────────────────────────────────
# Scale factor applied before feature detection/stitching (saves memory & time)
PROCESS_SCALE = 0.5
FEATURE_SCALE = 0.5
OVERLAP_FRACTION = 0.45
MIN_FEATURE_MATCHES = 18
MAX_PAIR_ROTATION_DEG = 7.5
MAX_PAIR_SCALE_DELTA = 0.25
MAX_VERTICAL_SHIFT_RATIO = 0.08   # hard-reject guard (secondary, after soft-clamp)

# Shelf-region margins: exclude ceiling/floor from feature matching & rectification
SHELF_TOP_MARGIN = 0.12   # fraction of height to ignore at top (lamps, ceiling rails)
SHELF_BOT_MARGIN = 0.20   # fraction of height to ignore at bottom (floor tiles)

# Per-pair vertical shift soft-clamp (fraction of image height).
# The camera naturally drifts vertically during a hand-held horizontal scan;
# 0.06 (≈ 196 px on a 3264-px image) accommodates real camera-height variation
# without letting bad floor/ceiling matches accumulate.  Reduce toward 0.02 if
# floor/ceiling contamination is confirmed; raise to 0.08 if valid height
# changes are still being clamped (watch for "[ty clamped]" on most pairs).
MAX_PAIR_TY_FRAC = 0.06

# Rectification safety: how aggressively to apply detected curvature correction.
RECTIFY_STRENGTH = 0.80        # 0 = no correction, 1 = full; start conservative
RECTIFY_MAX_SHIFT_FRAC = 0.06  # cap max edge correction to this fraction of height

# Hough line threshold: higher = fewer (more confident) lines detected
HOUGH_THRESHOLD = 150

# Max rotation to accept as "shelf tilt" (degrees); larger = skip image
MAX_TILT_DEG = 5.0

# Histogram-match window on L channel: 0-255
HIST_CLIP_LIMIT = 2.0
HIST_TILE_GRID = (8, 8)

# JPEG quality for output
JPEG_QUALITY = 95


# ─────────────────────────────────────────────────────────────────────────────

def load_images(data_dir: Path) -> list[tuple[str, np.ndarray]]:
    """Load JPEG/PNG images sorted by filename (chronological = left-to-right)."""
    extensions = ["*.jpg", "*.jpeg", "*.png", "*.bmp", "*.webp"]
    files = []
    for ext in extensions:
        files.extend(data_dir.glob(ext))
    files = sorted(set(files))
    if not files:
        raise FileNotFoundError(f"No images found in {data_dir}")

    print(f"Found {len(files)} images in {data_dir.resolve()}")
    result = []
    for f in files:
        img = cv2.imread(str(f))
        if img is None:
            print(f"  WARNING: could not read {f.name}, skipping")
            continue
        print(f"  {f.name}  {img.shape[1]}×{img.shape[0]}")
        result.append((f.name, img))
    return result


# ─── Straightening ────────────────────────────────────────────────────────────

def _detect_tilt(img: np.ndarray) -> float:
    """
    Detect the dominant horizontal tilt in *img* using Hough lines.
    Returns rotation angle in degrees (positive = counter-clockwise correction).
    """
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    # Enhance horizontal edges before Canny
    kernel_h = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 3))
    gray = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, kernel_h)

    edges = cv2.Canny(gray, 30, 120, apertureSize=3)

    lines = cv2.HoughLines(edges, 1, np.pi / 360, threshold=HOUGH_THRESHOLD)
    if lines is None:
        return 0.0

    angles = []
    for line in lines:
        rho, theta = line[0]
        # theta is the angle of the line's *normal*.
        # For a truly horizontal line, theta = π/2.
        # Deviation from π/2 is the tilt we need to correct.
        dev = np.degrees(theta) - 90.0
        if abs(dev) <= MAX_TILT_DEG:
            angles.append(dev)

    if not angles:
        return 0.0

    return float(np.median(angles))


def straighten_image(img: np.ndarray, name: str = "") -> np.ndarray:
    """Rotate *img* to compensate for detected shelf tilt."""
    # Work at reduced resolution for speed
    small = cv2.resize(img, None, fx=PROCESS_SCALE, fy=PROCESS_SCALE)
    angle = _detect_tilt(small)

    if abs(angle) < 0.05:
        return img

    prefix = f"  [{name}]" if name else " "
    print(f"{prefix} tilt = {angle:+.2f}° → rotating {-angle:+.2f}°")

    h, w = img.shape[:2]
    cx, cy = w / 2, h / 2
    M = cv2.getRotationMatrix2D((cx, cy), -angle, 1.0)

    # Expand canvas so corners are not clipped
    cos_a = abs(M[0, 0])
    sin_a = abs(M[0, 1])
    new_w = int(h * sin_a + w * cos_a)
    new_h = int(h * cos_a + w * sin_a)
    M[0, 2] += (new_w - w) / 2
    M[1, 2] += (new_h - h) / 2

    return cv2.warpAffine(
        img, M, (new_w, new_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REFLECT_101,
    )


# ─── Lighting normalisation ──────────────────────────────────────────────────

def _match_histogram(source_ch: np.ndarray, ref_ch: np.ndarray) -> np.ndarray:
    """Map *source_ch* so its cumulative histogram matches *ref_ch*."""
    src_hist, _ = np.histogram(source_ch.flatten(), 256, [0, 256])
    ref_hist, _ = np.histogram(ref_ch.flatten(), 256, [0, 256])

    src_cdf = np.cumsum(src_hist, dtype=np.float64)
    ref_cdf = np.cumsum(ref_hist, dtype=np.float64)
    src_cdf /= src_cdf[-1]
    ref_cdf /= ref_cdf[-1]

    lut = np.searchsorted(ref_cdf, src_cdf).astype(np.uint8)
    return lut[source_ch]


def normalize_lighting(images: list[np.ndarray]) -> list[np.ndarray]:
    """
    Histogram-match the L (luminance) channel of every image to the middle
    image, preserving colour hue.  Also applies CLAHE for local contrast.
    """
    ref_idx = len(images) // 2
    ref_lab = cv2.cvtColor(images[ref_idx], cv2.COLOR_BGR2LAB)
    ref_l = ref_lab[:, :, 0]

    clahe = cv2.createCLAHE(clipLimit=HIST_CLIP_LIMIT, tileGridSize=HIST_TILE_GRID)

    result = []
    for i, img in enumerate(images):
        lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
        l_ch = lab[:, :, 0]

        if i != ref_idx:
            l_ch = _match_histogram(l_ch, ref_l)

        # Apply CLAHE on L channel for uniform local contrast
        l_ch = clahe.apply(l_ch)
        lab[:, :, 0] = l_ch
        result.append(cv2.cvtColor(lab, cv2.COLOR_LAB2BGR))
        print(f"  Image {i + 1}/{len(images)} normalised")

    return result


# ─── Panorama stitching ───────────────────────────────────────────────────────

def _homogeneous(affine: np.ndarray) -> np.ndarray:
    """Convert a 2x3 affine matrix to homogeneous 3x3 form."""
    return np.vstack([affine, [0.0, 0.0, 1.0]])


def _affine_from_params(scale: float, rotation_deg: float, tx: float, ty: float) -> np.ndarray:
    """Construct a similarity transform from scalar parameters."""
    theta = np.radians(rotation_deg)
    cos_t = np.cos(theta) * scale
    sin_t = np.sin(theta) * scale
    return np.array(
        [[cos_t, -sin_t, tx], [sin_t, cos_t, ty]],
        dtype=np.float64,
    )


def _prepare_feature_image(img: np.ndarray) -> np.ndarray:
    """Improve local contrast before keypoint detection."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
    return clahe.apply(gray)


def _make_feature_mask(img: np.ndarray) -> np.ndarray:
    """
    Build a mask for feature detection that restricts keypoints to the
    shelf/product region of the image.

    Excluded regions:
      - Top SHELF_TOP_MARGIN fraction   (ceiling, lamps, price-rail signage)
      - Bottom SHELF_BOT_MARGIN fraction (floor tiles, toe-kick)
      - Blown-out pixels (> 245 grey)    (light reflections, overexposed spots)

    The mask is passed directly to detector.detectAndCompute() so that
    keypoints are drawn only from product/shelf textures.  This is the
    single most effective change for eliminating floor/ceiling-driven
    vertical drift.
    """
    h, w = img.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)
    y_top = int(h * SHELF_TOP_MARGIN)
    y_bot = int(h * (1.0 - SHELF_BOT_MARGIN))
    mask[y_top:y_bot, :] = 255

    # Suppress blown-out regions and their halos (lamps, reflective packaging)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    bright = (gray > 245).astype(np.uint8)
    bright = cv2.dilate(bright, np.ones((11, 11), np.uint8))
    mask[bright > 0] = 0

    return mask


def _make_feature_models() -> list[tuple[str, cv2.Feature2D]]:
    """Prefer SIFT, then fall back to AKAZE on low-texture inputs."""
    return [
        ("SIFT", cv2.SIFT_create(nfeatures=10000, contrastThreshold=0.01, edgeThreshold=20)),
        ("AKAZE", cv2.AKAZE_create()),
    ]


def _match_descriptors(name: str, des1: np.ndarray, des2: np.ndarray) -> list[cv2.DMatch]:
    """Run kNN matching with a detector-specific matcher and ratio test."""
    if name == "SIFT":
        # RootSIFT is usually more stable on retail textures than raw SIFT.
        eps = 1e-8
        des1 = des1 / (des1.sum(axis=1, keepdims=True) + eps)
        des2 = des2 / (des2.sum(axis=1, keepdims=True) + eps)
        des1 = np.sqrt(des1).astype(np.float32)
        des2 = np.sqrt(des2).astype(np.float32)
        matcher = cv2.FlannBasedMatcher(
            dict(algorithm=1, trees=5),
            dict(checks=64),
        )
        ratio = 0.72
    else:
        matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
        ratio = 0.78

    raw = matcher.knnMatch(des1, des2, k=2)
    good: list[cv2.DMatch] = []
    for pair in raw:
        if len(pair) < 2:
            continue
        m, n = pair
        if m.distance < ratio * n.distance:
            good.append(m)
    return sorted(good, key=lambda m: m.distance)


def _extract_overlap_regions(left: np.ndarray, right: np.ndarray) -> tuple[np.ndarray, np.ndarray, int, int]:
    """
    Extract the expected overlap between adjacent shelf photos.
    The previous image contributes its right strip; the next contributes its left strip.
    """
    left_x0 = max(0, int(left.shape[1] * (1.0 - OVERLAP_FRACTION)))
    right_x1 = max(1, int(right.shape[1] * OVERLAP_FRACTION))
    return left[:, left_x0:], right[:, :right_x1], left_x0, 0


def _estimate_pairwise_affine(left: np.ndarray, right: np.ndarray, pair_idx: int) -> np.ndarray | None:
    """Estimate a robust affine transform that maps *right* into *left* coordinates."""
    left_roi, right_roi, left_x0, right_x0 = _extract_overlap_regions(left, right)

    left_small = cv2.resize(left_roi, None, fx=FEATURE_SCALE, fy=FEATURE_SCALE, interpolation=cv2.INTER_AREA)
    right_small = cv2.resize(right_roi, None, fx=FEATURE_SCALE, fy=FEATURE_SCALE, interpolation=cv2.INTER_AREA)
    left_feat = _prepare_feature_image(left_small)
    right_feat = _prepare_feature_image(right_small)

    # Shelf-aware masks: restrict keypoints to product/shelf region only.
    # This prevents floor tiles and ceiling fixtures from producing bad
    # high-ty matches that accumulate into vertical drift.
    left_mask = _make_feature_mask(left_small)
    right_mask = _make_feature_mask(right_small)

    # Soft-clamp limit: for a level horizontal shelf scan ty should be ~0.
    max_ty_full = left.shape[0] * MAX_PAIR_TY_FRAC

    best_affine: np.ndarray | None = None
    best_score = -1.0
    best_summary = ""

    for model_name, detector in _make_feature_models():
        kp1, des1 = detector.detectAndCompute(left_feat, left_mask)
        kp2, des2 = detector.detectAndCompute(right_feat, right_mask)
        if des1 is None or des2 is None or len(kp1) < MIN_FEATURE_MATCHES or len(kp2) < MIN_FEATURE_MATCHES:
            continue

        matches = _match_descriptors(model_name, des1, des2)
        if len(matches) < MIN_FEATURE_MATCHES:
            continue

        inv = 1.0 / FEATURE_SCALE
        left_pts = np.float32([
            (
                kp1[m.queryIdx].pt[0] * inv + left_x0,
                kp1[m.queryIdx].pt[1] * inv,
            )
            for m in matches
        ])
        right_pts = np.float32([
            (
                kp2[m.trainIdx].pt[0] * inv + right_x0,
                kp2[m.trainIdx].pt[1] * inv,
            )
            for m in matches
        ])

        affine, inliers = cv2.estimateAffinePartial2D(
            right_pts,
            left_pts,
            method=cv2.RANSAC,
            ransacReprojThreshold=3.0,
            maxIters=10000,
            confidence=0.995,
            refineIters=50,
        )
        if affine is None or inliers is None:
            continue

        inlier_count = int(inliers.ravel().sum())
        if inlier_count < MIN_FEATURE_MATCHES:
            continue

        a, b = float(affine[0, 0]), float(affine[0, 1])
        c, d = float(affine[1, 0]), float(affine[1, 1])
        scale_x = np.hypot(a, c)
        scale_y = np.hypot(b, d)
        rotation = np.degrees(np.arctan2(c, a))
        tx, ty = float(affine[0, 2]), float(affine[1, 2])

        if abs(rotation) > MAX_PAIR_ROTATION_DEG:
            continue
        if abs(scale_x - 1.0) > MAX_PAIR_SCALE_DELTA or abs(scale_y - 1.0) > MAX_PAIR_SCALE_DELTA:
            continue
        if tx <= 0:
            continue

        # Soft-clamp ty: if RANSAC still returns a large vertical shift (e.g.
        # from residual floor/ceiling matches), reduce it to the allowed range
        # rather than discarding the whole pair.  The global drift detrend step
        # will clean up any residual systematic offset.
        ty_clamped = False
        if abs(ty) > max_ty_full:
            ty = float(np.clip(ty, -max_ty_full, max_ty_full))
            affine = affine.copy()
            affine[1, 2] = ty
            ty_clamped = True

        # Hard reject: if ty is still too large after clamping (shouldn't
        # happen, but guards against degenerate cases) discard the result.
        if abs(ty) > left.shape[0] * MAX_VERTICAL_SHIFT_RATIO:
            continue

        penalty = abs(scale_x - 1.0) + abs(scale_y - 1.0) + 0.02 * abs(rotation)
        score = inlier_count - 20.0 * penalty
        if score > best_score:
            best_score = score
            best_affine = affine
            clamp_note = " [ty clamped]" if ty_clamped else ""
            best_summary = (
                f"    Pair {pair_idx}: {model_name} "
                f"matches={len(matches)} inliers={inlier_count} "
                f"dx={tx:.1f} dy={ty:.1f} rot={rotation:+.2f}° scale={scale_x:.3f}"
                f"{clamp_note}"
            )

    if best_affine is not None:
        print(best_summary)
        return best_affine

    # ── Phase-correlation fallback ────────────────────────────────────────────
    # When SIFT and AKAZE both fail (repetitive textures like canned goods,
    # uniform flour bags, etc.), fall back to frequency-domain phase correlation.
    # This finds the sub-pixel translation between the two overlap strips in O(N
    # log N) without needing distinctive keypoints.  It returns a pure translation
    # (scale=1, rotation=0), which is sufficient for nearly-coplanar shelf images.
    l_gray = left_feat.astype(np.float64) / 255.0
    r_gray = right_feat.astype(np.float64) / 255.0
    # Zero out floor/ceiling in both images (same mask as above).
    l_gray[left_mask == 0] = 0.0
    r_gray[right_mask == 0] = 0.0
    # phaseCorrelate requires both images to be the same size.
    ph = min(l_gray.shape[0], r_gray.shape[0])
    pw = min(l_gray.shape[1], r_gray.shape[1])
    l_gray = l_gray[:ph, :pw]
    r_gray = r_gray[:ph, :pw]
    hann = cv2.createHanningWindow((pw, ph), cv2.CV_64F)
    shift, response = cv2.phaseCorrelate(l_gray, r_gray, hann)

    inv = 1.0 / FEATURE_SCALE
    tx_pc = shift[0] * inv + left_x0
    ty_pc = float(np.clip(
        shift[1] * inv,
        -left.shape[0] * MAX_PAIR_TY_FRAC,
        left.shape[0] * MAX_PAIR_TY_FRAC,
    ))
    if tx_pc > 0 and response > 0.03:
        print(
            f"    Pair {pair_idx}: phase-corr fallback  "
            f"dx={tx_pc:.1f} dy={ty_pc:.1f} response={response:.3f}"
        )
        return _affine_from_params(1.0, 0.0, tx_pc, ty_pc)

    print(
        f"    Pair {pair_idx}: robust affine matching failed "
        f"(phase-corr tx={tx_pc:.1f} response={response:.3f})"
    )
    return None


def _predict_pairwise_affine(history: list[np.ndarray]) -> np.ndarray | None:
    """Fallback when visual matching is weak: extrapolate from recent successful transforms."""
    if not history:
        return None

    recent = history[-3:]
    scales = []
    rotations = []
    txs = []
    tys = []
    for affine in recent:
        a, b = float(affine[0, 0]), float(affine[0, 1])
        c = float(affine[1, 0])
        scales.append(np.hypot(a, c))
        rotations.append(np.degrees(np.arctan2(c, a)))
        txs.append(float(affine[0, 2]))
        tys.append(float(affine[1, 2]))

    scale = float(np.median(scales))
    rotation = float(np.median(rotations))
    tx = float(np.median(txs))
    ty = float(np.median(tys))
    return _affine_from_params(scale, rotation, tx, ty)


def _detrend_vertical_drift(global_transforms: list[np.ndarray]) -> list[np.ndarray]:
    """
    Remove low-frequency vertical drift from the global transform chain.

    Even with per-pair ty clamping, residual errors compound across N images.
    We fit a smooth (quadratic) baseline through the accumulated ty values and
    subtract it.  This handles both:
      - Linear drift: camera steadily moves up or down during the scan
      - Quadratic drift: camera arcs (e.g. photographer bends knees mid-scan)

    A quadratic (not linear) fit is used because hand-held shelf scans
    commonly show non-monotonic height variation.  The baseline is anchored
    so that the first image position is preserved (ty[0] stays at 0),
    which avoids rigid-body vertical shifts of the whole panorama.

    Note: this corrects *low-frequency* drift only.  High-frequency noise
    is handled by the per-pair ty clamp.  Remaining curvature/bow is handled
    by rectify_panorama.
    """
    if len(global_transforms) <= 2:
        return global_transforms

    n = len(global_transforms)
    ty_vals = np.array([T[1, 2] for T in global_transforms], dtype=np.float64)
    xs = np.arange(n, dtype=np.float64)

    # Use quadratic fit for long scans (>= 5 images), linear for short ones.
    deg = 2 if n >= 5 else 1
    coeffs = np.polyfit(xs, ty_vals, deg)
    # Anchor the baseline at i=0 so the first image doesn't move.
    baseline = np.polyval(coeffs, xs) - np.polyval(coeffs, 0.0)

    corrected = []
    for i, T in enumerate(global_transforms):
        T2 = T.copy()
        T2[1, 2] -= baseline[i]
        corrected.append(T2)

    peak = float(np.max(np.abs(baseline)))
    print(f"  Drift detrend: deg={deg} baseline, peak correction = {peak:.1f} px across {n} images")
    return corrected


def _warp_image_to_roi(
    img: np.ndarray,
    transform: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, tuple[int, int], tuple[int, int]]:
    """Warp an image with a global transform and return a cropped ROI and mask."""
    h, w = img.shape[:2]
    corners = np.float32([[0, 0], [w, 0], [w, h], [0, h]]).reshape(-1, 1, 2)
    warped_corners = cv2.perspectiveTransform(corners, transform)

    xmin = int(np.floor(warped_corners[:, 0, 0].min()))
    ymin = int(np.floor(warped_corners[:, 0, 1].min()))
    xmax = int(np.ceil(warped_corners[:, 0, 0].max()))
    ymax = int(np.ceil(warped_corners[:, 0, 1].max()))

    roi_w = max(1, xmax - xmin)
    roi_h = max(1, ymax - ymin)
    translate = np.array(
        [[1.0, 0.0, -xmin], [0.0, 1.0, -ymin], [0.0, 0.0, 1.0]],
        dtype=np.float64,
    )
    affine = (translate @ transform)[:2]

    warped = cv2.warpAffine(
        img,
        affine,
        (roi_w, roi_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
    )
    base_mask = np.full((h, w), 255, dtype=np.uint8)
    warped_mask = cv2.warpAffine(
        base_mask,
        affine,
        (roi_w, roi_h),
        flags=cv2.INTER_NEAREST,
        borderMode=cv2.BORDER_CONSTANT,
    )
    return warped, warped_mask, (xmin, ymin), (roi_w, roi_h)


def stitch_affine_multiband(images: list[np.ndarray]) -> np.ndarray | None:
    """
    Register adjacent images with scan-constrained affine transforms and blend
    them using seam finding + multiband blending.
    """
    if len(images) == 1:
        return images[0].copy()

    print("  Using affine multiband stitcher (SIFT/AKAZE + RANSAC)")

    global_transforms = [np.eye(3, dtype=np.float64)]
    pairwise_history: list[np.ndarray] = []
    for i in range(1, len(images)):
        affine = _estimate_pairwise_affine(images[i - 1], images[i], i)
        if affine is None:
            affine = _predict_pairwise_affine(pairwise_history)
            if affine is None:
                return None
            print(f"    Pair {i}: using predicted affine fallback")
        else:
            pairwise_history.append(affine)
        global_transforms.append(global_transforms[-1] @ _homogeneous(affine))

    # Remove accumulated linear vertical drift before warping so that the
    # panorama does not slope upward/downward end-to-end.
    print("  Detrending vertical drift …")
    global_transforms = _detrend_vertical_drift(global_transforms)

    # Scale down before warping/blending to fit in RAM.
    # Feature matching ran at full res; only tx/ty need rescaling.
    if PROCESS_SCALE < 1.0:
        images = [cv2.resize(img, None, fx=PROCESS_SCALE, fy=PROCESS_SCALE,
                             interpolation=cv2.INTER_AREA) for img in images]
        for T in global_transforms:
            T[0, 2] *= PROCESS_SCALE
            T[1, 2] *= PROCESS_SCALE

    warped_images: list[np.ndarray] = []
    warped_masks: list[np.ndarray] = []
    corners: list[tuple[int, int]] = []
    sizes: list[tuple[int, int]] = []
    for img, transform in zip(images, global_transforms):
        warped, mask, corner, size = _warp_image_to_roi(img, transform)
        warped_images.append(warped)
        warped_masks.append(mask)
        corners.append(corner)
        sizes.append(size)

    compensator = cv2.detail.ExposureCompensator_createDefault(
        cv2.detail.ExposureCompensator_GAIN_BLOCKS
    )
    compensator.feed(corners, warped_images, warped_masks)
    compensated: list[np.ndarray] = []
    for idx, (img, mask, corner) in enumerate(zip(warped_images, warped_masks, corners)):
        comp = img.copy()
        compensator.apply(idx, corner, comp, mask)
        compensated.append(comp)

    seam_finder = cv2.detail.GraphCutSeamFinder("COST_COLOR_GRAD")
    seam_masks = seam_finder.find(
        [img.astype(np.float32) for img in compensated],
        corners,
        [mask.copy() for mask in warped_masks],
    )

    dst_roi = cv2.detail.resultRoi(corners, sizes)
    blender = cv2.detail.MultiBandBlender()
    blender.setNumBands(6)
    blender.prepare(dst_roi)

    for img, mask, corner in zip(compensated, seam_masks, corners):
        blender.feed(img.astype(np.int16), mask, corner)

    pano, pano_mask = blender.blend(None, None)
    if pano is None or pano_mask is None:
        return None
    pano = np.clip(pano, 0, 255).astype(np.uint8)
    print("  Affine multiband stitcher: success")
    return pano

def stitch_with_opencv(images: list[np.ndarray]) -> np.ndarray | None:
    """Try OpenCV's built-in affine stitcher (best quality, handles blending)."""
    stitch_scale = PROCESS_SCALE
    scaled = [cv2.resize(img, None, fx=stitch_scale, fy=stitch_scale)
              for img in images]

    stitcher = cv2.Stitcher_create(cv2.Stitcher_SCANS)
    stitcher.setPanoConfidenceThresh(0.5)

    status, pano_small = stitcher.stitch(scaled)

    if status != cv2.Stitcher_OK:
        codes = {
            cv2.Stitcher_ERR_NEED_MORE_IMGS: "ERR_NEED_MORE_IMGS",
            cv2.Stitcher_ERR_HOMOGRAPHY_EST_FAIL: "ERR_HOMOGRAPHY_EST_FAIL",
            cv2.Stitcher_ERR_CAMERA_PARAMS_ADJUST_FAIL: "ERR_CAMERA_PARAMS_ADJUST_FAIL",
        }
        print(f"  OpenCV Stitcher failed: {codes.get(status, status)}")
        return None

    # Up-scale back to approximate original resolution
    inv_scale = 1.0 / stitch_scale
    h, w = pano_small.shape[:2]
    pano = cv2.resize(pano_small, (int(w * inv_scale), int(h * inv_scale)),
                      interpolation=cv2.INTER_LANCZOS4)
    print("  OpenCV Stitcher: success")
    return pano


def stitch_sequential(images: list[np.ndarray]) -> np.ndarray:
    """
    Fallback: sequential feature-matching with ORB + RANSAC homography.
    Stitches left→right, blending in overlap areas.
    """
    print("  Using sequential ORB stitcher (fallback)")

    detector = cv2.ORB_create(nfeatures=8000)
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)

    result = images[0].copy()

    for i in range(1, len(images)):
        print(f"    Merging image {i + 1}/{len(images)} …")
        cur = images[i]

        # Feature detection at reduced scale
        ref_s = cv2.resize(result, None, fx=PROCESS_SCALE, fy=PROCESS_SCALE)
        cur_s = cv2.resize(cur, None, fx=PROCESS_SCALE, fy=PROCESS_SCALE)

        kp1, des1 = detector.detectAndCompute(cv2.cvtColor(ref_s, cv2.COLOR_BGR2GRAY), None)
        kp2, des2 = detector.detectAndCompute(cv2.cvtColor(cur_s, cv2.COLOR_BGR2GRAY), None)

        if des1 is None or des2 is None or len(des1) < 10 or len(des2) < 10:
            print("      Too few features — concatenating directly")
            result = np.hstack([result, cur])
            continue

        # kNN match + Lowe ratio test
        raw = matcher.knnMatch(des1, des2, k=2)
        good = [m for m, n in raw if m.distance < 0.75 * n.distance]
        print(f"      {len(good)} good matches")

        if len(good) < 10:
            print("      Not enough matches — concatenating directly")
            result = np.hstack([result, cur])
            continue

        inv = 1.0 / PROCESS_SCALE
        src_pts = np.float32([kp1[m.queryIdx].pt for m in good]).reshape(-1, 1, 2) * inv
        dst_pts = np.float32([kp2[m.trainIdx].pt for m in good]).reshape(-1, 1, 2) * inv

        H, mask = cv2.findHomography(dst_pts, src_pts, cv2.RANSAC, 5.0)
        if H is None:
            print("      Homography failed — concatenating directly")
            result = np.hstack([result, cur])
            continue

        h1, w1 = result.shape[:2]
        h2, w2 = cur.shape[:2]
        corners2 = np.float32([[0, 0], [w2, 0], [w2, h2], [0, h2]]).reshape(-1, 1, 2)
        tfm = cv2.perspectiveTransform(corners2, H)

        xmin, ymin = np.int32(tfm.min(axis=0).ravel())
        xmax, ymax = np.int32(tfm.max(axis=0).ravel())

        tx, ty = max(-xmin, 0), max(-ymin, 0)
        out_w = max(w1 + tx, xmax + tx)
        out_h = max(h1 + ty, ymax + ty)

        T = np.array([[1, 0, tx], [0, 1, ty], [0, 0, 1]], dtype=np.float64)
        warped = cv2.warpPerspective(cur, T @ H, (out_w, out_h))

        # Feathered blending in overlap region
        canvas = np.zeros((out_h, out_w, 3), dtype=np.uint8)
        canvas[ty: ty + h1, tx: tx + w1] = result

        m_c = canvas.any(axis=2)
        m_w = warped.any(axis=2)
        overlap = m_c & m_w

        alpha = np.where(overlap, 0.5, 0).astype(np.float32)[:, :, np.newaxis]
        blended = (
            canvas.astype(np.float32) * (1 - alpha) +
            warped.astype(np.float32) * alpha
        ).astype(np.uint8)
        # Fill warped-only pixels
        only_w = (~m_c) & m_w
        blended[only_w] = warped[only_w]

        result = blended

    return result


# ─── Intermediate output ─────────────────────────────────────────────────────

def save_step_images(images: list[np.ndarray], step_dir: Path, label: str) -> None:
    """Save each image as output_<N>.jpg inside *step_dir*."""
    step_dir.mkdir(parents=True, exist_ok=True)
    for i, img in enumerate(images, start=1):
        cv2.imwrite(str(step_dir / f"output_{i}.jpg"), img,
                    [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
    print(f"  Saved {len(images)} images → {step_dir.resolve()}  [{label}]")


# ─── Perspective rectification ───────────────────────────────────────────────

def rectify_panorama(pano: np.ndarray) -> np.ndarray:
    """
    Correct cylindrical/perspective bow so shelf rows appear flat.

    Strategy:
      1. Detect near-horizontal line segments (shelf edges) via HoughLinesP,
         but only within the shelf band (excluding floor and ceiling rows) so
         that floor tiles and ceiling rails do not bias the curvature estimate.
      2. Collect midpoints; divide into x-bands and compute median Y per band.
      3. Remove the linear (tilt) component; fit a parabola to the residuals.
         The quadratic coefficient 'a' captures the remaining bow.
      4. Apply a safety cap (RECTIFY_MAX_SHIFT_FRAC) and scale by
         RECTIFY_STRENGTH before building the remap, so the correction is
         conservative and easy to tune without overcorrection.
      5. Build a pixel remap: map_y = yd + a_full * xn²

    Tuning:
      - RECTIFY_STRENGTH: start at 0.5, increase toward 1.0 if bow persists.
      - RECTIFY_MAX_SHIFT_FRAC: safety ceiling; do not exceed 0.10.
    """
    h, w = pano.shape[:2]

    # ── 1. Detect horizontal edges at a comfortable resolution ───────────────
    det_scale = min(1.0, 1400.0 / w)
    small = cv2.resize(pano, None, fx=det_scale, fy=det_scale,
                       interpolation=cv2.INTER_AREA)
    sh, sw = small.shape[:2]

    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blur, 25, 75)

    # Mask out floor and ceiling before Hough so their horizontal patterns
    # (floor grout lines, ceiling rail edges) don't bias the curvature fit.
    top_mask = int(sh * SHELF_TOP_MARGIN)
    bot_mask = int(sh * (1.0 - SHELF_BOT_MARGIN))
    edges[:top_mask, :] = 0
    edges[bot_mask:, :] = 0

    raw = cv2.HoughLinesP(
        edges, 1, np.pi / 360,
        threshold=max(20, int(sw * 0.05)),
        minLineLength=max(15, int(sw * 0.04)),
        maxLineGap=max(8, int(sw * 0.025)),
    )
    if raw is None:
        print("  Rectify: no lines found — skipping")
        return pano

    # ── 2. Keep only near-horizontal segments; record midpoints ──────────────
    pts_x: list[float] = []
    pts_y: list[float] = []
    for ln in raw:
        x1, y1, x2, y2 = ln[0]
        if abs(x2 - x1) < 2:
            continue
        angle = abs(np.degrees(np.arctan2(y2 - y1, x2 - x1)))
        if angle < 4.0:
            pts_x.append((x1 + x2) / 2.0)
            pts_y.append((y1 + y2) / 2.0)

    if len(pts_x) < 10:
        print(f"  Rectify: too few samples ({len(pts_x)}) — skipping")
        return pano

    arr_x = np.array(pts_x)
    arr_y = np.array(pts_y)
    xn = (arr_x - sw / 2.0) / (sw / 2.0)   # normalise to [-1, 1]

    # ── 3. Estimate parabolic curvature via per-band medians ─────────────────
    N_BANDS = 24
    band_xn: list[float] = []
    band_y: list[float] = []
    for i in range(N_BANDS):
        lo = -1.0 + i * 2.0 / N_BANDS
        hi = lo + 2.0 / N_BANDS
        band_mask = (xn >= lo) & (xn < hi)
        if band_mask.sum() >= 3:
            band_xn.append((lo + hi) / 2.0)
            band_y.append(float(np.median(arr_y[band_mask])))

    if len(band_xn) < 5:
        print("  Rectify: insufficient band coverage — skipping")
        return pano

    bxn = np.array(band_xn)
    by  = np.array(band_y)

    # Remove linear (tilt) component; the quadratic residual is the bow.
    lin_fit   = np.polyfit(bxn, by, 1)
    residuals = by - np.polyval(lin_fit, bxn)
    quad_fit  = np.polyfit(bxn, residuals, 2)
    a_det  = float(quad_fit[0])   # curvature in detection-scale pixels (xn in [-1,1])
    a_full = a_det / det_scale    # scale to full-resolution pixels

    print(f"  Rectify: curvature a = {a_det:.2f} px (det) / {a_full:.2f} px (full)")

    if abs(a_full) < 2.0:
        print("  Rectify: curvature negligible — skipping")
        return pano

    # ── 4. Safety cap + strength scaling ─────────────────────────────────────
    # a_full is the correction at xn = ±1 (i.e. the panorama edges).
    # Cap it so we never warp more than RECTIFY_MAX_SHIFT_FRAC of the height.
    max_allowed = h * RECTIFY_MAX_SHIFT_FRAC
    if abs(a_full) > max_allowed:
        a_full = float(np.sign(a_full) * max_allowed)
        print(f"  Rectify: correction capped to {a_full:.1f} px (safety limit)")

    # Scale by strength factor for conservative, tunable application.
    a_full *= RECTIFY_STRENGTH

    # ── 5. Build inverse remap and apply ─────────────────────────────────────
    # For destination pixel (xd, yd), source pixel is (xd, yd + a_full * xn²).
    map_x = np.tile(np.arange(w, dtype=np.float32), (h, 1))
    yd_grid = np.tile(np.arange(h, dtype=np.float32)[:, np.newaxis], (1, w))
    xn_grid = (map_x - w / 2.0) / (w / 2.0)
    map_y   = (yd_grid + a_full * xn_grid ** 2).astype(np.float32)

    rectified = cv2.remap(
        pano, map_x, map_y,
        interpolation=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT, borderValue=0,
    )
    print(f"  Rectify: max edge correction = {abs(a_full):.1f} px (strength={RECTIFY_STRENGTH:.2f})")
    return rectified


# ─── Post-processing ─────────────────────────────────────────────────────────

def crop_black_borders(img: np.ndarray) -> np.ndarray:
    """
    Crop away black/transparent borders left by stitching and rotation.

    Uses row-coverage and column-coverage thresholds instead of per-column
    min/max analysis.  The old per-column approach mirrored vertical drift
    in the bottom crop line, producing a visibly wavy edge.  This approach
    keeps only rows (and columns) where >= 90% of the horizontal (or
    vertical) span is filled with real pixels, which always yields straight,
    axis-aligned crop edges.
    """
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    _, mask = cv2.threshold(gray, 2, 255, cv2.THRESH_BINARY)
    mask = cv2.morphologyEx(
        mask,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_RECT, (17, 17)),
    )

    coords = cv2.findNonZero(mask)
    if coords is None:
        return img
    bx, by, bw, bh = cv2.boundingRect(coords)

    # Row coverage: fraction of bounding-box width that is non-black per row.
    # Keep only rows where >= 90% of the width is filled.
    FILL_THRESH = 0.90
    row_fill = mask[by:by + bh, bx:bx + bw].mean(axis=1) / 255.0
    good_rows = np.where(row_fill >= FILL_THRESH)[0]
    if good_rows.size == 0:
        return img[by:by + bh, bx:bx + bw]
    top = by + int(good_rows[0])
    bot = by + int(good_rows[-1]) + 1

    # Column coverage within the accepted row band.
    col_fill = mask[top:bot, bx:bx + bw].mean(axis=0) / 255.0
    good_cols = np.where(col_fill >= FILL_THRESH)[0]
    if good_cols.size == 0:
        return img[top:bot, bx:bx + bw]
    left  = bx + int(good_cols[0])
    right = bx + int(good_cols[-1]) + 1

    return img[top:bot, left:right]


# ─── Main ─────────────────────────────────────────────────────────────────────

def _process_folder(data_dir: Path, out_file: Path) -> None:
    """Run the full pipeline for one folder of shelf images."""
    out_dir = out_file.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    print("=" * 60)
    print("  Supermarket Shelf Panorama Builder")
    print("=" * 60)

    # 1. Load
    print("\n[1/5] Loading images …")
    named = load_images(data_dir)
    names, images = zip(*named)
    save_step_images(list(images), out_dir / "step1_loaded", "as-loaded")

    # 2. Straighten
    print(f"\n[2/5] Straightening {len(images)} images …")
    straightened = [straighten_image(img, n) for n, img in zip(names, images)]
    save_step_images(straightened, out_dir / "step2_straightened", "straightened")

    # 3. Normalise lighting
    print(f"\n[3/5] Normalising lighting (reference = image {len(images)//2 + 1}) …")
    normalised = normalize_lighting(straightened)
    save_step_images(normalised, out_dir / "step3_normalized", "normalised")

    # 4. Stitch
    # Use the shelf-optimised affine multiband stitcher first: it uses pure
    # affine transforms (correct for horizontal shelf scans) and includes
    # drift detrending.  stitch_with_opencv (SCANS = cylindrical projection)
    # adds its own bow distortion, so it is kept only as a fallback.
    print(f"\n[4/5] Stitching panorama …")
    panorama = stitch_affine_multiband(normalised)
    used_affine = panorama is not None
    if panorama is None:
        panorama = stitch_with_opencv(normalised)
    if panorama is None:
        panorama = stitch_sequential(normalised)

    # 5. Rectify bow / curvature
    # IMPORTANT: only apply rectification when the custom affine stitcher was
    # used.  That stitcher introduces only affine-domain distortions (small
    # rotation, scale error, accumulated drift) which a parabolic correction
    # can reliably fix.
    #
    # When OpenCV SCANS mode (cylindrical projection) or the sequential
    # fallback is used, the distortion is a full cylindrical bow that our
    # parabolic model often estimates incorrectly — sometimes even detecting
    # the wrong sign and making the bow *worse*.  Skip rectification in those
    # cases to preserve the raw (already familiar) stitcher output.
    if used_affine:
        print("\n[5/6] Rectifying panorama distortion …")
        panorama = rectify_panorama(panorama)
    else:
        print("\n[5/6] Rectification skipped (affine stitcher was not used)")

    # 6. Crop & save
    print("\n[6/6] Cropping black borders …")
    panorama = crop_black_borders(panorama)
    print(f"  Final size: {panorama.shape[1]}×{panorama.shape[0]} px")

    print(f"\nSaving → {out_file.resolve()}")
    cv2.imwrite(str(out_file), panorama, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
    size_mb = out_file.stat().st_size / 1_048_576
    print(f"Done. ({size_mb:.1f} MB)\n")


def main(argv: list[str]) -> None:
    # If explicit args given, process just that folder (reads from its cropped/ subfolder)
    if len(argv) > 1:
        data_dir = Path(argv[1])
        cropped_dir = data_dir / "cropped"
        src_dir = cropped_dir if cropped_dir.is_dir() else data_dir
        out_file = Path(argv[2]) if len(argv) > 2 else (
            OUTPUT_DIR / f"panorama_{data_dir.name}.jpg"
        )
        _process_folder(src_dir, out_file)
        return

    # Otherwise, discover every subfolder inside DATA_ROOT and read from its cropped/
    if not DATA_ROOT.exists():
        print(f"ERROR: {DATA_ROOT} does not exist")
        sys.exit(1)

    folders = sorted([p for p in DATA_ROOT.iterdir() if p.is_dir()])
    if not folders:
        print(f"No subfolders found in {DATA_ROOT}")
        sys.exit(1)

    print(f"Found {len(folders)} folder(s) to process: {[f.name for f in folders]}\n")

    for folder in folders:
        cropped_dir = folder / "cropped"
        if not cropped_dir.is_dir():
            print(f"[SKIP] {folder.name} – no cropped/ subfolder")
            continue

        out_file = OUTPUT_DIR / f"panorama_{folder.name}.jpg"
        print("=" * 60)
        print(f"  Processing: {folder.name}  (images from: cropped/)")
        print("=" * 60)
        try:
            _process_folder(cropped_dir, out_file)
        except Exception as exc:
            print(f"  ERROR processing {folder.name}: {exc}")
        print()


if __name__ == "__main__":
    main(sys.argv)
