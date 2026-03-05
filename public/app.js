(() => {
  'use strict';

  // State
  let images = [];
  let currentIndex = 0;

  // DOM refs
  const img        = document.getElementById('shelf-image');
  const placeholder = document.getElementById('image-placeholder');
  const counter    = document.getElementById('image-counter');
  const nameEl     = document.getElementById('image-name');
  const btnBack    = document.getElementById('btn-back');
  const btnNext    = document.getElementById('btn-next');
  const btnAnalyze = document.getElementById('btn-analyze');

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
      renderResult('ensemble', data.ensemble
        ? { result: data.ensemble }
        : { error: 'No ensemble result (all models failed)' });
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
