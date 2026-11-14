// The profanity filter (step 14): the browser's word list and masking
// (js/chat-filter.js, used by the demo lobby) match the server's
// (private.clean_chat in docs/supabase-multiplayer-14.sql).
//   node tools/check-chat.mjs
import { readFileSync } from 'node:fs';
import { WORDS, clean, CHAT } from '../js/chat-filter.js';

let failures = 0;
const check = (cond, label) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) failures++; };
const sql = readFileSync(new URL('../docs/supabase-multiplayer-14.sql', import.meta.url), 'utf8');
const list = sql.match(/words text\[\] := array\[([^\]]+)\]/)[1].match(/'([^']+)'/g).map((w) => w.slice(1, -1));
check(JSON.stringify(list) === JSON.stringify(WORDS), `the same ${WORDS.length} words in the SQL and the browser`);
check(/chat_max_length int not null default (\d+)/.exec(sql)[1] == CHAT.maxLength && /chat_per_10s int not null default (\d+)/.exec(sql)[1] == CHAT.per10s
  && /chat_per_minute int not null default (\d+)/.exec(sql)[1] == CHAT.perMinute, `the same limits (${CHAT.maxLength} characters, ${CHAT.per10s} per 10 s, ${CHAT.perMinute} a minute)`);
// The same cases as supabase/test/multiplayer-14.sql.
check(clean('Fucking hell, you MOTHERFUCKER. Shit!') === '****ing hell, you ************. ****!', `masks words, keeps endings: "${clean('Fucking hell, you MOTHERFUCKER. Shit!')}"`);
check(clean('Scunthorpe cockpit Dickens assassin') === 'Scunthorpe cockpit Dickens assassin', 'leaves words that merely contain one');
check(clean('what the fuck') === 'what the ****', 'what the ****');
console.log(failures ? `${failures} failure(s)` : 'all chat filter checks passed');
process.exit(failures ? 1 : 0);
