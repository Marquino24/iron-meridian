/**
 * chat-filter.js — The optional profanity filter for multiplayer chat (step 14).
 *
 * Off by default; a game's creator turns it on in the game's settings
 * (games.chat_filter). When on, the server (send_chat() in
 * docs/supabase-multiplayer-14.sql) masks these words before storing a message,
 * so everyone sees the same text; the demo lobby uses clean() below. The word
 * list must match the SQL one (tools/check-chat.mjs compares them).
 *
 * Basic on purpose: whole words and their common endings (fuck → fucking),
 * not letter games ("f.u.c.k"). It's a courtesy, not moderation; the creator
 * can also mute a player.
 */

export const WORDS = [
  'fuck', 'motherfucker', 'shit', 'bullshit', 'cunt', 'bitch', 'bastard', 'asshole', 'arsehole', 'dick', 'cock',
  'pussy', 'wanker', 'twat', 'slut', 'whore', 'prick', 'jackass', 'dumbass', 'douche', 'faggot', 'fag', 'nigger',
  'nigga', 'retard', 'kike', 'spic', 'chink', 'tranny', 'dyke',
];
const ENDINGS = '(s|es|ed|ing|er|ers|y)?';

/** The pattern the SQL uses too: a listed word, then an optional ending, as a whole word. */
const RE = new RegExp(`\\b(${WORDS.join('|')})${ENDINGS}\\b`, 'gi');

/** Mask listed words: "fucking hell" → "****ing hell". */
export function clean(text) {
  return String(text).replace(RE, (m, w, end = '') => '*'.repeat(w.length) + (end ?? ''));
}

/** Chat limits (the SQL enforces the same: private.mp_limits). */
export const CHAT = { maxLength: 500, per10s: 5, perMinute: 20 };
