(() => {
  'use strict';

  // State
  let images = [];
  let currentIndex = 0;

  // DOM refs
  const img         = document.getElementById('shelf-image');
  const placeholder = document.getElementById('image-placeholder');
  const counter     = document.getElementById('image-counter');
  const nameEl      = document.getElementById('image-name');
  const btnBack     = document.getElementById('btn-back');
  const btnNext     = document.getElementById('btn-next');
  const btnAnalyze  = document.getElementById('btn-analyze');
  const canvas      = document.getElementById('bbox-canvas');
  const legend      = document.getElementById('bbox-legend');
  const ctx         = canvas.getContext('2d');
  const imgContainer = document.getElementById('image-container');

  const resultBodies = {
    openai: document.querySelector('#col-openai .result-body'),
    gemini: document.querySelector('#col-gemini .result-body'),
    claude: document.querySelector('#col-claude .result-body'),
    ensemble: document.querySelector('#col-ensemble .result-body'),
  };

  // ─── Init ────────────────────────────────────────────────────────────────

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
      console.error(err);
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
    clearBboxOverlay();

    img.onload = () => {
      img.classList.add('loaded');
      placeholder.style.display = 'none';
    };
    img.onerror = () => {
      placeholder.textContent = 'שגיאה בטעינת התמונה';
    };
    img.src = `/api/image/${encodeURIComponent(filename)}`;
    updateButtons();
  }

  // ─── BBox overlay ─────────────────────────────────────────────────────────

  const MODEL_COLORS = {
    openai:   '#10a37f',
    gemini:   '#4285f4',
    claude:   '#d97706',
    ensemble: '#a855f7',
  };

  // Draw order: ensemble first (background), individuals on top
  // Each model gets a distinct dash pattern so overlapping boxes stay readable
  const MODEL_STYLE = {
    ensemble: { lineWidth: 1.5, dash: [4, 4] },
    openai:   { lineWidth: 2,   dash: [] },
    gemini:   { lineWidth: 2,   dash: [8, 3] },
    claude:   { lineWidth: 2,   dash: [2, 3] },
  };

  function clearBboxOverlay() {
    canvas.classList.remove('visible');
    legend.classList.remove('visible');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  // Returns the pixel rect of the displayed image inside the container
  // (accounts for object-fit: contain letterboxing)
  function getImageDisplayRect() {
    const cw = imgContainer.clientWidth;
    const ch = imgContainer.clientHeight;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.min(cw / iw, ch / ih);
    const w = iw * scale;
    const h = ih * scale;
    return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
  }

  function drawBboxes(resultsMap) {
    canvas.width  = imgContainer.clientWidth;
    canvas.height = imgContainer.clientHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const rect = getImageDisplayRect();
    let hasAny = false;

    // Fixed draw order: ensemble first (background), individuals on top
    const drawOrder = ['ensemble', 'openai', 'gemini', 'claude'];

    for (const model of drawOrder) {
      const payload = resultsMap[model];
      const gaps = payload?.result?.gaps;
      if (!Array.isArray(gaps) || gaps.length === 0) continue;

      const color = MODEL_COLORS[model];
      const style = MODEL_STYLE[model];
      ctx.strokeStyle = color;
      ctx.lineWidth = style.lineWidth;
      ctx.setLineDash(style.dash);

      for (const gap of gaps) {
        const b = gap.bbox;
        if (!b) continue;
        hasAny = true;
        const px = rect.x + b.x * rect.w;
        const py = rect.y + b.y * rect.h;
        const pw = b.w * rect.w;
        const ph = b.h * rect.h;

        ctx.strokeRect(px, py, pw, ph);

        // Corner dots
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        for (const [cx, cy] of [[px, py], [px + pw, py], [px, py + ph], [px + pw, py + ph]]) {
          ctx.beginPath();
          ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.setLineDash(style.dash);
      }
    }

    ctx.setLineDash([]);

    if (hasAny) {
      canvas.classList.add('visible');
      legend.classList.add('visible');
    }
  }

  function updateButtons() {
    btnBack.disabled = currentIndex === 0;
    btnNext.disabled = currentIndex === images.length - 1;
  }

  btnBack.addEventListener('click', () => {
    if (currentIndex > 0) showImage(currentIndex - 1);
  });

  btnNext.addEventListener('click', () => {
    if (currentIndex < images.length - 1) showImage(currentIndex + 1);
  });

  // ─── Analyze ─────────────────────────────────────────────────────────────

  btnAnalyze.addEventListener('click', async () => {
    if (!images.length) return;

    // Set loading state
    btnAnalyze.disabled = true;
    btnAnalyze.classList.add('loading');
    setLoadingState();

    const filename = images[currentIndex];

    try {
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename })
      });

      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        setAllError(error);
        return;
      }

      const data = await res.json();
      renderResult('openai', data.openai);
      renderResult('gemini', data.gemini);
      renderResult('claude', data.claude);
      const ensemblePayload = data.ensemble
        ? { result: data.ensemble }
        : { error: 'No ensemble result (all models failed)' };
      renderResult('ensemble', ensemblePayload);

      drawBboxes({
        openai:   data.openai,
        gemini:   data.gemini,
        claude:   data.claude,
        ensemble: ensemblePayload,
      });
    } catch (err) {
      setAllError(err.message);
    } finally {
      btnAnalyze.disabled = false;
      btnAnalyze.classList.remove('loading');
    }
  });

  function setLoadingState() {
    for (const key of Object.keys(resultBodies)) {
      resultBodies[key].innerHTML = '<div class="result-spinner">מנתח...</div>';
    }
  }

  function setAllError(msg) {
    for (const key of Object.keys(resultBodies)) {
      resultBodies[key].innerHTML = `<div class="result-error">שגיאה: ${escapeHtml(msg)}</div>`;
    }
  }

  function renderResult(key, payload) {
    const body = resultBodies[key];
    if (payload.error) {
      body.innerHTML = `<div class="result-error">${escapeHtml(payload.error)}</div>`;
    } else {
      body.innerHTML = `<pre class="result-json">${syntaxHighlight(payload.result)}</pre>`;
    }
  }

  // ─── JSON Syntax Highlight ───────────────────────────────────────────────

  function syntaxHighlight(obj) {
    const json = JSON.stringify(obj, null, 2);
    return json.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^"\\])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        let cls = 'json-number';
        if (/^"/.test(match)) {
          cls = /:$/.test(match) ? 'json-key' : 'json-string';
        } else if (/true|false/.test(match)) {
          cls = 'json-bool';
        } else if (/null/.test(match)) {
          cls = 'json-null';
        }
        return `<span class="${cls}">${escapeHtml(match)}</span>`;
      }
    );
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ─── Start ───────────────────────────────────────────────────────────────
  init();
})();
