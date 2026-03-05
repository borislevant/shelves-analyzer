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
const AUDIT_PROMPT = `
You are an expert retail shelf auditor with computer vision expertise. Analyze this supermarket shelf image.
Your task: identify ALL gaps, missing products, and issues on the shelf, and provide their PRECISE LOCATIONS as bounding boxes.
The image coordinate system: x=0,y=0 is TOP-LEFT. x=1.0,y=1.0 is BOTTOM-RIGHT.
Use normalized coordinates (0.0 to 1.0) for all bounding boxes.

Return ONLY valid JSON with this exact structure (no markdown, no explanation):
{
  "shelf_rows": <integer>,
  "total_products_detected": <integer>,
  "compliance_score": <0-100>,
  "osa_score": <0-100>,
  "overall_condition": "EXCELLENT|GOOD|FAIR|POOR",
  "gaps": [
    {
      "id": <integer>,
      "type": "OUT_OF_STOCK|LOW_STOCK|MISPLACED|PRICE_TAG_MISSING|WRONG_ORIENTATION",
      "severity": "HIGH|MEDIUM|LOW",
      "bbox": { "x": <0-1>, "y": <0-1>, "w": <0-1>, "h": <0-1> },
      "row": <shelf row number, 1=top>,
      "description": "<concise description>",
      "recommended_action": "<specific action to fix this>"
    }
  ],
  "recommendations": ["<action 1>", "<action 2>", "<action 3>"]
}
Be precise with bounding boxes. A gap bbox should tightly surround the empty space or problematic area.
If no gaps found, return an empty gaps array.`;

function average(values) {
  if (!values.length) return 0;
  return values.reduce((a,b)=>a+b,0)/values.length;
}

function combineResults(results) {
  const valid = results.filter(r=>r);
  if(!valid.length) return null;

  const shelf_rows = Math.round(average(valid.map(r=>r.shelf_rows)));
  const total_products_detected =
    Math.round(average(valid.map(r=>r.total_products_detected)));

  const compliance_score =
    average(valid.map(r=>r.compliance_score));

  const osa_score =
    average(valid.map(r=>r.osa_score));

  const gaps = valid.flatMap(r=>r.gaps||[]);

  return {
    shelf_rows,
    total_products_detected,
    compliance_score,
    osa_score,
    overall_condition:"FAIR",
    gaps,
    recommendations:[]
  };
}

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

// Call OpenAI gpt-5.2-pro (Responses API)
async function analyzeWithOpenAI(base64Image) {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const response = await client.responses.create({
    model: 'gpt-5.2-pro',
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: AUDIT_PROMPT },
          { type: 'input_image', image_url: `data:image/jpeg;base64,${base64Image}` }
        ]
      }
    ],
    max_output_tokens: 4096
  });
  const text = response.output_text;
  const cleaned = text.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();
  return JSON.parse(cleaned);
}

// Call Google Gemini 2.5 Pro
async function analyzeWithGemini(base64Image) {
  const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);
  const model = genAI.getGenerativeModel({ model: 'gemini-2.5-pro' });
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

  const validResults = [
  openaiResult.status === 'fulfilled' ? openaiResult.value : null,
  geminiResult.status === 'fulfilled' ? geminiResult.value : null,
  claudeResult.status === 'fulfilled' ? claudeResult.value : null
].filter(Boolean);

  const ensemble = validResults.length? combineResults(validResults): null;
  res.json({
    openai: openaiResult.status === 'fulfilled'
      ? { result: openaiResult.value }
      : { error: openaiResult.reason?.message || 'Unknown error' },
    gemini: geminiResult.status === 'fulfilled'
      ? { result: geminiResult.value }
      : { error: geminiResult.reason?.message || 'Unknown error' },
    claude: claudeResult.status === 'fulfilled'
      ? { result: claudeResult.value }
      : { error: claudeResult.reason?.message || 'Unknown error' },
    ensemble
  });
});

app.listen(PORT, () => {
  console.log(`Shelves Analyzer running at http://localhost:${PORT}`);
});
