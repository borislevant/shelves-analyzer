"""
stages/report.py — Stage 4: Generate a self-contained HTML shelf audit report.

Reads the analysis.json produced by Stage 3 and generates a fully portable
HTML file (panorama is base64-embedded, no external assets required).
Open the resulting report.html directly in any browser — no server needed.
"""

import base64
import json
import math
from pathlib import Path


# ── Public API ─────────────────────────────────────────────────────────────────

def run(
    shelf_name: str,
    panorama_path: Path,
    analysis_path: Path,
    report_path: Path,
) -> None:
    """
    Generate an HTML report from the analysis JSON.

    Parameters
    ----------
    shelf_name    : Display name for the shelf.
    panorama_path : Path to the stitched panorama JPEG (embedded inline).
    analysis_path : Path to analysis.json written by Stage 3.
    report_path   : Where to write the finished report.html.
    """
    if not analysis_path.exists():
        raise FileNotFoundError(f"analysis.json not found: {analysis_path}")
    if not panorama_path.exists():
        raise FileNotFoundError(f"Panorama not found: {panorama_path}")

    print(f"\n[Stage 4 – Report]  {shelf_name}")
    print(f"  Analysis : {analysis_path}")
    print(f"  Panorama : {panorama_path}")
    print(f"  Output   : {report_path}")

    analysis = json.loads(analysis_path.read_text(encoding="utf-8"))
    pano_b64 = base64.b64encode(panorama_path.read_bytes()).decode("ascii")
    html     = _render_html(shelf_name, pano_b64, analysis)

    report_path.write_text(html, encoding="utf-8")
    print(f"  Done → {report_path}")


# ── Internal helpers ───────────────────────────────────────────────────────────

def _esc(text: object) -> str:
    """HTML-escape a value for safe embedding in text nodes."""
    s = str(text) if text is not None else ""
    return (
        s.replace("&", "&amp;")
         .replace("<", "&lt;")
         .replace(">", "&gt;")
         .replace('"', "&quot;")
    )


def _level_color(level: str) -> str:
    return {"low": "#22c55e", "medium": "#f59e0b", "high": "#ef4444"}.get(
        str(level).lower(), "#94a3b8"
    )


def _score_color(value_0_1: float) -> str:
    """Red for high scores (bad), green for low scores (good)."""
    v = float(value_0_1 or 0)
    if v < 0.3:  return "#22c55e"
    if v < 0.6:  return "#f59e0b"
    return "#ef4444"


def _bar(label: str, value_0_1: float, color: str = "#3b82f6") -> str:
    """Render a labeled horizontal progress bar (0–100%)."""
    pct = min(100, max(0, round(float(value_0_1 or 0) * 100)))
    return (
        f'<div class="bar-row">'
        f'<span class="bar-label">{_esc(label)}</span>'
        f'<div class="bar-bg">'
        f'<div class="bar-fill" style="width:{pct}%;background:{color}"></div>'
        f'</div>'
        f'<span class="bar-val">{pct}%</span>'
        f'</div>'
    )


def _fmt_num(v: object, decimals: int = 1) -> str:
    if v is None:
        return "—"
    try:
        return f"{float(v):.{decimals}f}"
    except (ValueError, TypeError):
        return _esc(v)


# ── Section renderers ──────────────────────────────────────────────────────────

def _render_kpis(audit: dict) -> str:
    missing   = _fmt_num(audit.get("totals", {}).get("missing_units_estimate"), 1)
    messiness = audit.get("messiness", {})
    score     = _fmt_num(messiness.get("score_0_100"), 0)
    level     = str(messiness.get("level", "—"))
    m_color   = _level_color(level)
    reshoot   = audit.get("need_reshoot", False)
    r_label   = "נדרש" if reshoot else "לא נדרש"
    r_color   = "#ef4444" if reshoot else "#22c55e"
    confidence = _fmt_num(audit.get("global_confidence"), 2)

    return f"""
<section class="kpi-grid">
  <div class="kpi-card">
    <div class="kpi-label">יחידות חסרות</div>
    <div class="kpi-value">{_esc(missing)}</div>
    <div class="kpi-sub">הערכה</div>
  </div>
  <div class="kpi-card" style="border-top:4px solid {m_color}">
    <div class="kpi-label">בלגן</div>
    <div class="kpi-value" style="color:{m_color}">{_esc(score)}<span class="kpi-unit">/100</span></div>
    <div class="kpi-sub">{_esc(level)}</div>
  </div>
  <div class="kpi-card" style="border-top:4px solid {r_color}">
    <div class="kpi-label">צילום מחדש</div>
    <div class="kpi-value" style="color:{r_color}">{r_label}</div>
    <div class="kpi-sub">ביטחון: {_esc(confidence)}</div>
  </div>
</section>"""


def _render_messiness(audit: dict) -> str:
    m = audit.get("messiness", {})
    comps = m.get("components", {})
    label_map = {
        "alignment":            "יישור מוצרים",
        "density_consistency":  "אחידות צפיפות",
        "fallen_or_tilted":     "מוצרים נפולים / מוטים",
        "mixed_skus":           "ערבוב מוצרים שונים",
        "pattern_break_gaps":   "פרצות ושיבושי דפוס",
    }
    bars = "\n".join(
        _bar(label_map.get(k, k), v, _score_color(v))
        for k, v in comps.items()
    )
    if not bars:
        return ""
    return f"""
<section class="section">
  <h2>פירוט ציון הבלגן</h2>
  <div class="bars-container">{bars}</div>
</section>"""


def _render_group_row(g: dict) -> str:
    label    = _esc(g.get("label", g.get("group_id", "—")))
    obs_f    = _fmt_num(g.get("observed_facings"), 0)
    exp_f    = _fmt_num(g.get("expected_facings"), 0)
    missing  = _fmt_num(g.get("missing_units_estimate"), 1)
    conf     = _fmt_num(g.get("confidence"), 2)
    evidence = g.get("evidence", [])
    ev_html  = "".join(f'<li>{_esc(e)}</li>' for e in evidence) if evidence else ""

    detail = ""
    if ev_html:
        detail = f'<ul class="evidence-list">{ev_html}</ul>'

    missing_class = ""
    try:
        mv = float(g.get("missing_units_estimate") or 0)
        if mv >= 6:    missing_class = ' style="color:#ef4444;font-weight:600"'
        elif mv >= 1:  missing_class = ' style="color:#f59e0b;font-weight:600"'
    except (TypeError, ValueError):
        pass

    return (
        f'<tr>'
        f'<td>{label}</td>'
        f'<td>{obs_f} / {exp_f}</td>'
        f'<td{missing_class}>{missing}</td>'
        f'<td class="conf">{conf}</td>'
        f'</tr>'
        + (f'<tr class="evidence-row"><td colspan="4">{detail}</td></tr>' if detail else "")
    )


def _render_rows(audit: dict) -> str:
    rows = audit.get("rows", [])
    if not rows:
        return '<section class="section"><p>אין נתוני שורות.</p></section>'

    parts = []
    for row in rows:
        idx     = row.get("row_index", "?")
        groups  = row.get("groups", [])
        missing = _fmt_num(row.get("row_missing_units_estimate"), 1)

        group_rows = "\n".join(_render_group_row(g) for g in groups)
        table = f"""
<table class="group-table">
  <thead>
    <tr>
      <th>מוצר</th>
      <th>פייסינגס (נצפה / צפוי)</th>
      <th>חסרות</th>
      <th>ביטחון</th>
    </tr>
  </thead>
  <tbody>
    {group_rows}
  </tbody>
</table>""" if groups else "<p>אין קבוצות.</p>"

        parts.append(f"""
<details class="row-details">
  <summary>
    <span class="row-num">שורה {_esc(idx)}</span>
    <span class="row-groups">{len(groups)} קבוצות</span>
    <span class="row-missing">חסרות: {_esc(missing)}</span>
  </summary>
  {table}
</details>""")

    return f"""
<section class="section">
  <h2>שורות המדף ({len(rows)} שורות)</h2>
  {''.join(parts)}
</section>"""


def _render_misplaced(audit: dict) -> str:
    items = audit.get("misplaced_products", [])
    if not items:
        return ""

    rows_html = ""
    for item in items:
        codes = ", ".join(_esc(c) for c in item.get("reason_codes", []))
        rows_html += (
            f'<tr>'
            f'<td>{_esc(item.get("row_index", "?"))}</td>'
            f'<td>{_esc(item.get("position_hint", "—"))}</td>'
            f'<td>{_fmt_num(item.get("confidence"), 2)}</td>'
            f'<td>{codes}</td>'
            f'</tr>'
        )

    return f"""
<section class="section">
  <h2>מוצרים במקום הלא נכון ({len(items)})</h2>
  <table class="group-table">
    <thead>
      <tr><th>שורה</th><th>מיקום</th><th>ביטחון</th><th>קודי סיבה</th></tr>
    </thead>
    <tbody>{rows_html}</tbody>
  </table>
</section>"""


def _render_quality(audit: dict) -> str:
    q = audit.get("quality", {})
    if not q:
        return ""
    label_map = {
        "blur_score":          "טשטוש",
        "glare_ratio":         "בוהק / השתקפות",
        "occlusion_ratio":     "חסימה",
        "extreme_angle_score": "זווית קיצונית",
    }
    bars = "\n".join(
        _bar(label_map.get(k, k), v, _score_color(v))
        for k, v in q.items()
        if k in label_map
    )
    reshoot = audit.get("need_reshoot", False)
    note = (
        '<p class="reshoot-warning">⚠ מומלץ לצלם מחדש — ישנן בעיות איכות תמונה.</p>'
        if reshoot else ""
    )
    return f"""
<section class="section">
  <h2>איכות תמונה</h2>
  <div class="bars-container">{bars}</div>
  {note}
</section>"""


def _render_diagnostics(analysis: dict) -> str:
    d    = analysis.get("diagnostics", {})
    prov = _esc(analysis.get("provider", "?"))
    ts   = _esc(analysis.get("generated_at", "?"))
    ver  = _esc(analysis.get("result", {}).get("schema_version", "?"))
    return f"""
<footer class="diagnostics">
  <span>ספק: {prov}</span>
  <span>נוצר: {ts}</span>
  <span>סכמה: {ver}</span>
  <span>cache: {'כן' if d.get('cache_hit') else 'לא'}</span>
  <span>ניסיונות: {_esc(d.get('attempts', '?'))}</span>
  <span>זמן: {_esc(d.get('elapsed_ms', '?'))}ms</span>
  <span>סכמה תקינה: {'כן' if d.get('schema_valid') else 'לא'}</span>
</footer>"""


# ── Full HTML template ─────────────────────────────────────────────────────────

_CSS = """
:root {
  --bg:      #f1f5f9;
  --card:    #ffffff;
  --border:  #e2e8f0;
  --text:    #1e293b;
  --muted:   #64748b;
  --radius:  8px;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  background: var(--bg);
  color: var(--text);
  direction: rtl;
  padding: 1.5rem;
  font-size: 14px;
}
h1 { font-size: 1.6rem; font-weight: 700; }
h2 { font-size: 1.1rem; font-weight: 600; color: var(--text); margin-bottom: .75rem; }
a  { color: #3b82f6; }

/* ── Header ── */
.page-header {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.25rem 1.5rem;
  margin-bottom: 1.25rem;
}
.page-header p { color: var(--muted); margin-top: .25rem; font-size: 0.85rem; }

/* ── Panorama ── */
.panorama-section {
  background: #000;
  border-radius: var(--radius);
  overflow: hidden;
  margin-bottom: 1.25rem;
  text-align: center;
}
.panorama-section img {
  max-width: 100%;
  max-height: 340px;
  object-fit: contain;
  display: block;
  margin: 0 auto;
}

/* ── KPI grid ── */
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: .75rem;
  margin-bottom: 1.25rem;
}
.kpi-card {
  background: var(--card);
  border: 1px solid var(--border);
  border-top: 4px solid #3b82f6;
  border-radius: var(--radius);
  padding: 1rem 1.25rem;
  text-align: center;
}
.kpi-label { font-size: .8rem; color: var(--muted); margin-bottom: .35rem; }
.kpi-value { font-size: 2rem; font-weight: 700; line-height: 1.1; }
.kpi-unit  { font-size: 1rem; font-weight: 400; }
.kpi-sub   { font-size: .8rem; color: var(--muted); margin-top: .25rem; }

/* ── Generic section card ── */
.section {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.25rem 1.5rem;
  margin-bottom: 1.25rem;
}

/* ── Bars ── */
.bars-container { display: flex; flex-direction: column; gap: .5rem; }
.bar-row   { display: flex; align-items: center; gap: .5rem; }
.bar-label { min-width: 160px; font-size: .85rem; }
.bar-bg    { flex: 1; background: #e2e8f0; border-radius: 4px; height: 14px; overflow: hidden; }
.bar-fill  { height: 100%; border-radius: 4px; transition: width .3s; }
.bar-val   { min-width: 36px; font-size: .8rem; color: var(--muted); text-align: left; }

/* ── Rows ── */
.row-details {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  margin-bottom: .5rem;
  background: #f8fafc;
  overflow: hidden;
}
.row-details summary {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: .65rem 1rem;
  cursor: pointer;
  user-select: none;
  font-size: .9rem;
  list-style: none;
  background: var(--card);
}
.row-details summary::-webkit-details-marker { display: none; }
.row-details[open] summary { border-bottom: 1px solid var(--border); }
.row-num     { font-weight: 600; }
.row-groups  { color: var(--muted); }
.row-missing { margin-right: auto; font-weight: 600; }

/* ── Group table ── */
.group-table {
  width: 100%;
  border-collapse: collapse;
  font-size: .85rem;
  margin: 0;
}
.group-table th {
  background: #f1f5f9;
  padding: .4rem .75rem;
  font-weight: 600;
  text-align: right;
  border-bottom: 2px solid var(--border);
}
.group-table td {
  padding: .35rem .75rem;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.group-table tr:last-child td { border-bottom: none; }
.conf { color: var(--muted); }

/* ── Evidence ── */
.evidence-row td { padding: 0 .75rem .5rem; background: #f8fafc; }
.evidence-list    { margin: .25rem 0 .25rem 1rem; color: var(--muted); font-size: .8rem; }

/* ── Reshoot warning ── */
.reshoot-warning {
  margin-top: .75rem;
  color: #ef4444;
  font-weight: 600;
  font-size: .9rem;
}

/* ── Diagnostics footer ── */
.diagnostics {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem 1.25rem;
  font-size: .75rem;
  color: var(--muted);
  border-top: 1px solid var(--border);
  padding-top: .75rem;
  margin-top: 1.5rem;
}
"""


def _render_html(shelf_name: str, pano_b64: str, analysis: dict) -> str:
    audit   = analysis.get("result", {})
    ts      = analysis.get("generated_at", "")
    prov    = analysis.get("provider", "")

    title = f"דוח ביקורת מדף — {_esc(shelf_name)}"

    kpis       = _render_kpis(audit)
    messiness  = _render_messiness(audit)
    rows       = _render_rows(audit)
    misplaced  = _render_misplaced(audit)
    quality    = _render_quality(audit)
    diag       = _render_diagnostics(analysis)

    return f"""<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title}</title>
  <style>{_CSS}</style>
</head>
<body>

<div class="page-header">
  <h1>{title}</h1>
  <p>ספק: {_esc(prov)} &nbsp;|&nbsp; נוצר: {_esc(ts)}</p>
</div>

<div class="panorama-section">
  <img src="data:image/jpeg;base64,{pano_b64}" alt="מדף {_esc(shelf_name)}">
</div>

{kpis}
{messiness}
{rows}
{misplaced}
{quality}
{diag}

</body>
</html>"""
