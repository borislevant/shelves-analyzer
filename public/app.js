(() => {
  'use strict';

  // ─── State ───────────────────────────────────────────────────────────────

  let images = [];
  let currentIndex = 0;

  // ─── DOM ─────────────────────────────────────────────────────────────────

  const img          = document.getElementById('shelf-image');
  const placeholder  = document.getElementById('image-placeholder');
  const counter      = document.getElementById('image-counter');
  const nameEl       = document.getElementById('image-name');
  const btnBack      = document.getElementById('btn-back');
  const btnNext      = document.getElementById('btn-next');
  const btnAnalyze   = document.getElementById('btn-analyze');
  const dashBody     = document.getElementById('dashboard-body');
  const statusBadge  = document.getElementById('gemini-status-badge');

  // ─── Init ─────────────────────────────────────────────────────────────────

  async function init() {
    try {
      const res = await fetch('/api/images');
      images = await res.json();
      if (!images.length) {
        placeholder.textContent = 'לא נמצאו תמונות בתיקיית data/';
        return;
      }
      showImage(0);
      updateButtons();
      btnAnalyze.disabled = false;
    } catch (err) {
      placeholder.textContent = 'שגיאה בטעינת רשימת התמונות';
    }
  }

  // ─── Navigation ──────────────────────────────────────────────────────────

  function showImage(index) {
    currentIndex = index;
    const filename = images[index];
    counter.textContent = `${index + 1} / ${images.length}`;
    nameEl.textContent = filename;

    img.classList.remove('loaded');
    placeholder.style.display = 'flex';
    img.onload  = () => { img.classList.add('loaded'); placeholder.style.display = 'none'; };
    img.onerror = () => { placeholder.textContent = 'שגיאה בטעינת התמונה'; };
    img.src = `/api/image/${encodeURIComponent(filename)}`;
    updateButtons();
  }

  function updateButtons() {
    btnBack.disabled = currentIndex === 0;
    btnNext.disabled = currentIndex === images.length - 1;
  }

  btnBack.addEventListener('click', () => { if (currentIndex > 0) showImage(currentIndex - 1); });
  btnNext.addEventListener('click', () => { if (currentIndex < images.length - 1) showImage(currentIndex + 1); });

  // ─── Analyze ─────────────────────────────────────────────────────────────

  btnAnalyze.addEventListener('click', async () => {
    if (!images.length) return;

    btnAnalyze.disabled = true;
    btnAnalyze.classList.add('loading');
    statusBadge.textContent = '';
    statusBadge.className = '';
    dashBody.innerHTML = '<div class="dash-loading">מנתח עם Gemini 2.5 Pro...</div>';

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: images[currentIndex] }),
      });

      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        showDashError(error);
        return;
      }

      const data = await res.json();
      const gemini = data.gemini;

      if (!gemini || gemini.error) {
        const msg = gemini?.error || 'תגובת Gemini אינה זמינה';
        showDashError(msg);
        setStatusBadge('error', 'שגיאה');
        return;
      }

      const ms = gemini.diagnostics?.elapsed_ms;
      setStatusBadge('success', ms ? `${(ms / 1000).toFixed(1)}s` : '✓');
      renderDashboard(gemini.result);

    } catch (err) {
      showDashError(err.message);
    } finally {
      btnAnalyze.disabled = false;
      btnAnalyze.classList.remove('loading');
    }
  });

  function setStatusBadge(type, text) {
    statusBadge.textContent = text;
    statusBadge.className = type;
  }

  function showDashError(msg) {
    dashBody.innerHTML = `<div class="dash-error">⚠ שגיאה: ${esc(msg)}</div>`;
  }

  // ─── Dashboard Entry ─────────────────────────────────────────────────────

  function renderDashboard(a) {
    dashBody.innerHTML = [
      buildSummary(a),
      buildRowAnalysis(a.rows),
      `<div class="db-row">${buildMessiness(a.messiness)}${buildMisplaced(a.misplaced_products)}</div>`,
      buildQuality(a.quality, a.need_reshoot),
    ].join('');
  }

  // ─── 1. Executive Summary ────────────────────────────────────────────────

  function buildSummary(a) {
    const missing = (a.rows ?? []).reduce((rowSum, row) =>
      rowSum + (row.groups ?? []).reduce((gSum, g) => gSum + (g.front_gap_units ?? 0), 0), 0);
    const missingC = missing === 0 ? 'green' : missing <= 10 ? 'yellow' : missing <= 25 ? 'orange' : 'red';
    const missingL = missing === 0 ? 'מלאי תקין' : missing <= 10 ? 'דרוש מילוי' : missing <= 25 ? 'חסר משמעותי' : 'קריטי';

    const score   = a.messiness?.score_0_100 ?? 0;
    const cond    = conditionInfo(score);

    const nMisplaced = a.misplaced_products?.length ?? 0;
    const misplacedC = nMisplaced === 0 ? 'green' : nMisplaced <= 2 ? 'yellow' : 'red';
    const misplacedL = nMisplaced === 0 ? 'תקין' : 'נדרש בדיקה';
    const misplacedV = nMisplaced === 0 ? '0' : String(nMisplaced);

    const reshoot  = !!a.need_reshoot;
    const reshootC = reshoot ? 'red'   : 'green';
    const reshootL = reshoot ? 'נדרש'  : 'תקין';
    const reshootV = reshoot ? 'כן'    : 'לא';

    const card = (cls, emoji, value, label, badgeC, badgeL) => `
      <div class="sum-card c-${cls}">
        <div class="sum-card-emoji">${emoji}</div>
        <div class="sum-card-value">${value}</div>
        <div class="sum-card-label">${label}</div>
        <span class="badge badge-${badgeC}">${badgeL}</span>
      </div>`;

    return `
      <div class="db-section">
        <div class="section-title">📋 סיכום מצב המדף</div>
        <div class="summary-grid">
          ${card(missingC, '📦', missing, 'פייסינגים חסרים סה"כ', missingC, missingL)}
          ${card(cond.color, '🏪', Math.round(score), 'ציון בלגן (0–100)', cond.color, cond.label)}
          ${card(misplacedC, '🔀', misplacedV, 'מוצרים שגויים', misplacedC, misplacedL)}
          ${card(reshootC, '📷', reshootV, 'צילום חוזר נדרש', reshootC, reshootL)}
        </div>
      </div>`;
  }

  function conditionInfo(score) {
    if (score < 20) return { color: 'green',  label: 'מסודר מאוד' };
    if (score < 40) return { color: 'green',  label: 'מסודר ברובו' };
    if (score < 60) return { color: 'yellow', label: 'מבולגן מעט' };
    if (score < 80) return { color: 'orange', label: 'מבולגן' };
    return           { color: 'red',    label: 'מבולגן מאוד' };
  }

  // ─── 2. Row Analysis ─────────────────────────────────────────────────────

  function buildRowAnalysis(rows) {
    if (!rows?.length) return '';

    const cards = rows.map(row => {
      const missing = (row.groups ?? []).reduce((sum, g) => sum + (g.front_gap_units ?? 0), 0);
      const cls     = missing === 0 ? 'r-ok' : missing <= 5 ? 'r-warn' : 'r-bad';
      const mc      = missing === 0 ? 'var(--green)' : missing <= 5 ? 'var(--yellow)' : 'var(--red)';

      const groups  = (row.groups ?? []).filter(g => g.label && g.label !== 'לא ניתן לזיהוי');
      const unident = (row.groups ?? []).some(g => g.label === 'לא ניתן לזיהוי');

      const statusBadges = [];
      if (missing === 0)      statusBadges.push(`<span class="badge badge-green">מלא ✓</span>`);
      else if (missing <= 5)  statusBadges.push(`<span class="badge badge-yellow">חסר ${missing} פייסינגים</span>`);
      else                    statusBadges.push(`<span class="badge badge-red">חסר ${missing} פייסינגים</span>`);
      if (unident)            statusBadges.push(`<span class="badge badge-orange">נראות חסומה</span>`);

      const chips = groups.map(g =>
        `<span class="group-chip">${esc(g.label)}</span>`
      ).join('');

      return `
        <div class="row-card ${cls}">
          <div class="row-num-box">
            <div class="row-num-label">שורה</div>
            <div class="row-num-val">${row.row_index + 1}</div>
          </div>
          <div class="row-divider"></div>
          <div class="row-content">
            <div class="row-status-line">${statusBadges.join('')}</div>
            ${chips ? `<div class="row-groups">${chips}</div>` : ''}
          </div>
          <div class="row-missing-box" style="color:${mc}">
            <div class="row-missing-count">${missing}</div>
            <div class="row-missing-label">פייסינג</div>
          </div>
        </div>`;
    }).join('');

    return `
      <div class="db-section">
        <div class="section-title">🗂 ניתוח שורות המדף</div>
        <div class="rows-list">${cards}</div>
      </div>`;
  }

  // ─── 3. Messiness ────────────────────────────────────────────────────────

  function buildMessiness(m) {
    if (!m) return '<div class="db-half"></div>';

    const score = m.score_0_100 ?? 0;
    const cond  = conditionInfo(score);
    const sc    = cond.color === 'green' ? 'var(--green)' : cond.color === 'yellow' ? 'var(--yellow)' : cond.color === 'orange' ? 'var(--orange)' : 'var(--red)';

    // Each component: inverted=true means 1 is good (alignment, density)
    //                 inverted=false means 1 is bad  (fallen, mixed, pattern)
    const comps = [
      { key: 'alignment',              label: 'יישור מוצרים',       inverted: true  },
      { key: 'density_consistency',    label: 'עקביות צפיפות',      inverted: true  },
      { key: 'fallen_or_tilted',       label: 'פריטים נפולים',      inverted: false },
      { key: 'mixed_skus',             label: 'ערבוב מוצרים',       inverted: false },
      { key: 'pattern_break_gaps',     label: 'פערים ושבירת דפוס',  inverted: false },
    ];

    const bars = comps.map(c => {
      const raw  = m.components?.[c.key] ?? 0;
      const prob = c.inverted ? (1 - raw) : raw;        // 0=good, 1=bad
      const pct  = Math.round(prob * 100);
      const col  = prob < 0.33 ? 'var(--green)' : prob < 0.66 ? 'var(--yellow)' : 'var(--red)';
      return `
        <div class="comp-row">
          <div class="comp-label">${c.label}</div>
          <div class="progress-bar">
            <div class="progress-fill" style="width:${pct}%;background:${col}"></div>
          </div>
          <div class="comp-pct">${pct}%</div>
        </div>`;
    }).join('');

    return `
      <div class="db-half">
        <div class="section-title">📐 סדר המדף</div>
        <div class="messiness-layout">
          <div class="score-box">
            <div class="score-number" style="color:${sc}">${Math.round(score)}</div>
            <div class="score-denom">מתוך 100</div>
            <span class="badge badge-${cond.color}" style="margin-top:6px">${cond.label}</span>
          </div>
          <div class="components-list">${bars}</div>
        </div>
      </div>`;
  }

  // ─── 4. Misplaced Products ───────────────────────────────────────────────

  function buildMisplaced(items) {
    items = items ?? [];

    let content;
    if (!items.length) {
      content = `
        <div class="no-misplaced">
          <span class="no-misplaced-icon">✅</span>
          <span>לא זוהו מוצרים שגויים</span>
        </div>`;
    } else {
      content = items.map(item => {
        const conf    = Math.round((item.confidence ?? 0) * 100);
        const reasons = (item.reason_codes ?? [])
          .map(r => `<span class="reason-chip">${esc(r)}</span>`)
          .join('');
        return `
          <div class="misplaced-item">
            <div class="misplaced-location">שורה ${(item.row_index ?? 0) + 1} · ${esc(item.position_hint ?? '')}</div>
            <div class="misplaced-meta">
              <span class="misplaced-conf">ביטחון ${conf}%</span>
              ${reasons}
            </div>
          </div>`;
      }).join('');
    }

    return `
      <div class="db-half">
        <div class="section-title">⚠️ מוצרים שגויים</div>
        <div class="misplaced-list">${content}</div>
      </div>`;
  }

  // ─── 5. Image Quality ────────────────────────────────────────────────────

  function buildQuality(q, need_reshoot) {
    if (!q) return '';

    const metrics = [
      { key: 'blur_score',          label: 'רמת טשטוש',           low: 0.2, high: 0.4 },
      { key: 'glare_ratio',         label: 'בוהק / השתקפות',      low: 0.25, high: 0.45 },
      { key: 'occlusion_ratio',     label: 'חסימת מבט',           low: 0.2,  high: 0.35 },
      { key: 'extreme_angle_score', label: 'עיוות זווית מצלמה',   low: 0.25, high: 0.5  },
    ];

    const cards = metrics.map(m => {
      const val   = q[m.key] ?? 0;
      const pct   = Math.round(val * 100);
      const bc    = val < m.low ? 'green' : val < m.high ? 'yellow' : 'red';
      const bl    = val < m.low ? 'תקין'  : val < m.high ? 'בינוני' : 'בעייתי';
      const fc    = val < m.low ? 'var(--green)' : val < m.high ? 'var(--yellow)' : 'var(--red)';
      return `
        <div class="quality-item">
          <div class="quality-item-head">
            <span class="quality-item-name">${m.label}</span>
            <span class="badge badge-${bc}">${bl}</span>
          </div>
          <div class="progress-bar">
            <div class="progress-fill" style="width:${pct}%;background:${fc}"></div>
          </div>
          <div class="quality-pct">${pct}%</div>
        </div>`;
    }).join('');

    const reshootBadge = need_reshoot
      ? `<span class="badge badge-red">⚠ מומלץ צילום חוזר</span>`
      : `<span class="badge badge-green">✓ איכות תמונה תקינה</span>`;

    return `
      <div class="db-section">
        <div class="quality-header">
          <div class="section-title" style="margin-bottom:0">📷 איכות התמונה</div>
          ${reshootBadge}
        </div>
        <div class="quality-grid">${cards}</div>
      </div>`;
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ─── Start ───────────────────────────────────────────────────────────────

  init();
})();
