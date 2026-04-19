(function () {
    const container = document.getElementById('floating-photos') as HTMLElement | null;
    if (!container) return;

    const cardEls = container.querySelectorAll<HTMLElement>('.floating-photo');
    if (!cardEls.length) return;

    interface DriftPhoto { url: string; w: number; h: number; }
    let photoPool: DriftPhoto[] = [];
    try {
        photoPool = JSON.parse(container.dataset['photos'] || '[]') as DriftPhoto[];
    } catch (_) {}
    if (!photoPool.length) return;

    // Expand pool with full set lazily after page is interactive
    setTimeout(() => {
        try {
            const all = JSON.parse(container.dataset['allPhotos'] || '[]') as DriftPhoto[];
            if (all.length > photoPool.length) {
                const tail = all.slice(photoPool.length);
                for (let i = tail.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [tail[i], tail[j]] = [tail[j]!, tail[i]!];
                }
                photoPool.push(...tail);
            }
        } catch (_) {}
    }, 1500);

    // Rotation speed range in degrees per 16ms equivalent.
    // Cards rotate SLOW when facing the viewer and FAST when edge-on.
    const ROT_SLOW = 0.125;  // degrees/frame when face-on (0°, 180°)
    const ROT_FAST = 0.7;    // degrees/frame when perpendicular (90°, 270°)

    interface Lane {
        top:    number;  // vertical centre as fraction of vh
        height: number;  // px
        aspect: number;  // width / height
        speed:  number;  // px per ms
        delay:  number;  // ms before first entry
    }

    const lanes: Lane[] = [
        { top: 0.08, height: 220, aspect: 1.5,   speed: 0.09,  delay:    0 },
        { top: 0.38, height: 300, aspect: 0.75,  speed: 0.07,  delay: 1400 },
        { top: 0.62, height: 180, aspect: 1.33,  speed: 0.11,  delay:  800 },
        { top: 0.18, height: 260, aspect: 1.2,   speed: 0.08,  delay: 3400 },
        { top: 0.72, height: 240, aspect: 1.4,   speed: 0.10,  delay:  200 },
        { top: 0.48, height: 200, aspect: 0.9,   speed: 0.085, delay: 4800 },
        { top: 0.28, height: 280, aspect: 1.6,   speed: 0.075, delay: 2600 },
        { top: 0.80, height: 160, aspect: 1.25,  speed: 0.12,  delay: 5600 },
    ];

    let poolIndex = 0;

    function nextPhoto(excludeUrl: string): DriftPhoto {
        let tries = 0;
        let photo: DriftPhoto = { url: '', w: 0, h: 0 };
        do {
            photo = photoPool[poolIndex % photoPool.length] ?? { url: '', w: 0, h: 0 };
            poolIndex++;
            tries++;
        } while (photo.url === excludeUrl && tries < photoPool.length);
        return photo;
    }

    // Variable rotation speed: slow when face-on, fast when edge-on.
    // |sin(rot)| = 0 at 0°/180° (face-on), 1 at 90°/270° (edge-on).
    function rotSpeed(rotDeg: number): number {
        const sinAbs = Math.abs(Math.sin(rotDeg * Math.PI / 180));
        return ROT_SLOW + (ROT_FAST - ROT_SLOW) * sinAbs;
    }

    interface CardState {
        el:           HTMLElement;
        inner:        HTMLElement;
        currentUrl:   string;
        frontImg:     HTMLImageElement;
        backImg:      HTMLImageElement;
        x:            number;
        speed:        number;
        width:        number;
        activated:    boolean;
        delay:        number;
        rot:          number;
        front:        boolean;
        crossedHalf:  boolean;
        crossedFull:  boolean;
    }

    const cardStates: CardState[] = [];

    // ── Initial layout ────────────────────────────────────────────────────────
    // Each DOM card gets TWO logical states (primary + shadow) so there are
    // always 1-2 cards visible per lane without random offsets.

    cardEls.forEach((card, i) => {
        const lane = lanes[i]!;
        const vw   = window.innerWidth;
        const vh   = window.innerHeight;
        // Clamp height so card fits within the viewport (with 8px margin top/bottom)
        const margin    = 8;
        const maxH      = Math.floor(vh - margin * 2);
        const h         = Math.min(lane.height, maxH);
        const w         = Math.round(h * lane.aspect);
        // Clamp top so card doesn't overflow viewport edges
        const rawTop    = Math.round(lane.top * vh - h / 2);
        const topClamped = Math.max(margin, Math.min(rawTop, vh - h - margin));

        card.style.cssText = `width:${w}px;height:${h}px;top:${topClamped}px;position:absolute;`;

        const inner    = card.querySelector<HTMLElement>('.floating-photo-inner')!;
        const frontImg = card.querySelector<HTMLImageElement>('.floating-photo-front img')!;
        const backImg  = card.querySelector<HTMLImageElement>('.floating-photo-back img')!;

        const firstPhoto  = nextPhoto('');
        const secondPhoto = nextPhoto(firstPhoto.url);
        frontImg.src = firstPhoto.url;
        backImg.src  = secondPhoto.url;

        // Spread cards randomly between 1× and 5× screen widths off the right
        // edge so they trickle in at different times rather than all at once.
        // This also means some lanes will appear empty for extended periods.
        // Large initial spread keeps most cards off-screen at start
        const initialX = vw + 40 + (i * vw * 1.5) + Math.random() * vw * 2;

        card.style.transform  = `translateX(${initialX}px)`;
        inner.style.transform = 'rotateY(0deg)';

        cardStates.push({
            el: card, inner, frontImg, backImg,
            currentUrl:  firstPhoto.url,
            x:           initialX,
            speed:       lane.speed,
            width:       w,
            activated:   false,
            delay:       lane.delay,
            rot:         0,
            front:       true,
            crossedHalf: false,
            crossedFull: false,
        });
    });

    // ── Resize handler ────────────────────────────────────────────────────────
    // Recalculates card top/size for each lane. Cards already on-screen keep
    // their x position; cards still off the right edge get a fresh random offset.

    function relayout(): void {
        const vw = window.innerWidth;
        const vh = window.innerHeight;

        cardEls.forEach((card, i) => {
            const lane   = lanes[i]!;
            const margin = 8;
            const maxH   = Math.floor(vh - margin * 2);
            const h      = Math.min(lane.height, maxH);
            const w      = Math.round(h * lane.aspect);
            const rawTop = Math.round(lane.top * vh - h / 2);
            const top    = Math.max(margin, Math.min(rawTop, vh - h - margin));
            card.style.width  = `${w}px`;
            card.style.height = `${h}px`;
            card.style.top    = `${top}px`;
            const c = cardStates[i];
            if (!c) return;
            c.width = w;
            if (!c.activated || c.x > vw) {
                c.x = vw + 40 + Math.random() * vw * 4;
            }
        });
    }

    // Debounce resize to avoid thrashing during drag-resize
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    window.addEventListener('resize', () => {
        if (resizeTimer !== null) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(relayout, 120);
    });

    // ── Animation loop ────────────────────────────────────────────────────────


    // ── Card sizing helper ────────────────────────────────────────────────────
    // Resize a card to match the photo's aspect ratio, clamped to lane max height
    // and viewport bounds. Falls back to lane.aspect if no dimensions available.
    function sizeCardToPhoto(
        card: HTMLElement, state: CardState, lane: Lane,
        photo: DriftPhoto
    ): void {
        const vh     = window.innerHeight;
        const margin = 8;
        const maxH   = Math.floor(vh - margin * 2);
        const aspect = (photo.w && photo.h) ? photo.w / photo.h : lane.aspect;
        const h      = Math.min(lane.height, maxH);
        const w      = Math.round(h * aspect);
        const rawTop = Math.round(lane.top * vh - h / 2);
        const top    = Math.max(margin, Math.min(rawTop, vh - h - margin));
        card.style.width  = `${w}px`;
        card.style.height = `${h}px`;
        card.style.top    = `${top}px`;
        state.width       = w;
    }

    let startTime: number | null = null;
    let lastNow:   number | null = null;
    let rafId:     number | null = null;
    let running                  = false;

    function startAnimation(): void {
        if (container !== null) container.classList.add('visible');
        if (startTime === null) startTime = performance.now();
        lastNow = null;
        running = true;
        rafId   = requestAnimationFrame(tick);
    }

    function tick(now: number): void {
        if (!running) return;

        const vw      = window.innerWidth;
        const delta   = lastNow === null ? 16 : Math.min(now - lastNow, 50);
        lastNow       = now;
        const elapsed = now - (startTime ?? now);

        for (const c of cardStates) {
            if (!c.activated) {
                if (elapsed < c.delay) continue;
                c.activated = true;
            }

            c.x -= c.speed * delta;

            // Wrap: reset to a random distance off the right edge so lanes
            // stay sparse and re-entry timing is unpredictable
            if (c.x < -(c.width + 80)) {
                c.x = vw + 40 + Math.random() * vw * 5;
                const laneI = cardStates.indexOf(c);
                const lane  = lanes[laneI] ?? lanes[0]!;
                if (c.front) {
                    const np = nextPhoto(c.backImg.src);
                    c.frontImg.src = np.url;
                    sizeCardToPhoto(c.el, c, lane, np);
                } else {
                    const np = nextPhoto(c.frontImg.src);
                    c.backImg.src  = np.url;
                    sizeCardToPhoto(c.el, c, lane, np);
                }
            }

            // Variable rotation: fast at edge-on, slow at face-on
            const rotDelta = rotSpeed(c.rot) * (delta / 16);
            c.rot         += rotDelta;
            const mod      = c.rot % 360;

            if (mod >= 90 && !c.crossedHalf) {
                c.crossedHalf = true;
                c.front       = false;
                const npH     = nextPhoto(c.frontImg.src);
                c.backImg.src = npH.url;
                const laneH   = lanes[cardStates.indexOf(c)] ?? lanes[0]!;
                sizeCardToPhoto(c.el, c, laneH, npH);
            }
            if (mod >= 270 && !c.crossedFull) {
                c.crossedFull  = true;
                c.front        = true;
                const npF      = nextPhoto(c.backImg.src);
                c.frontImg.src = npF.url;
                const laneF    = lanes[cardStates.indexOf(c)] ?? lanes[0]!;
                sizeCardToPhoto(c.el, c, laneF, npF);
            }
            if (mod < rotDelta + 0.1) {
                c.crossedHalf = false;
                c.crossedFull = false;
            }
        }

        // Render: one card per lane, direct index match
        for (let i = 0; i < cardStates.length; i++) {
            const c = cardStates[i]!;
            c.el.style.transform    = `translateX(${c.x}px)`;
            c.inner.style.transform = `rotateY(${c.rot}deg)`;
        }

        rafId = requestAnimationFrame(tick);
    }

    const splash   = document.getElementById('splash');
    const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (entry.isIntersecting) {
                if (!running) startAnimation();
            } else {
                running = false;
                if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
                lastNow = null;
            }
        }
    }, { threshold: 0.1 });

    // Start observing immediately — per-card delay values handle staggered entry
    if (splash) observer.observe(splash);
})();
