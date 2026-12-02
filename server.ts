import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { Mp3Encoder } from '@breezystack/lamejs';
import nodemailer from 'nodemailer';
import {
  AuthenticatedRequest,
  decryptSensitiveValue,
  encryptSensitiveValue,
  generateUniqueOtpCode,
  getResolvedSmtpConfig,
  hashSecret,
  isEnvAdminPasscodeConfigured,
  isValidEmail,
  needsAdminSetup,
  normalizeEmail,
  readAuthStore,
  loadAuthStore,
  flushAuthStore,
  requireAdmin,
  requireAuth,
  sendUniqueCodeEmail,
  signSessionToken,
  verifyAdminPassword,
  verifySecret,
  writeAuthStore,
} from './server/auth.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '50mb' }));

// Persistent auth store (Upstash/Vercel KV): load before each API request, flush before the response ends.
app.use('/api', async (_req, res, next) => {
  await loadAuthStore();
  const originalEnd = res.end.bind(res) as (...args: any[]) => any;
  (res as any).end = (...args: any[]) => {
    flushAuthStore().finally(() => originalEnd(...args));
    return res;
  };
  next();
});

// Initialize Google GenAI with required headers
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

/**
 * Server-side WAV to MP3 converter using @breezystack/lamejs
 */
function convertWavBufferToMp3(wavBuffer: Buffer): Buffer {
  let offset = 12;
  let channels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = 44;
  let dataLength = wavBuffer.length - 44;

  while (offset < wavBuffer.length - 8) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);

    if (chunkId === 'fmt ') {
      channels = wavBuffer.readUInt16LE(offset + 10);
      sampleRate = wavBuffer.readUInt32LE(offset + 12);
      bitsPerSample = wavBuffer.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataLength = Math.min(chunkSize, wavBuffer.length - dataOffset);
      break;
    }
    offset += 8 + chunkSize;
  }

  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.floor(dataLength / bytesPerSample / channels);
  const mp3Encoder = new Mp3Encoder(channels, sampleRate, 128);
  const mp3Chunks: Buffer[] = [];

  if (channels === 1) {
    const samples = new Int16Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
      const pos = dataOffset + i * 2;
      if (pos + 1 < wavBuffer.length) {
        samples[i] = wavBuffer.readInt16LE(pos);
      }
    }
    const mp3Buf = mp3Encoder.encodeBuffer(samples);
    if (mp3Buf.length > 0) {
      mp3Chunks.push(Buffer.from(mp3Buf));
    }
  } else {
    const left = new Int16Array(numSamples);
    const right = new Int16Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
      const pos = dataOffset + i * 4;
      if (pos + 3 < wavBuffer.length) {
        left[i] = wavBuffer.readInt16LE(pos);
        right[i] = wavBuffer.readInt16LE(pos + 2);
      }
    }
    const mp3Buf = mp3Encoder.encodeBuffer(left, right);
    if (mp3Buf.length > 0) {
      mp3Chunks.push(Buffer.from(mp3Buf));
    }
  }

  const endBuf = mp3Encoder.flush();
  if (endBuf.length > 0) {
    mp3Chunks.push(Buffer.from(endBuf));
  }

  return Buffer.concat(mp3Chunks);
}

/**
 * Robust retry and fallback helper for Gemini models.
 * Automatically handles transient 503 UNAVAILABLE ("high demand") and 429 rate limits
 * by cascading through alternative available models and applying exponential backoff.
 */
async function generateContentWithRetry(options: {
  models: string[];
  contents: any;
  config?: any;
  passes?: number;
}) {
  const { models, contents, config, passes = 2 } = options;
  let lastError: any = null;

  for (let pass = 0; pass < passes; pass++) {
    for (const model of models) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents,
          config,
        });
        return { response, modelUsed: model };
      } catch (err: any) {
        lastError = err;
        const msg = err?.message || '';
        const isTransient =
          msg.includes('503') ||
          msg.includes('429') ||
          msg.includes('high demand') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('overloaded');

        if (!isTransient) {
          throw err;
        }
      }
    }
    if (pass < passes - 1) {
      await new Promise((resolve) => setTimeout(resolve, 600 + pass * 400));
    }
  }

  throw lastError;
}

// 1. Translation Endpoint (Authenticated)
app.post('/api/translate', requireAuth, async (req, res) => {
  try {
    const { text, targetLanguage, sourceLanguage } = req.body;

    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Teks tidak boleh kosong' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY belum dikonfigurasi.',
      });
    }

    const prompt = `Anda adalah penerjemah bahasa dunia profesional dan akurat.
Tugas Anda adalah menerjemahkan teks berikut ke bahasa sasaran dengan setia, alami, dan mempertahankan intonasi serta konteks.

Teks Asal:
"${text}"

Bahasa Sasaran: ${targetLanguage || 'Bahasa Indonesia'}
${sourceLanguage && sourceLanguage !== 'auto' ? `Bahasa Asal: ${sourceLanguage}` : 'Deteksi bahasa asal secara otomatis dari bahasa apa pun di dunia.'}

Format respon yang DIHARUSKAN berupa JSON dengan struktur persis seperti schema.
Sertakan juga:
1. Transliterasi/cara baca fonetik Latin (romanization) untuk teks hasil jika bahasa sasaran menggunakan aksara non-latin (Arab, Mandarin, Jepang, Korea, Hindi, Rusia, dll.).
2. Transliterasi Latin untuk teks asal (sourceRomanization) jika teks asal menggunakan aksara non-latin.
3. 2-3 alternatif terjemahan jika ada variasi padanan kata yang lazim.
4. Perkiraan tingkat formalitas ('Formal', 'Netral', atau 'Kasual').`;

    // High availability cascade: gemini-4-hydrogen -> gemini-3.1-flash-lite
    const { response, modelUsed } = await generateContentWithRetry({
      models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            translatedText: {
              type: Type.STRING,
              description: 'Teks hasil terjemahan akurat dalam bahasa sasaran',
            },
            detectedSourceLanguage: {
              type: Type.STRING,
              description: 'Nama bahasa asal yang terdeteksi',
            },
            detectedSourceLanguageCode: {
              type: Type.STRING,
              description: 'Kode bahasa asal (misal id, en, ja, ar, zh, fr, de, es, dll.)',
            },
            targetLanguage: {
              type: Type.STRING,
              description: 'Nama bahasa sasaran',
            },
            romanization: {
              type: Type.STRING,
              description: 'Cara baca dalam huruf Latin / transliterasi untuk hasil terjemahan (jika aksara non-latin, kosongkan jika sudah latin)',
            },
            sourceRomanization: {
              type: Type.STRING,
              description: 'Cara baca dalam huruf Latin / transliterasi untuk teks asal (jika teks asal beraksara non-latin)',
            },
            alternatives: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Variasi atau alternatif terjemahan lain yang alami',
            },
            formality: {
              type: Type.STRING,
              description: 'Tingkat kesopanan atau gaya bahasa: Formal, Netral, atau Kasual',
            },
            notes: {
              type: Type.STRING,
              description: 'Catatan nuansa makna, tata bahasa, atau pelafalan ringkas',
            },
          },
          required: ['translatedText', 'detectedSourceLanguage'],
        },
      },
    });

    const rawText = response.text?.trim() || '{}';
    const resultText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    let parsed: any = {};
    try {
      parsed = JSON.parse(resultText);
    } catch {
      parsed = { translatedText: resultText, detectedSourceLanguage: sourceLanguage || 'Otomatis' };
    }

    return res.json({
      success: true,
      translatedText: parsed.translatedText || text,
      detectedSourceLanguage: parsed.detectedSourceLanguage || 'Otomatis',
      detectedSourceLanguageCode: parsed.detectedSourceLanguageCode || '',
      targetLanguage: parsed.targetLanguage || targetLanguage,
      romanization: parsed.romanization || '',
      sourceRomanization: parsed.sourceRomanization || '',
      alternatives: parsed.alternatives || [],
      formality: parsed.formality || 'Netral',
      notes: parsed.notes || '',
      modelUsed,
    });
  } catch (err: any) {
    console.error('Translation error:', err);
    const msg = err?.message || '';
    const isHighDemand = msg.includes('503') || msg.includes('high demand') || msg.includes('UNAVAILABLE');

    return res.status(isHighDemand ? 503 : 500).json({
      error: isHighDemand
        ? 'Layanan AI sedang menerima lonjakan permintaan (503). Sistem sedang mencoba kembali...'
        : (err?.message || 'Gagal menerjemahkan teks.'),
      isTemporary: isHighDemand,
    });
  }
});

// 2. Speech Synthesis (TTS) Endpoint (Authenticated)
app.post('/api/tts', requireAuth, async (req, res) => {
  try {
    const {
      text,
      languageName = 'Bahasa Indonesia',
      voiceName = 'Kore', // 'Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'
      stylePrompt = '',
      moodPrompt = '',
      accentPrompt = '',
      tempo = 1.0,
      personaId = '',
    } = req.body;

    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Teks tidak boleh kosong' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY belum dikonfigurasi pada server.',
      });
    }

    // Build comprehensive style instructions for Gemini TTS
    let tempoInstruction = 'spoken at natural normal pace.';
    if (tempo <= 0.6) {
      tempoInstruction = 'spoken very slowly, deliberately, enunciating clearly word by word.';
    } else if (tempo <= 0.85) {
      tempoInstruction = 'spoken at a calm, relaxed, slightly slower gentle pace.';
    } else if (tempo >= 1.4) {
      tempoInstruction = 'spoken at a brisk, rapid, energetic fast tempo.';
    } else if (tempo >= 1.15) {
      tempoInstruction = 'spoken at an upbeat, brisk, lively tempo.';
    }

    const styleParts = [
      `Language: ${languageName}`,
      stylePrompt || 'Clear natural human voice',
      moodPrompt || 'Warm and pleasant tone',
      accentPrompt || 'Native standard clear accent',
      tempoInstruction,
    ];

    const combinedStyle = styleParts.filter(Boolean).join('. ');

    // Call Gemini TTS with automatic retry and model cascade
    const { response: ttsResponse } = await generateContentWithRetry({
      models: ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'],
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: text.trim(),
              speechMetadata: {
                style: combinedStyle,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voiceName },
          },
        },
      },
    });

    const wavBase64 =
      ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

    if (!wavBase64) {
      throw new Error('Tidak ada data audio yang diterima dari model AI.');
    }

    // Convert WAV buffer to MP3
    const wavBuffer = Buffer.from(wavBase64, 'base64');
    let mp3Base64 = '';
    try {
      const mp3Buffer = convertWavBufferToMp3(wavBuffer);
      mp3Base64 = mp3Buffer.toString('base64');
    } catch (mp3Err) {
      console.warn('Server MP3 conversion notice:', mp3Err);
    }

    return res.json({
      success: true,
      wavBase64,
      mp3Base64,
      voiceName,
      personaId,
      combinedStyle,
      sizeBytes: wavBuffer.length,
    });
  } catch (err: any) {
    console.error('TTS error:', err);
    return res.status(500).json({
      error: err?.message || 'Gagal menghasilkan suara audio.',
    });
  }
});

// 3. Audio Transcription Endpoint (Authenticated)
app.post('/api/transcribe', requireAuth, async (req, res) => {
  try {
    const {
      audioBase64,
      mimeType = 'audio/mp3',
      languageName = '',
      includeTimestamps = true,
    } = req.body;

    if (!audioBase64 || typeof audioBase64 !== 'string') {
      return res.status(400).json({ error: 'File atau rekaman audio tidak boleh kosong.' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY belum dikonfigurasi pada server.',
      });
    }

    // Normalize common browser/OS MIME types for Gemini
    let normalizedMime = String(mimeType).split(';')[0].trim().toLowerCase();
    if (normalizedMime === 'audio/mpeg' || normalizedMime === 'audio/mpga') {
      normalizedMime = 'audio/mp3';
    } else if (normalizedMime === 'audio/x-wav' || normalizedMime === 'audio/wave') {
      normalizedMime = 'audio/wav';
    } else if (normalizedMime === 'audio/x-m4a' || normalizedMime === 'audio/m4a') {
      normalizedMime = 'audio/mp4';
    } else if (!normalizedMime.startsWith('audio/') && !normalizedMime.startsWith('video/')) {
      normalizedMime = 'audio/mp3';
    }

    const langHintText =
      languageName && languageName !== 'Deteksi Otomatis'
        ? ` The spoken language is expected to be ${languageName}.`
        : ' Auto-detect the spoken language accurately (supports all world languages including Indonesian, regional languages, English, Arabic, Japanese, Mandarin, etc.).';

    const promptText = includeTimestamps
      ? `Transcribe this audio verbatim word-for-word in its original spoken language.${langHintText} Format each spoken sentence or segment on a new line prefixed with a timestamp in [MM:SS] format (for example: [00:00] Halo semuanya.). Keep natural punctuation and clear formatting. Return only the transcription.`
      : `Transcribe this audio verbatim word-for-word in its original spoken language.${langHintText} Return only the clean transcription text with proper punctuation and paragraphs.`;

    const audioPart = {
      inlineData: {
        mimeType: normalizedMime,
        data: audioBase64,
      },
    };

    const { response, modelUsed } = await generateContentWithRetry({
      models: ['gemini-3.5-transcribe', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      contents: {
        parts: [audioPart, { text: promptText }],
      },
    });

    const transcriptText = (response.text ?? '').trim();

    if (!transcriptText) {
      return res.status(422).json({
        error: 'Audio tidak mengandung ucapan yang dapat ditranskrip atau format tidak terbaca.',
      });
    }

    return res.json({
      success: true,
      transcript: transcriptText,
      modelUsed,
    });
  } catch (err: any) {
    console.error('Transcription error:', err);
    const msg = err?.message || '';
    const isHighDemand =
      msg.includes('503') || msg.includes('high demand') || msg.includes('UNAVAILABLE');

    return res.status(isHighDemand ? 503 : 500).json({
      error: isHighDemand
        ? 'Layanan transkrip sedang padat sementara. Silakan coba lagi beberapa saat.'
        : msg || 'Gagal melakukan transkrip audio.',
      isTemporary: isHighDemand,
    });
  }
});

// ============================================================================
// 4. Authentication & Admin Dashboard Routes
// ============================================================================

const failedAttemptTracker = new Map<string, { count: number; lockedUntil: number }>();

function checkRateLimit(key: string, maxAttempts = 8, lockMs = 5 * 60 * 1000): number | null {
  const rec = failedAttemptTracker.get(key);
  if (!rec) return null;
  if (rec.lockedUntil > Date.now()) {
    return Math.ceil((rec.lockedUntil - Date.now()) / 1000);
  }
  if (rec.lockedUntil !== 0 && rec.lockedUntil <= Date.now()) {
    failedAttemptTracker.delete(key);
  }
  return null;
}

function recordFailedAttempt(key: string, maxAttempts = 8, lockMs = 5 * 60 * 1000) {
  const rec = failedAttemptTracker.get(key) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= maxAttempts) {
    rec.lockedUntil = Date.now() + lockMs;
  }
  failedAttemptTracker.set(key, rec);
}

function clearFailedAttempts(key: string) {
  failedAttemptTracker.delete(key);
}

// Public Auth Config (booleans only, never exposes secrets)
app.get('/api/auth/public-config', (_req, res) => {
  const store = readAuthStore();
  const smtp = getResolvedSmtpConfig();
  return res.json({
    accessPasswordAvailable: Boolean(
      store.settings.accessPasswordEnabled && store.settings.accessPasswordHash
    ),
    smtpConfigured: smtp.configured,
    needsAdminSetup: needsAdminSetup(),
  });
});

// Verify current session
app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  return res.json({
    success: true,
    user: {
      email: req.auth!.sub,
      role: req.auth!.role,
      name: req.auth!.name || (req.auth!.role === 'admin' ? 'Administrator' : 'Pengguna'),
    },
  });
});

// Register Email + automatically issue & send first unique verification code
app.post('/api/auth/register', async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Format alamat email tidak valid.' });
    }

    const store = readAuthStore();
    const existing = store.users.find((u) => u.email === email);

    if (existing) {
      return res.status(409).json({
        error: 'Email ini sudah terdaftar. Silakan masuk menggunakan email Anda.',
      });
    }

    const newUser = {
      email,
      name: name || email.split('@')[0],
      active: true,
      createdAt: Date.now(),
    };
    store.users.push(newUser);

    // Issue unique code immediately
    const code = generateUniqueOtpCode();
    const smtp = getResolvedSmtpConfig();
    store.pendingOtps = store.pendingOtps.filter((o) => o.email !== email);
    store.pendingOtps.push({
      email,
      codeHash: hashSecret(code),
      encryptedPreview: smtp.configured ? undefined : encryptSensitiveValue(code),
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
      createdAt: Date.now(),
    });
    writeAuthStore(store);

    const emailResult = await sendUniqueCodeEmail(email, code);

    return res.json({
      success: true,
      emailSent: emailResult.sent,
      message: emailResult.sent
        ? `Email berhasil didaftarkan! Kode unik verifikasi telah dikirim ke ${email}.`
        : 'Email berhasil didaftarkan dan kode unik telah dibuat. Pengiriman email otomatis belum diaktifkan di Dashboard Admin — hubungi Admin untuk kode unik atau cek Dashboard Admin.',
    });
  } catch (err: any) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Gagal mendaftarkan email.' });
  }
});

// Request Unique Verification Code for Registered Email
app.post('/api/auth/request-code', async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Masukkan alamat email yang valid.' });
    }

    const store = readAuthStore();
    const user = store.users.find((u) => u.email === email);
    if (!user) {
      return res.status(404).json({
        error: 'Email belum terdaftar. Silakan daftar email terlebih dahulu.',
      });
    }
    if (!user.active) {
      return res.status(403).json({
        error: 'Akun email ini sedang dinonaktifkan oleh Admin.',
      });
    }

    // 25-second cooldown per email
    const existingOtp = store.pendingOtps.find((o) => o.email === email);
    if (existingOtp && Date.now() - existingOtp.createdAt < 25000) {
      const waitSec = Math.ceil((25000 - (Date.now() - existingOtp.createdAt)) / 1000);
      return res.status(429).json({
        error: `Tunggu ${waitSec} detik sebelum meminta kode unik baru.`,
      });
    }

    const code = generateUniqueOtpCode();
    const smtp = getResolvedSmtpConfig();
    store.pendingOtps = store.pendingOtps.filter((o) => o.email !== email);
    store.pendingOtps.push({
      email,
      codeHash: hashSecret(code),
      encryptedPreview: smtp.configured ? undefined : encryptSensitiveValue(code),
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
      createdAt: Date.now(),
    });
    writeAuthStore(store);

    const emailResult = await sendUniqueCodeEmail(email, code);

    return res.json({
      success: true,
      emailSent: emailResult.sent,
      message: emailResult.sent
        ? `Kode unik baru telah dikirim ke email ${email}. Berlaku 10 menit.`
        : 'Kode unik telah dibuat, namun pengiriman email SMTP belum dikonfigurasi oleh Admin. Hubungi Admin atau lihat kode di Dashboard Admin.',
    });
  } catch (err: any) {
    console.error('Request code error:', err);
    return res.status(500).json({ error: 'Gagal memproses kode unik.' });
  }
});

// Verify Email + Unique Code
app.post('/api/auth/verify-code', (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';

  if (!isValidEmail(email) || !code) {
    return res.status(400).json({ error: 'Email dan kode unik harus diisi.' });
  }

  const store = readAuthStore();
  const user = store.users.find((u) => u.email === email);
  if (!user) {
    return res.status(404).json({ error: 'Email belum terdaftar. Silakan daftar email dulu.' });
  }
  if (!user.active) {
    return res.status(403).json({ error: 'Akun email ini sedang dinonaktifkan oleh Admin.' });
  }

  const otpIndex = store.pendingOtps.findIndex((o) => o.email === email);
  if (otpIndex === -1) {
    return res.status(400).json({ error: 'Kode unik belum dibuat atau sudah kedaluwarsa. Minta kode baru.' });
  }

  const otp = store.pendingOtps[otpIndex];
  if (otp.expiresAt <= Date.now()) {
    store.pendingOtps.splice(otpIndex, 1);
    writeAuthStore(store);
    return res.status(400).json({ error: 'Kode unik telah kedaluwarsa. Silakan kirim ulang kode baru.' });
  }

  if (otp.attempts >= 5) {
    store.pendingOtps.splice(otpIndex, 1);
    writeAuthStore(store);
    return res.status(429).json({ error: 'Terlalu banyak percobaan salah. Silakan minta kode unik baru.' });
  }

  if (!verifySecret(code, otp.codeHash)) {
    otp.attempts += 1;
    writeAuthStore(store);
    return res.status(401).json({ error: 'Kode unik tidak cocok. Periksa kembali email Anda.' });
  }

  // Verified! Remove OTP and update login timestamp
  store.pendingOtps.splice(otpIndex, 1);
  user.lastLoginAt = Date.now();
  writeAuthStore(store);

  const token = signSessionToken({
    sub: user.email,
    role: 'user',
    name: user.name,
  });

  return res.json({
    success: true,
    token,
    user: {
      email: user.email,
      name: user.name,
      role: 'user',
    },
  });
});

// Login with Registered Email + Admin-Configured Access Password (only if enabled)
app.post('/api/auth/login-password', (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!isValidEmail(email) || !password) {
    return res.status(400).json({ error: 'Email dan password akses wajib diisi.' });
  }

  const rateKey = `user_pwd:${req.ip}:${email}`;
  const lockedSec = checkRateLimit(rateKey);
  if (lockedSec) {
    return res.status(429).json({
      error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${lockedSec} detik.`,
    });
  }

  const store = readAuthStore();
  if (!store.settings.accessPasswordEnabled || !store.settings.accessPasswordHash) {
    return res.status(403).json({
      error: 'Akses menggunakan password sedang dimatikan oleh Admin. Silakan masuk dengan kode unik email.',
    });
  }

  const user = store.users.find((u) => u.email === email);
  if (!user) {
    return res.status(404).json({
      error: 'Email belum terdaftar. Silakan daftar email terlebih dahulu.',
    });
  }
  if (!user.active) {
    return res.status(403).json({ error: 'Akun email ini sedang dinonaktifkan oleh Admin.' });
  }

  if (!verifySecret(password, store.settings.accessPasswordHash)) {
    recordFailedAttempt(rateKey);
    return res.status(401).json({ error: 'Password akses salah.' });
  }

  clearFailedAttempts(rateKey);
  user.lastLoginAt = Date.now();
  writeAuthStore(store);

  const token = signSessionToken({
    sub: user.email,
    role: 'user',
    name: user.name,
  });

  return res.json({
    success: true,
    token,
    user: {
      email: user.email,
      name: user.name,
      role: 'user',
    },
  });
});

// First-Run Admin Password Setup (only allowed if ADMIN_PASSCODE env is unset AND no hash claimed yet)
app.post('/api/auth/admin-setup', (req, res) => {
  if (!needsAdminSetup()) {
    return res.status(403).json({ error: 'Password Admin sudah dikonfigurasi.' });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 4 || password.length > 128) {
    return res.status(400).json({ error: 'Password Admin minimal 4 karakter.' });
  }

  const store = readAuthStore();
  if (store.settings.adminPasswordHash) {
    return res.status(403).json({ error: 'Password Admin sudah diklaim sebelumnya.' });
  }

  store.settings.adminPasswordHash = hashSecret(password);
  writeAuthStore(store);

  const token = signSessionToken({
    sub: 'admin',
    role: 'admin',
    name: 'Administrator',
  });

  return res.json({
    success: true,
    token,
    user: {
      email: 'admin',
      name: 'Administrator',
      role: 'admin',
    },
  });
});

// Admin Login
app.post('/api/auth/admin-login', (req, res) => {
  if (needsAdminSetup()) {
    return res.status(400).json({ error: 'Silakan atur password Admin terlebih dahulu.' });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    return res.status(400).json({ error: 'Password Admin wajib diisi.' });
  }

  const rateKey = `admin_login:${req.ip}`;
  const lockedSec = checkRateLimit(rateKey);
  if (lockedSec) {
    return res.status(429).json({
      error: `Terlalu banyak percobaan salah. Coba lagi dalam ${lockedSec} detik.`,
    });
  }

  if (!verifyAdminPassword(password)) {
    recordFailedAttempt(rateKey);
    return res.status(401).json({ error: 'Password Admin salah.' });
  }

  clearFailedAttempts(rateKey);
  const token = signSessionToken({
    sub: 'admin',
    role: 'admin',
    name: 'Administrator',
  });

  return res.json({
    success: true,
    token,
    user: {
      email: 'admin',
      name: 'Administrator',
      role: 'admin',
    },
  });
});

// --- Admin Dashboard Protected Routes ---

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const store = readAuthStore();
  const smtp = getResolvedSmtpConfig();
  const now = Date.now();

  return res.json({
    success: true,
    users: store.users.map((u) => ({
      email: u.email,
      name: u.name,
      active: u.active,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt || null,
    })),
    settings: {
      accessPasswordEnabled: store.settings.accessPasswordEnabled,
      hasAccessPassword: Boolean(store.settings.accessPasswordHash),
      envAdminPasscodeActive: isEnvAdminPasscodeConfigured(),
      smtp: {
        configured: smtp.configured,
        source: smtp.source,
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        user: smtp.user,
        from: smtp.from,
        hasPassword: Boolean(smtp.pass),
      },
    },
    pendingOtps: store.pendingOtps
      .filter((o) => o.expiresAt > now)
      .map((o) => ({
        email: o.email,
        createdAt: o.createdAt,
        expiresAt: o.expiresAt,
        previewCode: o.encryptedPreview ? decryptSensitiveValue(o.encryptedPreview) : null,
      })),
  });
});

// Toggle Access Password ON/OFF and/or update Access Password
app.post('/api/admin/access-password', requireAdmin, (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  const store = readAuthStore();

  if (newPassword) {
    if (newPassword.length < 4 || newPassword.length > 128) {
      return res.status(400).json({ error: 'Password akses minimal 4 karakter.' });
    }
    store.settings.accessPasswordHash = hashSecret(newPassword);
  }

  if (enabled && !store.settings.accessPasswordHash) {
    return res.status(400).json({
      error: 'Atur password akses terlebih dahulu sebelum mengaktifkan mode password akses.',
    });
  }

  store.settings.accessPasswordEnabled = enabled;
  writeAuthStore(store);

  return res.json({
    success: true,
    accessPasswordEnabled: store.settings.accessPasswordEnabled,
    hasAccessPassword: Boolean(store.settings.accessPasswordHash),
    message: enabled
      ? 'Login dengan password akses diaktifkan.'
      : 'Login dengan password akses dimatikan. Pengguna hanya bisa masuk via kode unik email.',
  });
});

// Add user email manually from Admin Dashboard
app.post('/api/admin/users', requireAdmin, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';

  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Format email tidak valid.' });
  }

  const store = readAuthStore();
  if (store.users.some((u) => u.email === email)) {
    return res.status(409).json({ error: 'Email sudah terdaftar.' });
  }

  store.users.push({
    email,
    name: name || email.split('@')[0],
    active: true,
    createdAt: Date.now(),
  });
  writeAuthStore(store);

  return res.json({ success: true });
});

// Toggle user active/inactive
app.patch('/api/admin/users', requireAdmin, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const active = Boolean(req.body?.active);

  const store = readAuthStore();
  const user = store.users.find((u) => u.email === email);
  if (!user) {
    return res.status(404).json({ error: 'Email pengguna tidak ditemukan.' });
  }

  user.active = active;
  writeAuthStore(store);

  return res.json({ success: true });
});

// Delete registered email
app.delete('/api/admin/users', requireAdmin, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const store = readAuthStore();
  store.users = store.users.filter((u) => u.email !== email);
  store.pendingOtps = store.pendingOtps.filter((o) => o.email !== email);
  writeAuthStore(store);

  return res.json({ success: true });
});

// Save SMTP settings in Admin Dashboard
app.post('/api/admin/smtp', requireAdmin, (req, res) => {
  const host = typeof req.body?.host === 'string' ? req.body.host.trim() : '';
  const port = Number(req.body?.port) || 587;
  const secure = Boolean(req.body?.secure);
  const user = typeof req.body?.user === 'string' ? req.body.user.trim() : '';
  const pass = typeof req.body?.pass === 'string' ? req.body.pass : '';
  const from = typeof req.body?.from === 'string' ? req.body.from.trim() : '';

  const store = readAuthStore();
  store.settings.smtpHost = host;
  store.settings.smtpPort = port;
  store.settings.smtpSecure = secure;
  store.settings.smtpUser = user;
  store.settings.smtpFrom = from || user;
  if (pass) {
    store.settings.smtpPassEncrypted = encryptSensitiveValue(pass);
  }
  writeAuthStore(store);

  return res.json({
    success: true,
    message: 'Pengaturan SMTP email berhasil disimpan.',
  });
});

// Test SMTP delivery
app.post('/api/admin/smtp-test', requireAdmin, async (req, res) => {
  const testEmail = normalizeEmail(req.body?.testEmail);
  if (!isValidEmail(testEmail)) {
    return res.status(400).json({ error: 'Masukkan email tujuan tes yang valid.' });
  }

  const smtp = getResolvedSmtpConfig();
  if (!smtp.configured) {
    return res.status(400).json({ error: 'Lengkapi host, username, dan password SMTP terlebih dahulu.' });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
    });
    await transporter.sendMail({
      from: smtp.from,
      to: testEmail,
      subject: 'Tes Pengiriman Email - SuaraGlobal',
      text: 'Pengaturan SMTP email SuaraGlobal berfungsi dengan baik! Kode unik verifikasi siap dikirim ke pengguna.',
    });
    return res.json({ success: true, message: `Email tes berhasil dikirim ke ${testEmail}.` });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Gagal mengirim email tes.' });
  }
});

// Update Admin Password (when not overridden by process.env.ADMIN_PASSCODE)
app.post('/api/admin/admin-password', requireAdmin, (req, res) => {
  if (isEnvAdminPasscodeConfigured()) {
    return res.status(400).json({
      error: 'Password Admin dikontrol oleh variabel lingkungan ADMIN_PASSCODE di Settings > Secrets.',
    });
  }

  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (!verifyAdminPassword(currentPassword)) {
    return res.status(401).json({ error: 'Password Admin saat ini salah.' });
  }
  if (newPassword.length < 4 || newPassword.length > 128) {
    return res.status(400).json({ error: 'Password Admin baru minimal 4 karakter.' });
  }

  const store = readAuthStore();
  store.settings.adminPasswordHash = hashSecret(newPassword);
  writeAuthStore(store);

  return res.json({ success: true, message: 'Password Admin berhasil diperbarui.' });
});

// Setup Vite in Dev or Static files in Prod
async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
