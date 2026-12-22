/**
 * OnThiTTS v2.0 — Engine phát âm chuẩn bản xứ (GitHub Pages Ready)
 * Thứ tự ưu tiên nguồn âm thanh:
 *   1. File MP3 gốc trong ./audio/<slug>.mp3 (nếu có tải sẵn lên GitHub)
 *   2. Ghi âm người bản xứ thật (UK / US) qua Free Dictionary API (dictionaryapi.dev) cho từ đơn
 *   3. Google TTS (en-GB / en-US) tự động tách câu cho cụm từ & câu dài
 *   4. Web Speech API chọn giọng Neural/Google/Enhanced tự nhiên nhất trên thiết bị
 *
 * Mẹo chất lượng phát âm: mặc định phát 1.0x để không kéo giãn nguyên âm / méo trọng âm,
 * có nút chậm 0.75x (preservesPitch = true) cho nhu cầu nghe chậm luyện tai.
 */
(function (global) {
  'use strict';

  const DEFAULT_RATE = 1.0;
  const SLOW_RATE = 0.75;
  const AUDIO_BASE_PATH = './audio/';
  const DEFAULT_ACCENT = 'uk'; // 'uk' | 'us'
  const MAX_CHUNK_LEN = 180;

  let _activeAudio = null;
  let _activeToken = 0;
  const _blobCache = new Map();
  const _dictAudioCache = new Map();

  function normalizeText(raw) {
    return String(raw || '')
      .replace(/\bsth\b/gi, 'something')
      .replace(/\bsb\b/gi, 'somebody')
      .replace(/\s*\([^)]*\)\s*/g, (m) => ` ${m.slice(1, -1)} `)
      .replace(/\s*\/\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function primarySingleWord(raw) {
    const cleaned = String(raw || '')
      .replace(/\([^)]*\)/g, '')
      .split('/')[0]
      .trim()
      .toLowerCase();
    return /^[a-z]+(?:-[a-z]+)?$/.test(cleaned) ? cleaned : '';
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
        if (part.length <= maxLen) current = part;
        else {
          const words = part.split(/\s+/);
          let sub = '';
          for (const w of words) {
            if ((sub + ' ' + w).trim().length <= maxLen) sub = (sub + ' ' + w).trim();
            else { if (sub) chunks.push(sub); sub = w; }
          }
          current = sub;
        }
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function accentToLang(accent) {
    return accent === 'us' ? 'en-US' : 'en-GB';
  }

  function buildTtsUrl(chunk, accent = DEFAULT_ACCENT) {
    const tl = accentToLang(accent);
    return `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(tl)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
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

  function pickBestEnglishVoice(accent = DEFAULT_ACCENT) {
    const voices = global.speechSynthesis && global.speechSynthesis.getVoices
      ? global.speechSynthesis.getVoices()
      : [];
    if (!voices.length) return null;
    const targetRe = accent === 'us' ? /^en[-_]US/i : /^en[-_]GB/i;
    const scoreVoice = (v) => {
      let score = 0;
      const name = String(v.name || '');
      const lang = String(v.lang || '');
      if (targetRe.test(lang)) score += 60;
      else if (/^en/i.test(lang)) score += 20;
      else return -1;
      if (/google/i.test(name)) score += 35;
      if (/natural|neural|online|premium|enhanced/i.test(name)) score += 45;
      if (/daniel|serena|martha|samantha|ava|allison|kate|oliver|libby|sonia|aria|jenny/i.test(name)) score += 25;
      if (/espeak|festival|compact/i.test(name)) score -= 40;
      return score;
    };
    const ranked = voices
      .map((v) => ({ v, s: scoreVoice(v) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s);
    return ranked.length ? ranked[0].v : null;
  }

  function playWithSpeechSynthesis(text, opts, token) {
    const rate = typeof opts.rate === 'number' ? opts.rate : DEFAULT_RATE;
    const accent = opts.accent || DEFAULT_ACCENT;
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
    if (!('speechSynthesis' in global)) {
      onStatus('Thiết bị/khung xem trước không hỗ trợ giọng đọc — hãy mở trên trình duyệt ngoài.', true);
      return;
    }
    try {
      global.speechSynthesis.cancel();
      if (global.speechSynthesis.resume) global.speechSynthesis.resume();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = accentToLang(accent);
      utter.rate = rate;
      const picked = pickBestEnglishVoice(accent);
      if (picked) utter.voice = picked;
      const label = `${accent.toUpperCase()} • ${String(rate).replace('.', ',')}×`;
      utter.onstart = () => {
        if (token === _activeToken) onStatus(`Đang phát (${label})...`, false);
      };
      utter.onend = () => {
        if (token === _activeToken) onStatus(`Đã phát xong (${label})`, false);
      };
      utter.onerror = () => {
        if (token === _activeToken) onStatus('Khung xem trước đang chặn âm thanh — mở trực tiếp trên trình duyệt/GitHub Pages.', true);
      };
      global.speechSynthesis.speak(utter);
    } catch (_) {
      onStatus('Không phát được âm thanh trong khung xem trước này.', true);
    }
  }

  function playAudioSrc(src, rate, crossOrigin = null) {
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      audio.preload = 'auto';
      if (crossOrigin) audio.crossOrigin = crossOrigin;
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

  async function fetchDictionaryAudio(rawWord, accent = DEFAULT_ACCENT) {
    const word = primarySingleWord(rawWord);
    if (!word) return '';
    const cacheKey = `${word}_${accent}`;
    if (_dictAudioCache.has(cacheKey)) return _dictAudioCache.get(cacheKey);
    try {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
      if (!res.ok) { _dictAudioCache.set(cacheKey, ''); return ''; }
      const data = await res.json();
      const phonetics = [];
      (Array.isArray(data) ? data : []).forEach((entry) => {
        (entry.phonetics || []).forEach((p) => {
          if (p && p.audio) phonetics.push(String(p.audio).trim());
        });
      });
      if (!phonetics.length) { _dictAudioCache.set(cacheKey, ''); return ''; }
      const tag = accent === 'us' ? '-us.' : '-uk.';
      const altTag = accent === 'us' ? '-uk.' : '-us.';
      const exact = phonetics.find((u) => u.toLowerCase().includes(tag));
      const alt = phonetics.find((u) => u.toLowerCase().includes(altTag));
      const chosen = exact || alt || phonetics[0] || '';
      const normalized = chosen.startsWith('//') ? `https:${chosen}` : chosen;
      _dictAudioCache.set(cacheKey, normalized);
      return normalized;
    } catch (_) {
      return '';
    }
  }

  async function play(rawText, options = {}) {
    const text = normalizeText(rawText);
    if (!text) return;
    stop();
    const token = _activeToken;
    const rate = typeof options.rate === 'number' ? options.rate : DEFAULT_RATE;
    const accent = options.accent === 'us' ? 'us' : DEFAULT_ACCENT;
    const label = `${accent.toUpperCase()} • ${String(rate).replace('.', ',')}×`;
    const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};

    onStatus(`Đang tải giọng ${label}...`, false);

    // 1. Pre-generated local MP3 in ./audio/
    if (options.preferLocal !== false && text.length <= 80) {
      try {
        const playedLocal = await tryLocalAudio(text, rate, token);
        if (playedLocal) {
          if (token === _activeToken) onStatus(`Đã phát từ file gốc (${label})`, false);
          return;
        }
      } catch (_) {}
    }

    if (token !== _activeToken) return;

    // 2. Real human native-speaker recording (UK/US) via Free Dictionary API (single words only)
    const single = primarySingleWord(rawText);
    if (single && !String(rawText).includes('/')) {
      const dictUrl = await fetchDictionaryAudio(single, accent);
      if (token !== _activeToken) return;
      if (dictUrl) {
        try {
          onStatus(`Giọng người bản xứ (${label})...`, false);
          await playAudioSrc(dictUrl, rate);
          if (token === _activeToken) onStatus(`Đã phát giọng bản xứ (${label})`, false);
          return;
        } catch (_) {}
      }
    }

    if (token !== _activeToken) return;

    // 3. Google TTS stream (handles multi-word phrases & long sentences)
    const chunks = splitIntoChunks(text);
    try {
      for (let i = 0; i < chunks.length; i += 1) {
        if (token !== _activeToken) return;
        const url = buildTtsUrl(chunks[i], accent);
        onStatus(
          chunks.length > 1
            ? `Đang phát đoạn ${i + 1}/${chunks.length} (${label})...`
            : `Đang phát TTS (${label})...`,
          false
        );
        await playAudioSrc(url, rate);
      }
      if (token === _activeToken) onStatus(`Đã phát xong (${label})`, false);
    } catch (_) {
      if (token !== _activeToken) return;
      // 4. Highest-quality SpeechSynthesis fallback
      playWithSpeechSynthesis(text, { rate, accent, onStatus }, token);
    }
  }

  function downloadSentenceAudio(rawText, accent = DEFAULT_ACCENT) {
    const text = normalizeText(rawText);
    if (!text) return;
    const firstChunk = splitIntoChunks(text)[0] || text;
    const url = buildTtsUrl(firstChunk, accent);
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
    version: '2.0.0',
    DEFAULT_RATE,
    SLOW_RATE,
    AUDIO_BASE_PATH,
    DEFAULT_ACCENT,
    normalizeText,
    slugify,
    splitIntoChunks,
    buildTtsUrl,
    fetchDictionaryAudio,
    pickBestEnglishVoice,
    play,
    stop,
    downloadSentenceAudio
  };
})(window);