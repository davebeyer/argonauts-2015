// ── Header scroll behaviour ───────────────────────────────────────────────────
const header = document.getElementById('site-header');
if (header) {
    window.addEventListener('scroll', () => {
        header.classList.toggle('scrolled', window.scrollY > 60);
    }, { passive: true });
}

// ── Mobile nav toggle ─────────────────────────────────────────────────────────
const navToggle = document.getElementById('nav-toggle');
const mainNav   = document.getElementById('main-nav');
navToggle?.addEventListener('click', () => {
    mainNav?.classList.toggle('open');
    navToggle.classList.toggle('active');
});

// ── Full-window Slideshow ─────────────────────────────────────────────────────
interface GalleryPhoto { url: string; caption: string; title?: string; type?: 'photo' | 'video'; }
(function () {
    const fws = document.getElementById('fws') as HTMLElement | null;
    if (!fws) return;

    // Parse photo data from embedded JSON script tag
    let photos: GalleryPhoto[] = [];
    try {
        const dataEl = document.getElementById('fws-data');
        photos = JSON.parse(dataEl?.textContent || '[]') as GalleryPhoto[];
    } catch (_) {}
    if (!photos.length) return;

    const fw: HTMLElement = fws; // non-nullable alias for use inside closures
    const layerA       = document.getElementById('fws-a')           as HTMLElement;
    const layerB       = document.getElementById('fws-b')           as HTMLElement;
    const videoEl      = document.getElementById('fws-video')        as HTMLVideoElement | null;
    const progressWrap = document.getElementById('fws-video-progress')   as HTMLElement | null;
    const progressBar  = document.getElementById('fws-video-progress-bar') as HTMLElement | null;
    const captionEl    = document.getElementById('fws-caption')      as HTMLElement;
    const counter      = document.getElementById('fws-cur')          as HTMLElement;
    const controls     = document.getElementById('fws-controls')     as HTMLElement;
    const playBtn      = document.getElementById('fws-play')         as HTMLElement;
    const fsBtn        = document.getElementById('fws-fs')           as HTMLElement;
    const prevBtn      = document.getElementById('fws-prev')         as HTMLElement;
    const nextBtn      = document.getElementById('fws-next')         as HTMLElement;
    const closeBtn     = document.getElementById('fws-close')        as HTMLElement;
    const captionBtn   = document.getElementById('fws-caption-btn')  as HTMLElement;
    const iconPlay     = document.getElementById('icon-play')        as HTMLElement;
    const iconPause    = document.getElementById('icon-pause')       as HTMLElement;
    const iconExpand   = document.getElementById('icon-expand')      as HTMLElement;
    const iconCompress = document.getElementById('icon-compress')    as HTMLElement;
    const audio        = document.getElementById('fws-audio')        as HTMLAudioElement | null;
    const volBtn       = document.getElementById('fws-vol-btn')      as HTMLButtonElement | null;
    const volSlider    = document.getElementById('fws-vol-slider')   as HTMLInputElement | null;
    const iconVolOn    = volBtn?.querySelector<SVGElement>('.icon-vol-on')  || null;
    const iconVolOff   = volBtn?.querySelector<SVGElement>('.icon-vol-off') || null;

    // Sync volume icon to match current mute state
    function updateVolIcon(): void {
        if (!audio || !iconVolOn || !iconVolOff) return;
        const muted = audio.muted || audio.volume === 0;
        iconVolOn.style.display  = muted ? 'none' : '';
        iconVolOff.style.display = muted ? '' : 'none';
    }

    if (audio && volBtn && volSlider) {
        audio.muted = false;
        audio.volume = 1;
        volSlider.value = '1';
        updateVolIcon();

        volBtn.addEventListener('click', () => {
            audio.muted = !audio.muted;
            if (!audio.muted) audio.play().catch(() => {});
            updateVolIcon();
        });

        volSlider.addEventListener('input', () => {
            audio.volume = parseFloat(volSlider.value);
            audio.muted  = audio.volume === 0;
            updateVolIcon();
        });
    }
    const INTERVAL        = 5000;
    const FADE_DUR        = 800; // ms — must match CSS transition
    const AUDIO_VOL_PHOTO = 1.0; // full volume during photos
    const AUDIO_VOL_VIDEO = 0.25; // 75% muted during videos
    let current    = 0;
    let playing    = true;
    let fading     = false;
    let captionsOn = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer:  ReturnType<typeof setTimeout> | null = null;

    // Mark body so CSS hides page header/footer
    document.body.classList.add('fws-active');

    // Helper: build display text from title and/or caption
    function captionText(ph: GalleryPhoto): string {
        if (!captionsOn) return '';
        const parts = [ph.title, ph.caption].filter(Boolean);
        return parts.join(' — ');
    }

    // Seed first item
    const firstPhoto = photos[0]!;
    if (firstPhoto.type === 'video' && videoEl) {
        layerA.style.display = 'none';
        layerB.style.display = 'none';
        videoEl.style.display = '';
        if (progressWrap) progressWrap.style.display = '';
        videoEl.src = firstPhoto.url;
        videoEl.currentTime = 0;
        videoEl.ontimeupdate = () => {
            if (videoEl && videoEl.duration && progressBar) {
                progressBar.style.width = (videoEl.currentTime / videoEl.duration * 100) + '%';
            }
        };
        // play() called after setPlaying(true) below
    } else {
        layerA.style.backgroundImage = `url('${firstPhoto.url}')`;
    }
    captionEl.textContent = captionText(firstPhoto);
    counter.textContent   = '1';

    // ── Controls idle-hide ────────────────────────────────────────────────────
    // Show controls immediately; hide after 2.5 s of no mouse movement.
    function showControls(): void {
        controls.classList.add('fws-controls-visible');
        fw.style.cursor = '';
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(hideControls, 2500);
    }
    function hideControls(): void {
        controls.classList.remove('fws-controls-visible');
        fw.style.cursor = 'none';
    }
    fws.addEventListener('mousemove', showControls);
    fws.addEventListener('mouseenter', showControls);
    // Show controls initially so user knows they exist
    showControls();

    // ── Media navigation ─────────────────────────────────────────────────────
    function stopVideo(): void {
        if (!videoEl) return;
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.style.display = 'none';
        layerA.style.display = '';
        layerB.style.display = '';
    }

    function goTo(n: number): void {
        if (fading) return;
        const next = (n + photos.length) % photos.length;
        fading = true;
        const ph = photos[next]!;
        const isVid = ph.type === 'video';

        if (isVid && videoEl) {
            // Stop any current video, fade image layers out, show video
            layerB.style.backgroundImage = '';
            layerB.classList.remove('visible');
            setTimeout(() => {
                layerA.style.backgroundImage = '';
                layerA.style.display = 'none';
                layerB.style.display = 'none';
                videoEl.style.display = '';
                if (progressWrap) progressWrap.style.display = '';
                videoEl.src = ph.url;
                videoEl.currentTime = 0;
                if (playing) videoEl.play().catch(() => {});
                // Set up progress bar updates
                if (progressBar) progressBar.style.width = '0%';
                videoEl.ontimeupdate = () => {
                    if (videoEl && videoEl.duration && progressBar) {
                        progressBar.style.width = (videoEl.currentTime / videoEl.duration * 100) + '%';
                    }
                };
                // Mute background audio 75% during video
                if (audio) audio.volume = AUDIO_VOL_VIDEO;
                fading = false;
                current = next;
                captionEl.textContent = captionText(ph);
                counter.textContent   = String(current + 1);
                // If video ends before timer fires, advance immediately
                videoEl.onended = () => {
                    videoEl.onended = null;
                    if (playing && timer) {
                        clearTimeout(timer);
                        goTo(current + 1);
                        if (playing) scheduleNext();
                    }
                };
            }, FADE_DUR / 2);
        } else {
            // Stop any playing video first
            if (videoEl && !videoEl.paused) {
                videoEl.pause();
                videoEl.style.display = 'none';
                if (progressWrap) progressWrap.style.display = 'none';
                layerA.style.display = '';
                layerB.style.display = '';
            }
            if (videoEl) { videoEl.onended = null; }
            // Restore full audio volume for photos
            if (audio) audio.volume = AUDIO_VOL_PHOTO;

            layerB.style.backgroundImage = `url('${ph.url}')`;
            layerB.classList.add('visible');
            setTimeout(() => {
                layerA.style.backgroundImage = `url('${ph.url}')`;
                layerB.style.transition = 'none';
                layerB.classList.remove('visible');
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    layerB.style.transition = '';
                    fading = false;
                }));
                current = next;
                captionEl.textContent = captionText(ph);
                counter.textContent   = String(current + 1);
            }, FADE_DUR);
        }
    }

    function scheduleNext(): void {
        if (timer) clearTimeout(timer);
        // Always schedule the timer. For video items, the timer provides a minimum
        // display time; the video's onended handler also advances independently.
        // Whichever fires first (timer or onended) will call goTo().
        timer = setTimeout(() => { goTo(current + 1); if (playing) scheduleNext(); }, INTERVAL);
    }

    function setPlaying(p: boolean): void {
        playing = p;
        iconPlay.style.display  = p ? 'none' : '';
        iconPause.style.display = p ? ''     : 'none';
        if (p) {
            scheduleNext();
            audio?.play().catch(() => {});
            // If current item is a video, start playing it
            if (photos[current]?.type === 'video' && videoEl) {
                videoEl.play().catch(() => {});
            }
        } else {
            if (timer) { clearTimeout(timer); timer = null; }
            audio?.pause();
            // Video continues playing when slideshow is paused
        }
    }

    // ── Caption toggle ────────────────────────────────────────────────────────
    function setCaptions(on: boolean): void {
        captionsOn = on;
        captionBtn.classList.toggle('fws-btn-active', on);
        captionEl.textContent = on ? captionText(photos[current]!) : '';
    }

    captionBtn.addEventListener('click', () => setCaptions(!captionsOn));

    // ── Close / exit slideshow ────────────────────────────────────────────────
    function exitSlideshow(): void {
        if (timer) clearTimeout(timer);
        if (idleTimer) clearTimeout(idleTimer);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        audio?.pause();
        if (videoEl) { videoEl.pause(); videoEl.src = ''; videoEl.style.display = 'none'; }
        if (progressWrap) progressWrap.style.display = 'none';
        document.body.classList.remove('fws-active');
        // Navigate back to grid view
        // Go to grid view — strip view=slideshow but keep all other params
        const u = new URL(window.location.href);
        u.searchParams.delete('view');
        window.location.href = u.pathname + (u.search ? u.search : '');
    }

    closeBtn.addEventListener('click', exitSlideshow);

    // ── Button wiring ─────────────────────────────────────────────────────────
    prevBtn.addEventListener('click', () => { goTo(current - 1); if (playing) scheduleNext(); });
    nextBtn.addEventListener('click', () => { goTo(current + 1); if (playing) scheduleNext(); });
    playBtn.addEventListener('click', () => setPlaying(!playing));

    // ── Fullscreen ────────────────────────────────────────────────────────────
    fsBtn.addEventListener('click', () => {
        if (!document.fullscreenElement) fw.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
    });
    document.addEventListener('fullscreenchange', () => {
        const isFs = !!document.fullscreenElement;
        iconExpand.style.display   = isFs ? 'none' : '';
        iconCompress.style.display = isFs ? ''     : 'none';
    });

    // ── Keyboard shortcuts ────────────────────────────────────────────────────
    document.addEventListener('keydown', (e) => {
        if (!document.getElementById('fws')) return;
        showControls();
        if (e.key === 'ArrowLeft')           { goTo(current - 1); if (playing) scheduleNext(); }
        if (e.key === 'ArrowRight')          { goTo(current + 1); if (playing) scheduleNext(); }
        if (e.key === ' ')                   { e.preventDefault(); setPlaying(!playing); }
        if (e.key === 'f' || e.key === 'F')  fsBtn.click();
        if (e.key === 'c' || e.key === 'C')  captionBtn.click();
        if (e.key === 'Escape')              exitSlideshow();
    });

    // ── Start ─────────────────────────────────────────────────────────────────
    // Captions on by default; audio starts muted until user interaction to
    // comply with browser autoplay policies, then unmutes on first play.
    setCaptions(true);
    setPlaying(true);
})();

// ── Homepage fixed-panel scroll ──────────────────────────────────────────────
// Each panel is position:fixed. The scroll container provides the scroll
// Each panel occupies HOLD_FACTOR viewports of scroll runway.
// HOLD = 0.5vh of "locked" time where the panel sits fully visible before
// the next one starts sliding in. Transition takes 1vh to complete.
// Total runway per panel = 1 (hold) + 0.5 (transition) = 1.5vh.
// Panel i starts sliding in at scrollY = (i-1) * STRIDE * vh
// Panel i fully covers at scrollY = ((i-1) * STRIDE + 1) * vh
(function () {
    const container = document.getElementById('hp-scroll-container') as HTMLElement | null;
    const currentEl = document.getElementById('hp-counter-current')  as HTMLElement | null;
    const totalEl   = document.getElementById('hp-counter-total')    as HTMLElement | null;
    if (!container || !currentEl || !totalEl) return;

    const panels = Array.from(container.querySelectorAll<HTMLElement>('.hp-panel'));
    const N      = panels.length;
    if (N === 0) return;

    // STRIDE: scroll distance between panels starting to transition, in vh units.
    // 1.33 = 1vh transition + 0.33vh hold ≈ 1/3 viewport hold before next panel.
    const STRIDE = 1.33;

    function setHeight(): void {
        const vh = window.innerHeight;
        // Last panel needs no extra stride; total = (N-1)*STRIDE + 1
        container!.style.height = ((N - 1) * STRIDE + 1) * vh + 'px';
    }
    setHeight();
    totalEl.textContent = String(N);

    // Initialise: panel 0 visible, rest below viewport
    panels.forEach((p, i) => {
        p.style.transform = i === 0 ? 'translateY(0)' : 'translateY(100vh)';
    });

    const cur: HTMLElement = currentEl;
    let   lastIdx = 0;

    function update(): void {
        const scrollY = window.scrollY;
        const vh      = window.innerHeight;

        panels.forEach((panel, i) => {
            if (i === 0) {
                panel.style.transform = 'translateY(0)';
                return;
            }
            // Panel i slides in during scrollY window:
            //   start: (i-1) * STRIDE * vh
            //   end:   (i-1) * STRIDE * vh + vh
            const slideStart = (i - 1) * STRIDE * vh;
            const slideEnd   = slideStart + vh;

            if (scrollY <= slideStart) {
                panel.style.transform = 'translateY(100vh)';
            } else if (scrollY >= slideEnd) {
                panel.style.transform = 'translateY(0)';
            } else {
                const progress   = (scrollY - slideStart) / vh;
                const translateY = (1 - progress) * 100;
                panel.style.transform = `translateY(${translateY}vh)`;
            }
        });

        // Current panel index: last panel whose slide has fully completed.
        // Panel i slide completes at scrollY = (i-1)*STRIDE*vh + vh.
        // Panel 0 is active until panel 1's slide completes.
        let idx = 0;
        for (let i = 1; i < N; i++) {
            const slideEnd = (i - 1) * STRIDE * vh + vh;
            if (scrollY >= slideEnd) idx = i;
        }

        if (idx !== lastIdx) {
            lastIdx = idx;
            cur.textContent = String(idx + 1);

            // Play audio for newly active panel, pause all others
            panels.forEach((panel, i) => {
                const audio = panel.querySelector<HTMLAudioElement>('.hp-feat-audio');
                if (!audio) return;
                if (i === idx) {
                    if (!audio.muted) audio.play().catch(() => {});
                } else {
                    audio.pause();
                }
            });
        }

        // Panel 0 (splash): hide counter, show scroll hint.
        // Remove as soon as the user scrolls at all (10px threshold).
        if (scrollY < 10) {
            document.body.classList.add('hp-on-splash');
        } else {
            document.body.classList.remove('hp-on-splash');
        }
    }

    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', () => { setHeight(); update(); }, { passive: true });
    update();
})();

// ── Splash background crossfade ───────────────────────────────────────────────
(function () {
    const bgA = document.getElementById('splash-bg-a') as HTMLElement | null;
    const bgB = document.getElementById('splash-bg-b') as HTMLElement | null;
    if (!bgA || !bgB) return;

    const layerA: HTMLElement = bgA;
    const layerB: HTMLElement = bgB;

    // Splash URLs now come from a dedicated data element (not the drift pool)
    const dataEl = document.getElementById('splash-url-data') as HTMLElement | null;
    let pool: string[] = [];
    try {
        pool = JSON.parse(dataEl?.dataset['urls'] || '[]') as string[];
    } catch (_) {}
    if (!pool.length) return;

    // Seed first image immediately
    layerA.style.backgroundImage = `url('${pool[0]}')`;

    // Expand pool lazily after page is interactive
    setTimeout(() => {
        try {
            const all = JSON.parse(dataEl?.dataset['allUrls'] || '[]') as string[];
            if (all.length > pool.length) {
                // Shuffle the tail and append
                const tail = all.slice(pool.length);
                for (let i = tail.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [tail[i], tail[j]] = [tail[j]!, tail[i]!];
                }
                pool.push(...tail);
            }
        } catch (_) {}
    }, 2000);

    if (pool.length < 2) {
        // Only one photo — no crossfade needed
        return;
    }

    let poolIdx = 1;
    let currentTopSrc: string = pool[0] ?? '';

    const INTERVAL_MS  = 6000;
    const FADE_DURATION = 2500;

    function nextImage(): string {
        const src = pool[poolIdx % pool.length] ?? '';
        poolIdx++;
        return src;
    }

    function crossfade(): void {
        const nextSrc = nextImage();
        layerB.style.backgroundImage = `url('${nextSrc}')`;
        layerB.classList.add('fade-in');
        setTimeout(() => {
            layerA.style.backgroundImage = `url('${nextSrc}')`;
            currentTopSrc = nextSrc;
            layerB.style.transition = 'none';
            layerB.classList.remove('fade-in');
            layerB.style.backgroundImage = '';
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    layerB.style.transition = '';
                });
            });
        }, FADE_DURATION + 50);
    }

    setInterval(crossfade, INTERVAL_MS);
})();

// ── Gallery EXIF info modal ───────────────────────────────────────────────────
(function () {
    const modal    = document.getElementById('exif-modal')   as HTMLElement | null;
    const body     = document.getElementById('exif-body')    as HTMLElement | null;
    const closeBtn = document.getElementById('exif-close')   as HTMLElement | null;
    const backdrop = document.getElementById('exif-backdrop') as HTMLElement | null;
    if (!modal || !body) return;

    const m: HTMLElement = modal;

    function openModal(url: string): void {
        body!.innerHTML = '<div class="exif-loading">Loading…</div>';
        m.hidden = false;
        document.body.style.overflow = 'hidden';

        fetch('/api/exif?url=' + encodeURIComponent(url))
            .then((r) => r.json())
            .then((data: Record<string, string> | { error: string }) => {
                if ('error' in data) {
                    body!.innerHTML = '<p class="exif-error">' + data.error + '</p>';
                    return;
                }
                const entries = Object.entries(data);
                if (entries.length === 0) {
                    body!.innerHTML = '<p class="exif-error">No EXIF data found.</p>';
                    return;
                }
                body!.innerHTML = entries.map(([k, v]) =>
                    `<div class="exif-row"><span class="exif-label">${k}</span><span class="exif-value">${v}</span></div>`
                ).join('');
            })
            .catch(() => {
                body!.innerHTML = '<p class="exif-error">Could not load EXIF data.</p>';
            });
    }

    function closeModal(): void {
        m.hidden = true;
        document.body.style.overflow = '';
    }

    // Wire up all info buttons (present when gallery is in lightbox view)
    const modalTitle = document.getElementById('exif-modal-title') as HTMLElement | null;

    document.querySelectorAll<HTMLElement>('.photo-exif-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const url = btn.dataset['url'] || '';
            if (url) {
                // Set modal title based on file type
                const ext = url.split('.').pop()?.toLowerCase() || '';
                const isVid = ['mp4', 'mov', 'webm', 'ogg'].includes(ext);
                if (modalTitle) modalTitle.textContent = isVid ? 'Movie Info' : 'Photo Info';
                openModal(url);
            }
        });
    });

    closeBtn?.addEventListener('click', closeModal);
    backdrop?.addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => {
        if (!m.hidden && e.key === 'Escape') closeModal();
    });
})();

export {};

// ── Homepage featured panel mini slideshows ───────────────────────────────────
(function () {
    const INTERVAL  = 4000;
    const FADE_DUR  = 1000;

    document.querySelectorAll<HTMLElement>('.hp-feat-slideshow').forEach((container) => {
        const id    = container.id.replace('hpfs-', '');
        const layA  = container.querySelector<HTMLElement>('.hp-feat-a');
        const layB  = container.querySelector<HTMLElement>('.hp-feat-b');
        const audio = container.querySelector<HTMLAudioElement>('.hp-feat-audio');
        // Mute button is now in hp-feat-text next to the Go to Gallery link
        const muteBtn = container.closest('.hp-panel')?.querySelector<HTMLButtonElement>('.hp-feat-mute') || null;
        const dataEl  = container.querySelector<HTMLScriptElement>('.hp-feat-data');
        const iconMuted   = muteBtn?.querySelector<SVGElement>('.icon-muted');
        const iconUnmuted = muteBtn?.querySelector<SVGElement>('.icon-unmuted');
        if (!layA || !layB || !dataEl) return;

        let pool: string[] = [];
        try { pool = JSON.parse(dataEl.textContent || '[]') as string[]; } catch (_) {}
        if (!pool.length) return;

        // Shuffle pool
        for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[j]] = [pool[j]!, pool[i]!];
        }

        let idx    = 0;
        let fading = false;

        // Seed first image
        layA.style.backgroundImage = `url('${pool[0]}')`;

        function advance(): void {
            if (fading) return;
            fading   = true;
            idx      = (idx + 1) % pool.length;
            const src = pool[idx]!;
            layB!.style.backgroundImage = `url('${src}')`;
            layB!.classList.add('visible');
            setTimeout(() => {
                layA!.style.backgroundImage = `url('${src}')`;
                layB!.style.transition = 'none';
                layB!.classList.remove('visible');
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    layB!.style.transition = '';
                    fading = false;
                }));
            }, FADE_DUR);
        }

        setInterval(advance, INTERVAL);

        // Audio: unmuted by default, plays when panel is ≥90% visible
        if (audio) {
            audio.muted = false;
            audio.volume = 1;
            // Show unmuted icon by default
            if (iconMuted)   iconMuted.style.display   = 'none';
            if (iconUnmuted) iconUnmuted.style.display = '';
            // Audio play/pause is driven by the scroll system (see hp-scroll-container block below)
        }

        muteBtn?.addEventListener('click', (e) => {
            e.stopPropagation(); // don't navigate
            if (!audio) return;
            audio.muted = !audio.muted;
            if (iconMuted)   iconMuted.style.display   = audio.muted ? '' : 'none';
            if (iconUnmuted) iconUnmuted.style.display = audio.muted ? 'none' : '';
            // If unmuting, start playing immediately
            if (!audio.muted) audio.play().catch(() => {});
            // If muting, pause
            if (audio.muted) audio.pause();
        });

        // Click on panel → navigate to /featured/... page
        const panel = container.closest<HTMLElement>('.hp-featured-panel');
        panel?.addEventListener('click', (e) => {
            const target = e.target as HTMLElement;
            // Let anchor tags and mute button handle their own clicks
            if (target.closest('a') || target.closest('.hp-feat-mute')) return;
            const href = panel.dataset['href'];
            if (href) window.location.href = href;
        });
    });
})();
