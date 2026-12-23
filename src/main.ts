// 圣诗工坊 — 交互逻辑（精准进度拖动、同进度多版本无缝切换、全局互斥、原谱灯箱）
import './styles.css';

// 将秒数格式化为 m:ss
function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// 同步进度条视觉填充比例
function syncRangeProgress(input: HTMLInputElement): void {
  const max = Number(input.max) || 1;
  const val = Number(input.value) || 0;
  const pct = Math.min(100, Math.max(0, (val / max) * 100));
  input.style.setProperty('--progress', `${pct}%`);
}

// 全局媒体互斥管理器：同一时刻仅允许一个音频或视频发声
interface ManagedMedia {
  el: HTMLMediaElement;
  onExternalPause?: () => void;
}

const mediaRegistry: ManagedMedia[] = [];

function registerMedia(el: HTMLMediaElement, onExternalPause?: () => void): void {
  mediaRegistry.push({ el, onExternalPause });
  el.addEventListener('play', () => {
    for (const item of mediaRegistry) {
      if (item.el !== el) {
        item.onExternalPause?.();
        if (!item.el.paused) {
          item.el.pause();
        }
      }
    }
  });
}

interface SeekableAudioController {
  getPosition(): number;
  isPlayingOrPending(): boolean;
  pause(): void;
  seekTo(seconds: number, autoPlay?: boolean): void;
  switchSource(nextSrc: string, keepTime: number, resumePlay: boolean, onReady?: () => void): void;
}

// 封装通用的可拖动音频控制器：
// - 支持音频尚未加载（readyState === 0）时直接拖动进度条并自动触发加载落位
// - 拖动与底层 seeking 期间禁止 timeupdate 回写，防止滑块弹回
// - 支持无损同进度切轨，并防并发切轨串台
function createSeekableAudio(options: {
  audio: HTMLAudioElement;
  playBtn: HTMLButtonElement;
  seekInput: HTMLInputElement;
  currentEl: HTMLElement;
  totalEl: HTMLElement;
  knownDuration: number;
  setStatus?: (text: string) => void;
}): SeekableAudioController {
  const { audio, playBtn, seekInput, currentEl, totalEl, knownDuration, setStatus } = options;

  let isDragging = false;
  let pendingSeek: number | null = null;
  let pendingPlay = false;
  let switchToken = 0;

  registerMedia(audio, () => {
    pendingPlay = false;
  });

  if (knownDuration > 0) {
    seekInput.max = String(knownDuration);
    totalEl.textContent = formatTime(knownDuration);
  }
  syncRangeProgress(seekInput);

  const clampTarget = (sec: number): number => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : knownDuration;
    if (dur <= 0) return Math.max(0, sec);
    return Math.min(Math.max(0, sec), Math.max(0, dur - 0.15));
  };

  const renderPosition = (sec: number): void => {
    seekInput.value = String(sec);
    currentEl.textContent = formatTime(sec);
    syncRangeProgress(seekInput);
  };

  const applyPendingIfReady = (): void => {
    if (audio.readyState < 1) return;

    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      seekInput.max = String(audio.duration);
      totalEl.textContent = formatTime(audio.duration);
    }

    if (pendingSeek !== null) {
      const target = clampTarget(pendingSeek);
      pendingSeek = null;
      audio.currentTime = target;
      renderPosition(target);
    }

    if (pendingPlay) {
      pendingPlay = false;
      audio
        .play()
        .then(() => setStatus?.(''))
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setStatus?.('请再次点击播放按钮继续聆听。');
        });
    }
  };

  audio.addEventListener('play', () => playBtn.classList.add('is-playing'));
  audio.addEventListener('pause', () => playBtn.classList.remove('is-playing'));
  audio.addEventListener('ended', () => playBtn.classList.remove('is-playing'));

  audio.addEventListener('loadedmetadata', () => {
    applyPendingIfReady();
  });

  audio.addEventListener('seeked', () => {
    if (isDragging || pendingSeek !== null) return;
    renderPosition(audio.currentTime);
    setStatus?.('');
  });

  audio.addEventListener('timeupdate', () => {
    // 拖动过程中、底层寻址中或存在待落位跳转时，不让旧时间把滑块拽回
    if (isDragging || audio.seeking || pendingSeek !== null) return;
    renderPosition(audio.currentTime);
  });

  audio.addEventListener('error', () => {
    pendingSeek = null;
    pendingPlay = false;
    playBtn.classList.remove('is-playing');
    setStatus?.('音频加载遇到波动，请稍后重试。');
  });

  const seekTo = (seconds: number, autoPlay = false): void => {
    const target = clampTarget(seconds);
    renderPosition(target);

    if (audio.readyState >= 1) {
      pendingSeek = null;
      audio.currentTime = target;
      if (autoPlay && audio.paused) {
        audio.play().catch(() => {});
      }
    } else {
      // 音频处于 preload="none" 尚未载入时，记录目标秒数并主动载入元数据
      pendingSeek = target;
      if (autoPlay) pendingPlay = true;
      setStatus?.('正在缓冲定位…');
      audio.load();
    }
  };

  // 播放/暂停按钮
  playBtn.addEventListener('click', () => {
    if (audio.paused) {
      if (audio.readyState >= 1 && pendingSeek !== null) {
        audio.currentTime = clampTarget(pendingSeek);
        pendingSeek = null;
      }
      audio
        .play()
        .then(() => setStatus?.(''))
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setStatus?.('浏览器未能开始播放，请再次点击播放。');
        });
    } else {
      pendingPlay = false;
      audio.pause();
    }
  });

  // 滑块交互：兼容鼠标点击、鼠标拖出轨道释放、触屏拖动及键盘左右方向键
  const finishDrag = () => {
    if (!isDragging) return;
    isDragging = false;
    seekTo(Number(seekInput.value), false);
  };

  seekInput.addEventListener('pointerdown', () => {
    isDragging = true;
    // 即便指针拖出滑块区域再松开，也能可靠结束拖动并落位
    window.addEventListener('pointerup', finishDrag, { once: true });
    window.addEventListener('pointercancel', finishDrag, { once: true });
  });

  seekInput.addEventListener('input', () => {
    isDragging = true;
    const val = Number(seekInput.value);
    currentEl.textContent = formatTime(val);
    syncRangeProgress(seekInput);
  });

  seekInput.addEventListener('change', finishDrag);

  return {
    getPosition(): number {
      return pendingSeek ?? (isDragging ? Number(seekInput.value) : audio.currentTime);
    },
    isPlayingOrPending(): boolean {
      return !audio.paused || pendingPlay;
    },
    pause(): void {
      pendingPlay = false;
      audio.pause();
    },
    seekTo,
    switchSource(nextSrc: string, keepTime: number, resumePlay: boolean, onReady?: () => void): void {
      const myToken = ++switchToken;
      audio.pause();
      audio.src = nextSrc;

      // 从未播放且进度为 0 时保持惰性加载，避免切标签浪费流量
      if (!resumePlay && keepTime <= 0) {
        pendingSeek = null;
        pendingPlay = false;
        audio.preload = 'none';
        renderPosition(0);
        setStatus?.('');
        onReady?.();
        return;
      }

      pendingSeek = keepTime;
      pendingPlay = resumePlay;
      renderPosition(keepTime);

      audio.addEventListener(
        'loadedmetadata',
        () => {
          if (myToken !== switchToken) return;
          onReady?.();
        },
        { once: true }
      );
      audio.load();
    },
  };
}

// 初始化同曲多版本切换播放器
function initAudioStudios(): void {
  const studios = document.querySelectorAll<HTMLElement>('.audio-studio');

  studios.forEach((studio) => {
    const audio = studio.querySelector<HTMLAudioElement>('[data-role="audio"]');
    const playBtn = studio.querySelector<HTMLButtonElement>('[data-action="toggle"]');
    const seekInput = studio.querySelector<HTMLInputElement>('[data-role="seek"]');
    const currentEl = studio.querySelector<HTMLElement>('[data-role="current"]');
    const totalEl = studio.querySelector<HTMLElement>('[data-role="total"]');
    const labelEl = studio.querySelector<HTMLElement>('[data-role="label"]');
    const statusEl = studio.querySelector<HTMLElement>('[data-role="status"]');
    const variantBtns = Array.from(studio.querySelectorAll<HTMLButtonElement>('.variant-btn'));

    if (!audio || !playBtn || !seekInput || !currentEl || !totalEl || !labelEl || !statusEl) {
      return;
    }

    const setStatus = (text: string) => {
      statusEl.textContent = text;
      statusEl.hidden = text.length === 0;
    };

    const controller = createSeekableAudio({
      audio,
      playBtn,
      seekInput,
      currentEl,
      totalEl,
      knownDuration: Number(studio.dataset.duration ?? '0'),
      setStatus,
    });

    variantBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSrc = btn.dataset.src;
        const nextLabel = btn.dataset.label ?? btn.textContent ?? '';
        if (!nextSrc || btn.classList.contains('is-active')) return;

        const savedTime = controller.getPosition();
        const wasPlaying = controller.isPlayingOrPending();

        variantBtns.forEach((other) => {
          const active = other === btn;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-selected', active ? 'true' : 'false');
        });

        labelEl.textContent = nextLabel;
        if (wasPlaying) {
          setStatus(`正在切换至「${btn.textContent?.trim()}」…`);
        }

        controller.switchSource(nextSrc, savedTime, wasPlaying, () => {
          if (!wasPlaying) setStatus('');
        });
      });
    });
  });
}

// 初始化深色圣堂区的全部字幕视频（纳入全局播放互斥管理）
function initVideoSection(): void {
  const videos = document.querySelectorAll<HTMLVideoElement>('.section-sanctuary video');
  videos.forEach((video) => registerMedia(video));
}

// 初始化歌谱高清放大灯箱（支持单页与多页原谱切换）
function initLightbox(): void {
  const lightbox = document.getElementById('lightbox');
  const body = document.getElementById('lightbox-body');
  const img = document.getElementById('lightbox-img') as HTMLImageElement | null;
  const caption = document.getElementById('lightbox-caption');
  const zoomBtn = document.getElementById('lightbox-zoom');
  const pagesWrap = document.getElementById('lightbox-pages');
  if (!lightbox || !body || !img || !caption || !zoomBtn || !pagesWrap) return;

  let lastTrigger: HTMLElement | null = null;
  let pages: string[] = [];
  let currentPage = 0;
  let baseCaption = '';

  const setZoom = (zoomed: boolean) => {
    body.classList.toggle('is-zoomed', zoomed);
    zoomBtn.setAttribute('aria-pressed', zoomed ? 'true' : 'false');
    zoomBtn.textContent = zoomed ? '适应窗口' : '放大细看';
  };

  const showPage = (index: number) => {
    if (index < 0 || index >= pages.length) return;
    currentPage = index;
    img.src = pages[index];
    img.alt = pages.length > 1 ? `${baseCaption}（第 ${index + 1} 页）` : baseCaption;
    body.scrollTop = 0;
    body.scrollLeft = 0;

    Array.from(pagesWrap.querySelectorAll<HTMLButtonElement>('.lightbox-page-btn')).forEach((btn, idx) => {
      const active = idx === index;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };

  const renderPageButtons = () => {
    pagesWrap.innerHTML = '';
    if (pages.length <= 1) {
      pagesWrap.hidden = true;
      return;
    }

    pages.forEach((_, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lightbox-page-btn';
      btn.textContent = `第 ${idx + 1} 页`;
      btn.addEventListener('click', () => showPage(idx));
      pagesWrap.appendChild(btn);
    });
    pagesWrap.hidden = false;
  };

  const open = (trigger: HTMLElement) => {
    const rawSrc = trigger.dataset.lightbox;
    if (!rawSrc) return;
    pages = rawSrc
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (pages.length === 0) return;

    lastTrigger = trigger;
    baseCaption = trigger.dataset.caption ?? '';
    caption.textContent = baseCaption;
    setZoom(false);
    renderPageButtons();
    showPage(0);
    lightbox.hidden = false;
    document.body.style.overflow = 'hidden';
  };

  const close = () => {
    lightbox.hidden = true;
    document.body.style.overflow = '';
    setZoom(false);
    img.src = '';
    pages = [];
    pagesWrap.innerHTML = '';
    pagesWrap.hidden = true;
    lastTrigger?.focus();
    lastTrigger = null;
  };

  zoomBtn.addEventListener('click', () => setZoom(!body.classList.contains('is-zoomed')));
  img.addEventListener('click', () => setZoom(!body.classList.contains('is-zoomed')));

  document.querySelectorAll<HTMLElement>('[data-lightbox]').forEach((el) => {
    el.addEventListener('click', () => open(el));
  });

  lightbox.querySelectorAll('[data-close-lightbox]').forEach((el) => {
    el.addEventListener('click', close);
  });

  document.addEventListener('keydown', (e) => {
    if (lightbox.hidden) return;
    if (e.key === 'Escape') {
      close();
    } else if (e.key === 'ArrowLeft' && pages.length > 1 && currentPage > 0) {
      showPage(currentPage - 1);
    } else if (e.key === 'ArrowRight' && pages.length > 1 && currentPage < pages.length - 1) {
      showPage(currentPage + 1);
    }
  });
}

// 滚动渐显
function initScrollReveal(): void {
  const targets = document.querySelectorAll<HTMLElement>('.reveal');
  if (targets.length === 0) return;

  if (
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    !('IntersectionObserver' in window)
  ) {
    targets.forEach((el) => el.classList.add('is-visible'));
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: '0px 0px -30px 0px' }
  );

  targets.forEach((el) => observer.observe(el));
}

// 初始化返回顶部平滑滚动（规避 sticky 页眉或重复点击 #top 不触发滚动的问题）
function initBackToTop(): void {
  const topLinks = document.querySelectorAll<HTMLAnchorElement>('a[href="#top"]');
  topLinks.forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const instant = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: instant ? 'auto' : 'smooth' });
      if (window.location.hash === '#top') {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    });
  });
}

initAudioStudios();
initVideoSection();
initLightbox();
initScrollReveal();
initBackToTop();
