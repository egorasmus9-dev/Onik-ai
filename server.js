import express from 'express';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config();
const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.OPENAI_API_KEY;

app.disable('x-powered-by');
app.use(express.json({ limit: '25kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// Простое ограничение частоты запросов: не более 5 генераций за 15 минут с одного IP.
const requestCounts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS = 5;
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of requestCounts) if (now - entry.start >= WINDOW_MS) requestCounts.delete(ip);
}, 60_000).unref();

app.post('/api/generate', async (req, res) => {
  if (!API_KEY) return res.status(503).json({ error: 'Сервер ещё не настроен: администратору нужно добавить API-ключ.' });

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let entry = requestCounts.get(ip);
  if (!entry || now - entry.start >= WINDOW_MS) entry = { start: now, count: 0 };
  if (entry.count >= MAX_REQUESTS) {
    const waitSeconds = Math.ceil((WINDOW_MS - (now - entry.start)) / 1000);
    return res.status(429).json({ error: `Лимит генераций достигнут. Попробуй через ${Math.ceil(waitSeconds / 60)} мин.` });
  }

  const { prompt, style = '', ratio = '1:1' } = req.body || {};
  if (typeof prompt !== 'string' || !prompt.trim()) return res.status(400).json({ error: 'Напиши описание изображения.' });
  if (prompt.length > 1200) return res.status(400).json({ error: 'Описание слишком длинное. Максимум 1200 символов.' });

  const sizes = { '1:1': '1024x1024', '16:9': '1536x1024', '9:16': '1024x1536' };
  if (!Object.hasOwn(sizes, ratio)) return res.status(400).json({ error: 'Неизвестный формат изображения.' });
  const allowedStyles = ['Фотореализм', 'Аниме', '3D render', 'Пиксель-арт', 'Киберпанк', 'Мультфильм', 'Акварель'];
  const safeStyle = allowedStyles.includes(style) ? style : '';
  const fullPrompt = safeStyle ? `${prompt.trim()}. Visual style: ${safeStyle}.` : prompt.trim();

  entry.count += 1;
  requestCounts.set(ip, entry);

  try {
    const apiResponse = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.6-flare',
        prompt: fullPrompt,
        n: 1,
        size: sizes[ratio],
        quality: 'medium',
        output_format: 'png'
      })
    });

    const result = await apiResponse.json().catch(() => ({}));
    if (!apiResponse.ok) {
      const message = result?.error?.message || 'Сервис генерации вернул ошибку.';
      const status = apiResponse.status === 429 ? 429 : 502;
      return res.status(status).json({ error: message.slice(0, 350) });
    }
    const base64 = result?.data?.[0]?.b64_json;
    if (!base64) return res.status(502).json({ error: 'Сервис не вернул файл изображения.' });
    return res.json({ imageDataUrl: `data:image/png;base64,${base64}` });
  } catch (error) {
    console.error('Image generation request failed:', error?.message || 'unknown error');
    return res.status(502).json({ error: 'Не удалось связаться с сервисом генерации. Попробуй позже.' });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true, service: 'Onik by AI' }));
app.listen(PORT, '0.0.0.0', () => console.log(`Onik by AI запущен на порту ${PORT}`));
