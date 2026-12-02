import React, { useState, useRef, useEffect } from 'react';
import {
  FileText,
  Upload,
  Mic,
  Square,
  Download,
  Copy,
  Check,
  Sparkles,
  Trash2,
  Languages,
  Wand2,
  Clock,
  ChevronDown,
  FileAudio,
  RotateCcw,
  Subtitles,
} from 'lucide-react';
import { Language } from '../data/languages';
import { downloadBlob } from '../utils/audioEncoder';

export interface TranscriptHistoryItem {
  id: string;
  fileName: string;
  languageName: string;
  transcript: string;
  timestamp: number;
}

interface TranscriptToolPageProps {
  authToken: string;
  onAuthExpired?: () => void;
  selectedLanguage: Language | null; // null means Deteksi Otomatis
  onSelectAutoLanguage: () => void;
  onOpenLanguageModal: () => void;
  onSendToTranslate: (text: string) => void;
  onSendToStudio: (text: string) => void;
  latestStudioAudio?: {
    wavBase64: string;
    label: string;
  } | null;
  showToast: (text: string, type?: 'success' | 'error' | 'info') => void;
}

/**
 * Helper to convert [MM:SS] lines or plain sentences into a valid .SRT subtitle string
 */
function buildSrtContent(rawTranscript: string): string {
  const lines = rawTranscript
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const timeRegex = /^\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s*(.+)$/;

  const formatSrtTime = (totalSeconds: number) => {
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = Math.floor(totalSeconds % 60);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)},000`;
  };

  interface Cue {
    startSec: number;
    text: string;
  }

  const parsedCues: Cue[] = [];
  let hasAnyTimestamp = false;

  for (const line of lines) {
    const match = line.match(timeRegex);
    if (match) {
      hasAnyTimestamp = true;
      let startSec = 0;
      if (match[3] !== undefined) {
        // HH:MM:SS
        startSec = parseInt(match[1], 10) * 3600 + parseInt(match[2], 10) * 60 + parseInt(match[3], 10);
      } else {
        // MM:SS
        startSec = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
      }
      parsedCues.push({ startSec, text: match[4].trim() });
    } else {
      parsedCues.push({
        startSec: parsedCues.length > 0 ? parsedCues[parsedCues.length - 1].startSec + 4 : 0,
        text: line,
      });
    }
  }

  // If no timestamps were present in text, split by sentences for cleaner SRT cues
  let finalCues: Cue[] = parsedCues;
  if (!hasAnyTimestamp) {
    const sentences = rawTranscript
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    finalCues = sentences.map((s, idx) => ({
      startSec: idx * 4,
      text: s,
    }));
  }

  return finalCues
    .map((cue, idx) => {
      const nextCue = finalCues[idx + 1];
      const endSec = nextCue && nextCue.startSec > cue.startSec ? nextCue.startSec : cue.startSec + 4;
      return `${idx + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(endSec)}\n${cue.text}\n`;
    })
    .join('\n');
}

export const TranscriptToolPage: React.FC<TranscriptToolPageProps> = ({
  authToken,
  onAuthExpired,
  selectedLanguage,
  onSelectAutoLanguage,
  onOpenLanguageModal,
  onSendToTranslate,
  onSendToStudio,
  latestStudioAudio,
  showToast,
}) => {
  // Audio source state
  const [inputMode, setInputMode] = useState<'upload' | 'record'>('upload');
  const [audioFileName, setAudioFileName] = useState<string>('');
  const [audioMimeType, setAudioMimeType] = useState<string>('');
  const [audioBase64, setAudioBase64] = useState<string>('');
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string>('');
  const [audioFileSize, setAudioFileSize] = useState<number>(0);

  // Microphone recording state
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingSeconds, setRecordingSeconds] = useState<number>(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Transcription options & result
  const [includeTimestamps, setIncludeTimestamps] = useState<boolean>(true);
  const [isTranscribing, setIsTranscribing] = useState<boolean>(false);
  const [transcriptResult, setTranscriptResult] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  // History
  const [history, setHistory] = useState<TranscriptHistoryItem[]>([]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('suaraglobal_transcript_history');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) setHistory(parsed.slice(0, 12));
      }
    } catch (e) {
      console.warn(e);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (audioPreviewUrl && audioPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(audioPreviewUrl);
      }
    };
  }, [audioPreviewUrl]);

  const saveHistory = (item: TranscriptHistoryItem) => {
    setHistory((prev) => {
      const updated = [item, ...prev.filter((i) => i.id !== item.id)].slice(0, 12);
      try {
        localStorage.setItem('suaraglobal_transcript_history', JSON.stringify(updated));
      } catch (e) {
        console.warn(e);
      }
      return updated;
    });
  };

  // Convert File or Blob to base64
  const loadAudioBlob = (blob: Blob, name: string, mime: string) => {
    if (blob.size > 25 * 1024 * 1024) {
      showToast('Ukuran file audio maksimal 25 MB.', 'error');
      return;
    }

    if (audioPreviewUrl && audioPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(audioPreviewUrl);
    }

    const url = URL.createObjectURL(blob);
    setAudioPreviewUrl(url);
    setAudioFileName(name);
    setAudioMimeType(mime || blob.type || 'audio/mp3');
    setAudioFileSize(blob.size);

    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const base64Part = result.includes(',') ? result.split(',')[1] : result;
      setAudioBase64(base64Part);
    };
    reader.readAsDataURL(blob);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    loadAudioBlob(file, file.name, file.type || 'audio/mp3');
    showToast(`File "${file.name}" siap ditranskrip!`, 'info');
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('audio/') && !file.type.startsWith('video/')) {
      showToast('Silakan unggah file audio atau video (MP3, WAV, M4A, OGG, WEBM).', 'error');
      return;
    }
    loadAudioBlob(file, file.name, file.type || 'audio/mp3');
    showToast(`File "${file.name}" siap ditranskrip!`, 'info');
  };

  // Start / Stop Microphone Recording
  const handleStartRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';

      const recorder = new MediaRecorder(stream, { mimeType });
      recordedChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        const blob = new Blob(recordedChunksRef.current, { type: mimeType.split(';')[0] });
        const ext = mimeType.includes('mp4') ? 'm4a' : 'webm';
        const fileName = `rekaman_suara_${new Date().toLocaleTimeString('id-ID').replace(/[:.]/g, '-')}.${ext}`;
        loadAudioBlob(blob, fileName, mimeType.split(';')[0]);
        showToast('Rekaman selesai! Klik "Mulai Transkrip Sekarang".', 'success');
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      timerRef.current = setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch (err: any) {
      console.error('Mic recording error:', err);
      showToast('Izin mikrofon ditolak atau perangkat tidak ditemukan.', 'error');
    }
  };

  const handleStopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  // Load latest generated audio from Studio
  const handleLoadStudioAudio = () => {
    if (!latestStudioAudio) return;
    if (audioPreviewUrl && audioPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(audioPreviewUrl);
    }
    setAudioBase64(latestStudioAudio.wavBase64);
    setAudioMimeType('audio/wav');
    setAudioFileName(`studio_${latestStudioAudio.label}.wav`);
    setAudioPreviewUrl(`data:audio/wav;base64,${latestStudioAudio.wavBase64}`);
    setAudioFileSize(Math.round((latestStudioAudio.wavBase64.length * 3) / 4));
    showToast('Audio terakhir dari Studio berhasil dimuat!', 'info');
  };

  // Execute Transcription via Server
  const handleTranscribe = async () => {
    if (!audioBase64) {
      showToast('Silakan unggah file audio atau rekam suara terlebih dahulu.', 'error');
      return;
    }

    setIsTranscribing(true);
    try {
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          audioBase64,
          mimeType: audioMimeType || 'audio/mp3',
          languageName: selectedLanguage ? selectedLanguage.name : 'Deteksi Otomatis',
          includeTimestamps,
        }),
      });

      if (res.status === 401 || res.status === 403) {
        onAuthExpired?.();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success || !data.transcript) {
        throw new Error(data.error || 'Gagal melakukan transkrip audio.');
      }

      setTranscriptResult(data.transcript);
      saveHistory({
        id: `tr_${Date.now()}`,
        fileName: audioFileName || 'Audio Tanpa Nama',
        languageName: selectedLanguage ? selectedLanguage.name : 'Deteksi Otomatis',
        transcript: data.transcript,
        timestamp: Date.now(),
      });
      showToast('Transkrip audio selesai! Anda dapat mengunduh hasilnya.', 'success');
    } catch (err: any) {
      console.error('Transcribe error:', err);
      showToast(err.message || 'Gagal melakukan transkrip audio.', 'error');
    } finally {
      setIsTranscribing(false);
    }
  };

  // Download Handlers (.TXT, .SRT, .DOC)
  const getBaseFilename = () => {
    const cleanName = (audioFileName || 'transkrip')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_');
    return `transkrip_${cleanName}_${Date.now()}`;
  };

  const handleDownloadTxt = () => {
    if (!transcriptResult.trim()) return;
    const blob = new Blob([transcriptResult], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, `${getBaseFilename()}.txt`);
    showToast('Berhasil mengunduh transkrip (.TXT)!', 'success');
  };

  const handleDownloadSrt = () => {
    if (!transcriptResult.trim()) return;
    const srtContent = buildSrtContent(transcriptResult);
    const blob = new Blob([srtContent], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, `${getBaseFilename()}.srt`);
    showToast('Berhasil mengunduh subtitle transkrip (.SRT)!', 'success');
  };

  const handleDownloadDoc = () => {
    if (!transcriptResult.trim()) return;
    const escaped = transcriptResult
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\r?\n/g, '<br/>');

    const htmlDoc = `<!DOCTYPE html>
<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
<head><meta charset='utf-8'><title>Hasil Transkrip OKSTUDIOVOICE</title>
<style>body{font-family:Arial,sans-serif;line-height:1.6;padding:24px;color:#1e293b;}h1{color:#4338ca;font-size:20px;margin-bottom:4px;}.meta{color:#64748b;font-size:12px;margin-bottom:20px;border-bottom:1px solid #e2e8f0;padding-bottom:10px;}</style>
</head>
<body>
<h1>Hasil Transkrip Audio - OKSTUDIOVOICE</h1>
<div class="meta">Sumber: ${audioFileName || 'Rekaman Audio'} | Tanggal: ${new Date().toLocaleString('id-ID')}</div>
<div>${escaped}</div>
</body></html>`;

    const blob = new Blob(['\ufeff', htmlDoc], { type: 'application/msword;charset=utf-8' });
    downloadBlob(blob, `${getBaseFilename()}.doc`);
    showToast('Berhasil mengunduh dokumen transkrip (.DOC)!', 'success');
  };

  const handleCopy = () => {
    if (!transcriptResult.trim()) return;
    navigator.clipboard.writeText(transcriptResult);
    setCopied(true);
    showToast('Hasil transkrip disalin ke clipboard!', 'success');
    setTimeout(() => setCopied(false), 2000);
  };

  const handleClearAudio = () => {
    if (audioPreviewUrl && audioPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(audioPreviewUrl);
    }
    setAudioFileName('');
    setAudioMimeType('');
    setAudioBase64('');
    setAudioPreviewUrl('');
    setAudioFileSize(0);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const formatTimer = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const wordCount = transcriptResult.trim()
    ? transcriptResult.trim().split(/\s+/).length
    : 0;

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Top Banner */}
      <div className="rounded-3xl bg-linear-to-r from-violet-700 via-indigo-600 to-blue-600 p-6 sm:p-7 text-white shadow-lg shadow-indigo-600/15 relative overflow-hidden">
        <div className="absolute -right-10 -bottom-10 w-60 h-60 bg-white/10 rounded-full blur-2xl pointer-events-none" />
        <div className="relative z-10 max-w-2xl space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 backdrop-blur-md text-xs font-bold tracking-wide">
            <FileText className="w-3.5 h-3.5 text-amber-300" />
            Alat Transkrip Audio & Suara ke Teks
          </div>
          <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight">
            Ubah Rekaman Suara atau File Audio Menjadi Teks Akurat
          </h2>
          <p className="text-xs sm:text-sm text-indigo-100 leading-relaxed">
            Unggah file audio (MP3, WAV, M4A, OGG) atau rekam suara langsung dari mikrofon, lalu hasil transkrip siap dibaca dan diunduh dalam format <strong>.TXT, .SRT, atau .DOC</strong>.
          </p>
        </div>
      </div>

      {/* Main Two-Column Grid: Left Input Audio, Right Transcript Result */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT COLUMN: Audio Upload / Recorder + Settings (5 cols) */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white/95 backdrop-blur-xs rounded-3xl p-5 border border-slate-200/90 shadow-xs space-y-4">
            {/* Mode Switcher */}
            <div className="flex items-center p-1 bg-slate-100 rounded-2xl border border-slate-200/70">
              <button
                type="button"
                onClick={() => setInputMode('upload')}
                className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  inputMode === 'upload'
                    ? 'bg-white text-indigo-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Upload className="w-3.5 h-3.5 text-indigo-600" />
                <span>Unggah File Audio</span>
              </button>
              <button
                type="button"
                onClick={() => setInputMode('record')}
                className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  inputMode === 'record'
                    ? 'bg-white text-rose-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Mic className="w-3.5 h-3.5 text-rose-600" />
                <span>Rekam Suara</span>
              </button>
            </div>

            {/* UPLOAD MODE */}
            {inputMode === 'upload' && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all ${
                  isDragging
                    ? 'border-indigo-500 bg-indigo-50/70'
                    : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50/80'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,video/mp4,video/webm,.mp3,.wav,.m4a,.ogg,.webm,.aac,.flac"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 mx-auto flex items-center justify-center mb-3">
                  <FileAudio className="w-6 h-6" />
                </div>
                <p className="text-sm font-bold text-slate-800">
                  Klik atau Seret File Audio ke Sini
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Mendukung MP3, WAV, M4A, OGG, WEBM, FLAC (Maks. 25 MB)
                </p>
              </div>
            )}

            {/* RECORD MODE */}
            {inputMode === 'record' && (
              <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-6 text-center space-y-4">
                <div className="space-y-1">
                  <p className="text-sm font-bold text-slate-800">
                    {isRecording ? 'Sedang Merekam Suara...' : 'Rekam Suara Langsung'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {isRecording
                      ? 'Bicara dengan jelas ke mikrofon, lalu klik Berhenti.'
                      : 'Tekan tombol mikrofon di bawah untuk mulai merekam.'}
                  </p>
                </div>

                {isRecording && (
                  <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-rose-100 text-rose-700 font-mono text-sm font-bold">
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-ping" />
                    <span>{formatTimer(recordingSeconds)}</span>
                  </div>
                )}

                <div className="flex justify-center">
                  {!isRecording ? (
                    <button
                      type="button"
                      onClick={handleStartRecording}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm shadow-md shadow-rose-500/25 active:scale-95 transition-all"
                    >
                      <Mic className="w-5 h-5" />
                      <span>Mulai Rekam</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStopRecording}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm shadow-md active:scale-95 transition-all"
                    >
                      <Square className="w-4 h-4 fill-current" />
                      <span>Selesai & Simpan Rekaman</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Quick Import from Studio if available */}
            {latestStudioAudio && (
              <button
                type="button"
                onClick={handleLoadStudioAudio}
                className="w-full py-2 px-3 rounded-xl bg-indigo-50/70 hover:bg-indigo-100/80 text-indigo-800 border border-indigo-200/70 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                <span>Gunakan Audio Terakhir dari Studio ({latestStudioAudio.label})</span>
              </button>
            )}

            {/* Loaded Audio Preview */}
            {audioPreviewUrl && (
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/90 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 truncate">{audioFileName}</p>
                    <p className="text-[11px] text-slate-500">
                      {formatBytes(audioFileSize)} • Siap ditranskrip
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearAudio}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                    title="Hapus audio"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <audio controls src={audioPreviewUrl} className="w-full h-9" />
              </div>
            )}

            {/* Language & Timestamp Settings */}
            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">Bahasa di Dalam Audio:</span>
                <div className="flex items-center gap-1.5">
                  {selectedLanguage && (
                    <button
                      type="button"
                      onClick={onSelectAutoLanguage}
                      className="text-[11px] text-slate-500 hover:text-indigo-600 underline"
                    >
                      Otomatis
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onOpenLanguageModal}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 text-xs font-bold border border-slate-200/80 transition-colors"
                  >
                    <span>{selectedLanguage ? selectedLanguage.flag : '🌐'}</span>
                    <span>{selectedLanguage ? selectedLanguage.name : 'Deteksi Otomatis'}</span>
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  </button>
                </div>
              </div>

              <label className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-200/70 cursor-pointer">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-600" />
                  <div>
                    <p className="text-xs font-bold text-slate-800">Sertakan Penanda Waktu [00:00]</p>
                    <p className="text-[10px] text-slate-500">Memudahkan ekspor ke format subtitle .SRT</p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={includeTimestamps}
                  onChange={(e) => setIncludeTimestamps(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 rounded"
                />
              </label>
            </div>

            {/* Primary Transcribe CTA */}
            <button
              type="button"
              onClick={handleTranscribe}
              disabled={!audioBase64 || isTranscribing || isRecording}
              className="w-full py-3.5 px-5 rounded-2xl text-sm sm:text-base font-bold text-white bg-linear-to-r from-violet-600 via-indigo-600 to-blue-600 hover:from-violet-700 hover:to-blue-700 shadow-md shadow-indigo-500/25 active:scale-98 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2"
            >
              <FileText className="w-5 h-5" />
              <span>{isTranscribing ? 'Sedang Mentranskrip Audio...' : 'Mulai Transkrip Sekarang'}</span>
            </button>
          </div>
        </div>

        {/* RIGHT COLUMN: Transcript Output & Download Panel (7 cols) */}
        <div className="lg:col-span-7 flex flex-col">
          <div className="bg-white/95 backdrop-blur-xs rounded-3xl p-5 border border-slate-200/90 shadow-xs flex-1 flex flex-col justify-between space-y-4">
            {/* Result Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <FileText className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-slate-900">
                    Hasil Transkrip Teks
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {transcriptResult
                      ? `${wordCount} kata • ${transcriptResult.length} karakter (dapat diedit sebelum diunduh)`
                      : 'Hasil transkrip akan muncul secara otomatis di sini'}
                  </p>
                </div>
              </div>

              {transcriptResult && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-bold transition-colors"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Tersalin' : 'Salin'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTranscriptResult('')}
                    className="p-1.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                    title="Bersihkan hasil"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            {/* Editable Transcript Output Area */}
            <div className="flex-1 min-h-[260px] flex flex-col">
              {isTranscribing ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-3 bg-slate-50/70 rounded-2xl border border-slate-100">
                  <div className="w-10 h-10 rounded-full border-4 border-indigo-200 border-t-indigo-600 animate-spin" />
                  <p className="text-sm font-bold text-indigo-900">
                    Mendengarkan dan menulis transkrip...
                  </p>
                  <p className="text-xs text-slate-500 max-w-xs">
                    AI sedang mengenali ucapan dan menyusun teks transkrip secara akurat.
                  </p>
                </div>
              ) : transcriptResult ? (
                <textarea
                  value={transcriptResult}
                  onChange={(e) => setTranscriptResult(e.target.value)}
                  className="w-full flex-1 min-h-[260px] p-4 rounded-2xl bg-slate-50/70 border border-slate-200/80 text-slate-900 text-sm sm:text-base leading-relaxed focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-y"
                  placeholder="Hasil transkrip..."
                />
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-2.5 bg-slate-50/60 rounded-2xl border border-dashed border-slate-200">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
                    <FileText className="w-6 h-6" />
                  </div>
                  <p className="text-sm font-bold text-slate-700">
                    Belum Ada Hasil Transkrip
                  </p>
                  <p className="text-xs text-slate-500 max-w-sm">
                    Unggah file rekaman atau rekam suara Anda di panel sebelah kiri, kemudian tekan tombol <strong>"Mulai Transkrip Sekarang"</strong>.
                  </p>
                </div>
              )}
            </div>

            {/* DOWNLOAD & NEXT ACTIONS FOOTER */}
            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Download className="w-3.5 h-3.5 text-emerald-600" />
                    Unduh Hasil Transkrip:
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Pilih format berkas yang Anda butuhkan
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadTxt}
                    disabled={!transcriptResult.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-xs disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh .TXT</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadSrt}
                    disabled={!transcriptResult.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-xs disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                  >
                    <Subtitles className="w-3.5 h-3.5" />
                    <span>Unduh .SRT</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadDoc}
                    disabled={!transcriptResult.trim()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold shadow-xs disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Unduh .DOC</span>
                  </button>
                </div>
              </div>

              {/* Bridge to Translate & Studio */}
              {transcriptResult.trim() && (
                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => onSendToTranslate(transcriptResult)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200/70 text-xs font-bold transition-colors"
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>Terjemahkan Hasil Ini</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onSendToStudio(transcriptResult)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200/70 text-xs font-bold transition-colors"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>Ubah Jadi Suara Karakter</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Transcript History */}
      {history.length > 0 && (
        <div className="bg-white/90 backdrop-blur-xs rounded-3xl p-5 border border-slate-200/80 shadow-xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h3 className="font-bold text-slate-900 text-sm">
              Riwayat Transkrip ({history.length})
            </h3>
            <button
              type="button"
              onClick={() => {
                setHistory([]);
                localStorage.removeItem('suaraglobal_transcript_history');
                showToast('Riwayat transkrip dibersihkan.', 'info');
              }}
              className="text-xs text-rose-500 hover:text-rose-700 font-semibold"
            >
              Hapus Semua
            </button>
          </div>

          <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
            {history.map((item) => (
              <div
                key={item.id}
                onClick={() => {
                  setTranscriptResult(item.transcript);
                  setAudioFileName(item.fileName);
                  showToast(`Transkrip "${item.fileName}" dimuat.`, 'info');
                }}
                className="py-2.5 px-3 rounded-2xl hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-3 text-xs transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="font-bold text-slate-800 truncate">{item.fileName}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold">
                      {item.languageName}
                    </span>
                  </div>
                  <p className="text-slate-600 truncate">"{item.transcript}"</p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const blob = new Blob([item.transcript], { type: 'text/plain;charset=utf-8' });
                      downloadBlob(blob, `transkrip_${item.id}.txt`);
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold flex items-center gap-1"
                    title="Unduh TXT"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>TXT</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHistory((prev) => {
                        const updated = prev.filter((i) => i.id !== item.id);
                        localStorage.setItem('suaraglobal_transcript_history', JSON.stringify(updated));
                        return updated;
                      });
                    }}
                    className="p-1.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    title="Hapus"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
