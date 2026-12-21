/**
 * art.js — Era art and city pictures for the menus and panels (step 16).
 *
 * The images are public domain or Creative Commons photos and paintings from
 * Wikimedia Commons (docs/IMAGES.md, tools/fetch-images.py), cropped to WebP
 * in assets/images/. Each is shown with its credit. The single-file preview
 * embeds them (<script type="text/plain" id="asset-art-<name>">).
 */

import { ERA_IMAGES, CITY_IMAGES } from './image-index.js';

const key = (s) => String(s ?? '').normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase();
const byName = new Map();
for (const [k, c] of Object.entries(CITY_IMAGES)) for (const n of c.names ?? []) byName.set(key(n), { key: k, ...c });

/** A URL for an image file: the embedded copy in the single-file build, else the file. */
function urlOf(file) {
  const stem = file.replace(/^.*\//, '').replace(/\.webp$/, '');
  const embedded = typeof document !== 'undefined' && document.getElementById(`asset-art-${stem}`);
  return embedded ? embedded.textContent.trim() : file;
}

/** { url, credit } for an era, or null. */
export function eraArt(eraId) {
  const e = ERA_IMAGES[eraId];
  return e ? { url: urlOf(e.file), credit: e.credit } : null;
}

/** { url, credit, key } for a city by any of its names (Peking, Beijing…), or null. */
export function cityArt(...names) {
  for (const n of names) {
    const c = byName.get(key(n));
    if (c) return { url: urlOf(c.file), credit: c.credit, key: c.key };
  }
  return null;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * A picture with its credit: <figure class="art …"><img><figcaption>credit</figcaption></figure>.
 * The image hides itself if it can't load (e.g. a host without the files).
 */
export function artHtml(art, { cls = '', alt = '', caption = '' } = {}) {
  if (!art) return '';
  return `<figure class="art ${cls}"><img src="${esc(art.url)}" alt="${esc(alt)}" loading="lazy" decoding="async" onerror="this.closest('figure').hidden=true">
    ${caption ? `<span class="art-title">${caption}</span>` : ''}<figcaption>${esc(art.credit)}</figcaption></figure>`;
}
