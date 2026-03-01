import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import OpenAI from 'openai';
import { GoogleGenerativeAI } from '@google/generative-ai';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const AUDIT_PROMPT = `You are a retail shelf auditor. Analyze this shelf image and return a JSON with:
- shelf_rows: number of rows detected
- per_row: for each row, list the products visible (brand, product name, variant, facing count)
- empty_slots: estimated count and location of gaps
- shelf_condition: cleanliness, label visibility, any pricing issues
Return only valid JSON. The output is in Hebrew`;

// GET /api/images — sorted list of JPG files in data/
app.get('/api/images', (req, res) => {
  try {
    const files = fs.readdirSync(DATA_DIR)
      .filter(f => /\.(jpg|jpeg)$/i.test(f))
      .sort();
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/image/:filename — serve a single image
app.get('/api/image/:filename', (req, res) => {
  const filename = path.basename(req.params.filename); // prevent path traversal
  const filepath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filepath)) return res.status(404).json({ error: 'Not found' });
  res.sendFile(filepath);
});

// Resize image and return base64 JPEG string
async function prepareImage(filename) {
  const filepath = path.join(DATA_DIR, path.basename(filename));
  const buffer = await sharp(filepath)
    .resize({ width: 1280, withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return buffer.toString('base64');
}

// Call OpenAI gpt-4o
async function analyzeWithOpenAI(base64Image) {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await client.chat.completions.create({
    model: 'gpt-4o',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: AUDIT_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64Image}` } }
        ]
      }
    ],
    max_tokens: 4096,
    response_format: { type: 'json_object' }
  });
  const text = response.choices[0].message.content;
  return JSON.parse(text);
}

// Call Google Gemini 2.0 Flash
async function analyzeWithGemini(base64Image) {
  const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);
  const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });
  const result = await model.generateContent([
    AUDIT_PROMPT,
    { inlineData: { mimeType: 'image/jpeg', data: base64Image } }
  ]);
  const text = result.response.text();
  // Strip markdown code fences if present
  const cleaned = text.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();
  return JSON.parse(cleaned);
}

// Call Anthropic Claude claude-opus-4-6
async function analyzeWithClaude(base64Image) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const message = await client.messages.create({
    model: 'claude-opus-4-6',
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64Image } },
          { type: 'text', text: AUDIT_PROMPT }
        ]
      }
    ]
  });
  const text = message.content[0].text;
  const cleaned = text.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();
  return JSON.parse(cleaned);
}

// POST /api/analyze — run all three in parallel
app.post('/api/analyze', async (req, res) => {
  const { filename } = req.body;
  if (!filename) return res.status(400).json({ error: 'filename required' });

  let base64Image;
  try {
    base64Image = await prepareImage(filename);
  } catch (err) {
    return res.status(500).json({ error: `Failed to load image: ${err.message}` });
  }

  const [openaiResult, geminiResult, claudeResult] = await Promise.allSettled([
    analyzeWithOpenAI(base64Image),
    analyzeWithGemini(base64Image),
    analyzeWithClaude(base64Image)
  ]);

  res.json({
    openai: openaiResult.status === 'fulfilled'
      ? { result: openaiResult.value }
      : { error: openaiResult.reason?.message || 'Unknown error' },
    gemini: geminiResult.status === 'fulfilled'
      ? { result: geminiResult.value }
      : { error: geminiResult.reason?.message || 'Unknown error' },
    claude: claudeResult.status === 'fulfilled'
      ? { result: claudeResult.value }
      : { error: claudeResult.reason?.message || 'Unknown error' }
  });
});

app.listen(PORT, () => {
  console.log(`Shelves Analyzer running at http://localhost:${PORT}`);
});
