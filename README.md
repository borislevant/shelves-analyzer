# Shelf Analysis Pipeline

End-to-end pipeline for supermarket shelf auditing: crop raw photos → stitch into a panorama → LLM audit → HTML report.

After running the pipeline, start the web viewer to browse the stitched images and their audit results:

```bash
cd shelves-analyzer
node server.js
```

Then open `http://localhost:3000` in your browser. The server reads the panorama images from `shelves-analyzer/data/images/` and runs (or loads from cache) the LLM audit for each one.

## Stages

| # | Name | Input | Output |
|---|------|-------|--------|
| 1 | **Crop** | `data/<shelf>/` raw photos | `data/<shelf>/cropped/` |
| 2 | **Stitch** | `data/<shelf>/cropped/` | `shelves-analyzer/data/images/<shelf>.jpg` |
| 3 | **Analyze** | panorama image | `outputs/<shelf>/analysis.json` |
| 4 | **Report** | analysis JSON | `outputs/<shelf>/report.html` |

## Requirements

```bash
pip install -r requirements.txt
```

API keys (set in `.env` or environment):

```
ANTHROPIC_API_KEY=...   # for Claude
GOOGLE_API_KEY=...      # for Gemini
OPENAI_API_KEY=...      # for OpenAI
```

## Usage

```bash
# All shelves, all stages
python run.py

# One shelf only
python run.py --folder cakes

# Choose LLM provider (default: gemini)
python run.py --provider claude

# Skip stages that already ran
python run.py --skip-crop
python run.py --skip-stitch
python run.py --skip-analyze

# Bypass the LLM result cache
python run.py --no-cache

# Manual crop margins
python run.py --top 0.08 --bottom 0.12

# Disable tilt correction
python run.py --no-deskew

# Save crop debug overlays
python run.py --debug
```

## Data layout

```
data/
  <shelf>/          ← one folder per shelf
    img1.jpg
    img2.jpg
    ...
    cropped/        ← created by Stage 1
```

Place raw shelf photos inside `data/<shelf-name>/`. Folder name becomes the shelf identifier throughout the pipeline.

## Cache

LLM results are cached in `shelves-analyzer/.cache/audit/` keyed by image content (SHA-256). Re-running on the same image reuses the cached result without calling the API again. Cache TTL is 72 hours by default (configurable via `CACHE_TTL_HOURS`).
