import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runAuditPipeline } from './src/pipeline/auditPipeline.js';
import { prepareImageBundle } from './src/vision/imagePrep.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/images', (req, res) => {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      return res.json([]);
    }
    const files = fs
      .readdirSync(DATA_DIR)
      .filter((f) => /\.(jpg|jpeg)$/i.test(f))
      .sort();
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/image/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filepath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filepath)) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.sendFile(filepath);
});

app.post('/api/analyze', async (req, res) => {
  const filename = req.body?.filename;
  if (!filename) {
    return res.status(400).json({ error: 'filename required' });
  }

  const fullpath = path.join(DATA_DIR, path.basename(filename));
  let imageBundle;
  try {
    imageBundle = await prepareImageBundle(fullpath);
  } catch (err) {
    return res.status(500).json({ error: `Failed to load image: ${err.message}` });
  }

  const providers = ['openai', 'gemini', 'claude'];
  const settled = await Promise.allSettled(
    providers.map((provider) =>
      runAuditPipeline({
        provider,
        filename,
        imageBundle,
      })
    )
  );

  const response = {};
  for (let i = 0; i < providers.length; i += 1) {
    const provider = providers[i];
    const item = settled[i];
    if (item.status === 'fulfilled') {
      response[provider] = {
        result: item.value.audit,
        diagnostics: {
          cache_hit: item.value.cacheHit,
          attempts: item.value.attempts,
          elapsed_ms: item.value.elapsedMs,
          schema_valid: item.value.schemaValid,
        },
      };
    } else {
      response[provider] = {
        error: item.reason?.message || 'Unknown error',
      };
    }
  }

  res.json(response);
});

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Shelves Analyzer running at http://localhost:${PORT}`);
});
