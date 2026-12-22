/**
 * OnThiTTS — Module phát âm & tự động tạo luồng âm thanh đọc Tiếng Anh (GitHub Pages Ready)
 * Đặt file này cùng thư mục với index.html trên GitHub.
 * Nếu có sẵn file âm thanh trong thư mục ./audio/<slug>.mp3 thì sẽ ưu tiên phát ngay,
 * ngược lại tự động tách câu & tạo luồng giọng đọc tốc độ mặc định 0.75x (preservesPitch = true),
 * cuối cùng dự phòng bằng Web Speech API của trình duyệt.
 */
(function (global) {
  'use strict';

  const DEFAULT_RATE = 0.75;
  const AUDIO_BASE_PATH = './audio/';
  const DEFAULT_LANG = 'en-GB';
  const MAX_CHUNK_LEN = 180;

  let _activeAudio = null;
  let _activeToken = 0;
  const _blobCache = new Map();

  function normalizeText(raw) {
    return String(raw || '')
      .replace(/\bsth\b/gi, 'something')
      .replace(/\bsb\b/gi, 'somebody')
      .replace(/[()]/g, ' ')
      .replace(/\s*\/\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function slugify(text) {
    return normalizeText(text)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
  }

  function splitIntoChunks(text, maxLen = MAX_CHUNK_LEN) {
    const clean = normalizeText(text);
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];
    const parts = clean.split(/(?<=[.!?,;:])\s+/);
    const chunks = [];
    let current = '';
    for (const part of parts) {
      if ((current + ' ' + part).trim().length <= maxLen) {
        current = (current + ' ' + part).trim();
      } else {
        if (current) chunks.push(current);
        if (part.length <= maxLen) {
          current = part;
        } else {
          // Hard split on spaces for very long clauses
          const words = part.split(/\s+/);
          let sub = '';
          for (const w of words) {
            if ((sub + ' ' + w).trim().length <= maxLen) sub = (sub + ' ' + w).trim();
            else {
              if (sub) chunks.push(sub);
              sub = w;
            }
          }
          current = sub;
        }
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function buildTtsUrl(chunk, lang = DEFAULT_LANG) {
    return `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
  }

  function applyPitchPreserve(audio, rate) {
    audio.playbackRate = rate;
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    else if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;
    else if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
  }

  function stop() {
    _activeToken += 1;
    if (_activeAudio) {
      try {
        _activeAudio.pause();
        _activeAudio.src = '';
      } catch (_) {}
      _activeAudio = null;
    }
    if (global.speechSynthesis) {
      try { global.speechSynthesis.cancel(); } catch (_) {}
    }
  }

  function playWithSpeechSynthesis(text, opts, token) {
    const rate = typeof opts.rate === 'number' ? opts.rate : DEFAULT_RATE;
    const lang = opts.lang || DEFAULT_LANG;
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
    if (!('speechSynthesis' in global)) {
      onStatus('Thiết bị/khung xem trước không hỗ trợ giọng đọc — hãy mở trên trình duyệt ngoài.', true);
      return;
    }
    try {
      global.speechSynthesis.cancel();
      if (global.speechSynthesis.resume) global.speechSynthesis.resume();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      utter.rate = rate;
      const voices = global.speechSynthesis.getVoices ? global.speechSynthesis.getVoices() : [];
      const picked =
        voices.find((v) => /^en[-_]GB/i.test(v.lang)) ||
        voices.find((v) => /^en[-_]US/i.test(v.lang)) ||
        voices.find((v) => /^en/i.test(v.lang));
      if (picked) utter.voice = picked;
      utter.onstart = () => {
        if (token === _activeToken) onStatus(`Đang phát (${String(rate).replace('.', ',')}×)...`, false);
      };
      utter.onend = () => {
        if (token === _activeToken) onStatus(`Đã phát xong (${String(rate).replace('.', ',')}×)`, false);
      };
      utter.onerror = () => {
        if (token === _activeToken) onStatus('Khung xem trước đang chặn âm thanh — mở trực tiếp trên trình duyệt/GitHub Pages.', true);
      };
      global.speechSynthesis.speak(utter);
    } catch (_) {
      onStatus('Không phát được âm thanh trong khung xem trước này.', true);
    }
  }

  function playAudioSrc(src, rate) {
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.crossOrigin = 'anonymous';
      audio.src = src;
      applyPitchPreserve(audio, rate);
      _activeAudio = audio;
      const cleanup = () => {
        audio.removeEventListener('ended', onEnd);
        audio.removeEventListener('error', onErr);
      };
      const onEnd = () => { cleanup(); resolve(); };
      const onErr = (err) => { cleanup(); reject(err || new Error('audio_error')); };
      audio.addEventListener('ended', onEnd);
      audio.addEventListener('error', onErr);
      audio.addEventListener('playing', () => applyPitchPreserve(audio, rate), { once: true });
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => { cleanup(); reject(err); });
      }
    });
  }

  async function tryLocalAudio(text, rate, token) {
    const slug = slugify(text);
    if (!slug) return false;
    const localUrl = `${AUDIO_BASE_PATH}${slug}.mp3`;
    if (_blobCache.has(localUrl)) {
      await playAudioSrc(_blobCache.get(localUrl), rate);
      return true;
    }
    try {
      const res = await fetch(localUrl, { method: 'GET' });
      if (!res.ok) return false;
      const blob = await res.blob();
      if (!blob || blob.size === 0) return false;
      const objUrl = URL.createObjectURL(blob);
      _blobCache.set(localUrl, objUrl);
      if (token !== _activeToken) return true;
      await playAudioSrc(objUrl, rate);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function play(rawText, options = {}) {
    const text = normalizeText(rawText);
    if (!text) return;
    stop();
    const token = _activeToken;
    const rate = typeof options.rate === 'number' ? options.rate : DEFAULT_RATE;
    const lang = options.lang || DEFAULT_LANG;
    const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};

    onStatus(`Đang tải âm thanh (${String(rate).replace('.', ',')}×)...`, false);

    // 1. Check pre-generated local file in ./audio/<slug>.mp3 on GitHub Pages
    if (options.preferLocal !== false && text.length <= 80) {
      try {
        const playedLocal = await tryLocalAudio(text, rate, token);
        if (playedLocal) {
          if (token === _activeToken) onStatus(`Đã phát xong từ file gốc (${String(rate).replace('.', ',')}×)`, false);
          return;
        }
      } catch (_) {}
    }

    if (token !== _activeToken) return;

    // 2. Auto-stream TTS for any word or long sentence (split into chunks seamlessly)
    const chunks = splitIntoChunks(text);
    try {
      for (let i = 0; i < chunks.length; i += 1) {
        if (token !== _activeToken) return;
        const url = buildTtsUrl(chunks[i], lang);
        onStatus(
          chunks.length > 1
            ? `Đang phát đoạn ${i + 1}/${chunks.length} (${String(rate).replace('.', ',')}×)...`
            : `Đang phát (${String(rate).replace('.', ',')}×)...`,
          false
        );
        await playAudioSrc(url, rate);
      }
      if (token === _activeToken) onStatus(`Đã phát xong (${String(rate).replace('.', ',')}×)`, false);
    } catch (_) {
      if (token !== _activeToken) return;
      // 3. Fallback to browser Web Speech API
      playWithSpeechSynthesis(text, { rate, lang, onStatus }, token);
    }
  }

  function downloadSentenceAudio(rawText, lang = DEFAULT_LANG) {
    const text = normalizeText(rawText);
    if (!text) return;
    const firstChunk = splitIntoChunks(text)[0] || text;
    const url = buildTtsUrl(firstChunk, lang);
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.download = `${slugify(firstChunk) || 'audio'}.mp3`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  global.OnThiTTS = {
    version: '1.0.0',
    DEFAULT_RATE,
    AUDIO_BASE_PATH,
    DEFAULT_LANG,
    normalizeText,
    slugify,
    splitIntoChunks,
    buildTtsUrl,
    play,
    stop,
    downloadSentenceAudio
  };
})(window);