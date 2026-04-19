// ── Two-section drag-to-reorder ───────────────────────────────────────────────
// Handles both Library folder manage (gallery-edit.hbs) and Gallery order page
// (gallery-order.hbs). Detects which page it's on via data attributes.

const pinnedGrid      = document.getElementById('gallery-sortable-pinned') as HTMLElement | null;
const dateGrid        = document.getElementById('gallery-sortable-date')   as HTMLElement | null
                     || document.getElementById('date-grid')               as HTMLElement | null;
const pinnedEmptyHint = document.getElementById('pinned-empty-hint');
const pinnedCountEl   = document.getElementById('pinned-count');
const dateCountEl     = document.getElementById('date-count');
const sortByDateBtn   = document.getElementById('sort-by-date-btn');

// Gallery order page uses a different pinned grid id and save endpoint
const galOrderGrid    = document.getElementById('pinned-grid') as HTMLElement | null;
const activePinnedGrid = pinnedGrid || galOrderGrid;

// Determine save mode from data attributes
const librarySlug  = (pinnedGrid?.dataset['slug']) || null;
const galleryIdEl  = document.getElementById('gallery-order-id') as HTMLInputElement | null;
const galleryId    = galleryIdEl?.value || null;
const isGalleryOrder = !!galleryId;

let dragEl: HTMLElement | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function updateCounts(): void {
    const np = activePinnedGrid?.querySelectorAll('.order-item').length ?? 0;
    const nd = dateGrid?.querySelectorAll('.order-item').length ?? 0;
    if (pinnedCountEl) pinnedCountEl.textContent = `${np} photo${np !== 1 ? 's' : ''}`;
    if (dateCountEl)   dateCountEl.textContent   = `${nd} photo${nd !== 1 ? 's' : ''}`;
    if (pinnedEmptyHint) pinnedEmptyHint.style.display = np === 0 ? '' : 'none';
}

function saveOrder(): void {
    if (!activePinnedGrid) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        const items = activePinnedGrid.querySelectorAll<HTMLElement>('.order-item');
        if (isGalleryOrder && galleryId) {
            // Gallery order: save local_path array to /admin/gallery/order
            const photoOrder = Array.from(items).map(el => el.dataset['localpath'] || '');
            fetch('/admin/gallery/order', {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ id: galleryId, photoOrder }),
            }).catch(console.error);
        } else if (librarySlug) {
            // Library order: save filename array to /manage/:slug/reorder
            const order = Array.from(items).map(el => el.dataset['filename'] || '');
            fetch(`/admin/library/${librarySlug}/reorder`, {
                method:  'POST',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ order }),
            }).catch(console.error);
        }
    }, 400);
}

function clearOrder(): void {
    if (isGalleryOrder && galleryId) {
        fetch('/admin/gallery/order/clear', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ id: galleryId }),
        }).catch(console.error);
    } else if (librarySlug) {
        fetch(`/admin/library/${librarySlug}/reorder`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ order: [] }),
        }).catch(console.error);
    }
}

function getInsertPosition(container: HTMLElement, clientY: number): Element | null {
    const items = container.querySelectorAll<HTMLElement>('.order-item:not(.dragging)');
    for (const item of Array.from(items)) {
        const rect  = item.getBoundingClientRect();
        const after = clientY > rect.top + rect.height / 2;
        if (!after) return item;
    }
    return null;
}

function makeDraggable(item: HTMLElement): void {
    item.setAttribute('draggable', 'true');

    item.addEventListener('dragstart', (e: DragEvent) => {
        dragEl = item;
        item.classList.add('dragging');
        e.dataTransfer?.setData('text/plain', '');
    });

    item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        // Swap arrow based on which section the item landed in
        if (activePinnedGrid?.contains(item)) {
            setDemoteBtn(item);
        } else if (dateGrid?.contains(item)) {
            setPromoteBtn(item);
        }
        dragEl = null;
        updateCounts();
        saveOrder();
    });

    item.addEventListener('dragover', (e: DragEvent) => {
        e.preventDefault();
        if (!dragEl || dragEl === item) return;
        const targetGrid = item.closest<HTMLElement>('.order-grid');
        if (!targetGrid) return;
        // Only reorder within the same grid; cross-section handled by container dragover
        if (!targetGrid.contains(dragEl)) return;
        const rect  = item.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        targetGrid.insertBefore(dragEl, after ? item.nextSibling : item);
    });
}

// Helpers to swap arrow button when item crosses sections
function setDemoteBtn(item: HTMLElement): void {
    const existing = item.querySelector('.order-promote-btn, .order-demote-btn') as HTMLElement | null;
    if (existing) existing.remove();
    const target = (item.querySelector('.admin-photo-controls-row') || item.querySelector('.admin-photo-controls')) as HTMLElement | null;
    if (!target) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'order-demote-btn';
    btn.title = 'Remove from custom order';
    btn.setAttribute('aria-label', 'Move to date order');
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><polyline points="6 9 12 15 18 9"/></svg>';
    target.appendChild(btn);
}

function setPromoteBtn(item: HTMLElement): void {
    const existing = item.querySelector('.order-promote-btn, .order-demote-btn') as HTMLElement | null;
    if (existing) existing.remove();
    const target = (item.querySelector('.admin-photo-controls-row') || item.querySelector('.admin-photo-controls')) as HTMLElement | null;
    if (!target) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'order-promote-btn';
    btn.title = 'Add to custom order';
    btn.setAttribute('aria-label', 'Move to custom order');
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><polyline points="18 15 12 9 6 15"/></svg>';
    target.appendChild(btn);
}

// Allow drop into pinned section — listen on both the grid AND the whole section
// so the drop-hint area (shown when empty) also accepts drags
const pinnedSection = activePinnedGrid?.closest<HTMLElement>('.order-section-pinned');
[activePinnedGrid, pinnedSection].forEach(el => {
    el?.addEventListener('dragenter', (e: DragEvent) => { e.preventDefault(); });
    el?.addEventListener('dragover', (e: DragEvent) => {
        e.preventDefault();
        if (!dragEl || !activePinnedGrid) return;
        if (activePinnedGrid.contains(dragEl)) return; // intra-grid handled by item dragover
        const before = getInsertPosition(activePinnedGrid, e.clientY);
        activePinnedGrid.insertBefore(dragEl, before);
    });
});

// Allow drop into date section
dateGrid?.addEventListener('dragenter', (e: DragEvent) => { e.preventDefault(); });
dateGrid?.addEventListener('dragover', (e: DragEvent) => {
    e.preventDefault();
    if (!dragEl) return;
    if (dateGrid.contains(dragEl)) return;
    const before = getInsertPosition(dateGrid, e.clientY);
    dateGrid.insertBefore(dragEl, before);
});

// Wire all items
document.querySelectorAll<HTMLElement>('.order-item').forEach(makeDraggable);

// Promote: ↑ clicked → move to pinned, swap to ↓
document.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.order-promote-btn');
    if (!btn || !activePinnedGrid || !dateGrid) return;
    const item = btn.closest<HTMLElement>('.order-item');
    if (!item) return;
    activePinnedGrid.appendChild(item);
    setDemoteBtn(item);
    makeDraggable(item);
    updateCounts();
    saveOrder();
});

// Demote: ↓ clicked → move to date, swap to ↑
document.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.order-demote-btn');
    if (!btn || !activePinnedGrid || !dateGrid) return;
    const item = btn.closest<HTMLElement>('.order-item');
    if (!item) return;
    dateGrid.insertBefore(item, dateGrid.firstChild);
    setPromoteBtn(item);
    makeDraggable(item);
    updateCounts();
    saveOrder();
});

// Sort all by date
sortByDateBtn?.addEventListener('click', () => {
    if (!confirm('Remove all custom ordering? Photos will revert to the default order.')) return;
    if (!activePinnedGrid || !dateGrid) return;
    Array.from(activePinnedGrid.querySelectorAll('.order-item')).forEach(el => dateGrid.appendChild(el));
    updateCounts();
    clearOrder();
});

updateCounts();
