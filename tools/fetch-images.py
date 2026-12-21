#!/usr/bin/env python3
"""Era art and city pictures for the menus and panels (step 16).

  python3 tools/fetch-images.py            fetch what's missing
  python3 tools/fetch-images.py --force    fetch everything again

For each subject, the lead image of its English Wikipedia article (the
picture editors chose to show it) is looked up; Wikimedia Commons is asked
for its license and author in batched queries; only public domain, CC0, CC BY
and CC BY-SA files are kept. Each is cropped (era art 16:9, cities 2:1),
resized and saved as WebP:

  assets/images/era-<id>.webp     960×540, the era screen, menu and lobby
  assets/images/city-<key>.webp   640×320, nation select and the city panel
  js/image-index.js               which file, its credit, and city name variants
  docs/IMAGES.md                  every image with author, license and source

The requests are paced (Commons rate-limits): a full run takes a few minutes.
"""
import html
import io, json, re, sys, time, urllib.parse, urllib.request
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'assets' / 'images'
UA = 'IronMeridianAssetBuilder/1.0 (open-source game asset script)'
ALLOWED = re.compile(r'^(public domain|pd\b|cc0|cc by(-sa)? \d|cc-by(-sa)?-\d)', re.I)

# Era art: one Wikipedia article per era, its lead image.
ERAS = [
    ('alexander', 'Alexander Mosaic'),
    ('rome', 'Roman Forum'),
    ('viking', 'Oseberg ship'),
    ('medieval', 'Cité de Carcassonne'),
    ('mongol', 'Genghis Khan'),
    ('discovery', 'Landing of Columbus'),
    ('napoleon', 'Battle of Austerlitz'),
    ('empires', 'The Great Exhibition'),
    ('ww1', 'Battle of the Somme'),
    ('ww2', 'Normandy landings'),
    ('coldwar', 'Berlin Wall'),
    ('modern', 'The Blue Marble'),
    ('fictional', 'Carta marina'),
]
# City pictures: key, article, and the names the city goes by on the era maps.
CITIES = [
    ('rome', 'Colosseum', ['Roma', 'Rome']),
    ('constantinople', 'Hagia Sophia', ['Constantinople', 'Istanbul', 'Byzantium', 'Byzantion']),
    ('paris', 'Notre-Dame de Paris', ['Paris', 'Lutetia']),
    ('london', 'Tower of London', ['London', 'Londinium', 'Wandsworth', 'Westminster']),
    ('berlin', 'Brandenburg Gate', ['Berlin']),
    ('moscow', 'Saint Basil\'s Cathedral', ['Moscow', 'Moskva']),
    ('petersburg', 'Winter Palace', ['Petrograd', 'Saint Petersburg', 'St. Petersburg', 'St Petersburg', 'Leningrad']),
    ('vienna', 'Schönbrunn Palace', ['Vienna', 'Wien', 'Vindobona']),
    ('washington', 'United States Capitol', ['Washington', 'Washington, D.C.']),
    ('tokyo', 'Imperial Palace, Tokyo', ['Tokyo', 'Edo']),
    ('kyoto', 'Kinkaku-ji', ['Kyoto', 'Heian-kyō', 'Heian']),
    ('beijing', 'Forbidden City', ['Beijing', 'Peking', 'Peiping', 'Khanbaliq', 'Dadu']),
    ('nanjing', 'Ming Xiaoling Mausoleum', ['Nanjing', 'Nanking']),
    ('chongqing', 'Chongqing', ['Chungking', 'Chongqing']),
    ('hangzhou', 'Leifeng Pagoda', ["Lin'an", 'Hangzhou']),
    ('luoyang', 'Longmen Grottoes', ['Luoyang']),
    ('delhi', 'Red Fort', ['Delhi', 'New Delhi', 'Shahjahanabad']),
    ('agra', 'Taj Mahal', ['Agra']),
    ('bonn', 'Bonn Minster', ['Bonn']),
    ('aachen', 'Aachen Cathedral', ['Aachen', 'Aix-la-Chapelle']),
    ('ctesiphon', 'Taq Kasra', ['Ctesiphon']),
    ('karakorum', 'Erdene Zuu Monastery', ['Karakorum', 'Kharkhorum']),
    ('marrakesh', 'Koutoubia Mosque', ['Marrakesh', 'Marrakech']),
    ('aksum', 'Obelisk of Axum', ['Aksum', 'Axum']),
    ('athens', 'Parthenon', ['Athens', 'Athenai']),
    ('babylon', 'Ishtar Gate', ['Babylon']),
    ('alexandria', 'Pompey\'s Pillar (column)', ['Alexandria']),
    ('carthage', 'Baths of Antoninus', ['Carthage', 'Carthago', 'Qart-hadasht']),
        ('cordoba', 'Mosque–Cathedral of Córdoba', ['Córdoba', 'Cordoba', 'Qurtuba']),
    ('baghdad', 'Mustansiriya Madrasah', ['Baghdad']),
    ('cairo', 'Al-Azhar Mosque', ['Cairo', 'Al-Qahira', 'Fustat']),
    ('kyiv', 'Saint Sophia Cathedral, Kyiv', ['Kyiv', 'Kiev', 'Kiew']),
    ('venice', 'St Mark\'s Basilica', ['Venice', 'Venezia']),
    ('madrid', 'Royal Palace of Madrid', ['Madrid']),
    ('toledo', 'Alcázar of Toledo', ['Toledo']),
    ('lisbon', 'Belém Tower', ['Lisbon', 'Lisboa']),
    ('tenochtitlan', 'Tenochtitlan', ['Tenochtitlan', 'Mexico City', 'Mexico']),
    ('cusco', 'Sacsayhuamán', ['Cusco', 'Cuzco']),
    ('samarkand', 'Registan', ['Samarkand', 'Samarqand']),
    ('isfahan', 'Shah Mosque (Isfahan)', ['Isfahan', 'Esfahan']),
    ('amsterdam', 'Royal Palace of Amsterdam', ['Amsterdam']),
    ('stockholm', 'Stockholm Palace', ['Stockholm']),
    ('copenhagen', 'Christiansborg Palace', ['Copenhagen', 'København', 'Roskilde']),
    ('warsaw', 'Royal Castle, Warsaw', ['Warsaw', 'Warszawa']),
    ('budapest', 'Hungarian Parliament Building', ['Budapest', 'Buda', 'Esztergom']),
    ('prague', 'Prague Castle', ['Prague', 'Praha']),
    ('ottawa', 'Parliament Hill', ['Ottawa']),
    ('canberra', 'Parliament House, Canberra', ['Canberra']),
    ('brasilia', 'Cathedral of Brasília', ['Brasília', 'Brasilia', 'Rio de Janeiro']),
    ('ankara', 'Anıtkabir', ['Ankara', 'Angora']),
    ('tehran', 'Golestan Palace', ['Tehran', 'Teheran']),
    ('pella', 'Pella', ['Pella']),
    ('kaifeng', 'Iron Pagoda', ['Kaifeng']),
]


CACHE = ROOT / 'data' / 'raw' / 'image-lookups.json'   # git-ignored: lookups survive a rate-limited run
cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
# Older lookups kept query strings and thumbnail prefixes: clean them, and redo the license batches.
for _k in list(cache):
    if _k.startswith('info:'): del cache[_k]
    elif _k.startswith('lead:') and isinstance(cache[_k], str): cache[_k] = re.sub(r'^\d+px-', '', cache[_k].split('?', 1)[0])
def save_cache():
    CACHE.parent.mkdir(parents=True, exist_ok=True); CACHE.write_text(json.dumps(cache, indent=1))


def get(url, tries=8):
    for i in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=60).read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 503) and i < tries - 1:
                wait = int(e.headers.get('Retry-After') or 0) or 20 * (i + 1)
                print(f'    rate limited, waiting {wait} s', flush=True)
                time.sleep(min(wait, 180)); continue
            raise


def lead_file(article):
    """The Commons file name of an article's lead image, or None."""
    d = json.loads(get('https://en.wikipedia.org/api/rest_v1/page/summary/' + urllib.parse.quote(article.replace(' ', '_'), safe='')))
    src = (d.get('originalimage') or {}).get('source')
    return file_of(src) if src else None


def file_of(src):
    """The Commons file name in an upload URL (no query string, no thumbnail size)."""
    path = urllib.parse.urlparse(src).path if '://' in src else src.split('?', 1)[0]
    parts = path.split('/')
    name = parts[-2] if '/thumb/' in path and len(parts) > 1 else parts[-1]
    return re.sub(r'^\d+px-', '', urllib.parse.unquote(name))


def short_artist(a):
    """An author credit short enough for a caption: the name, without notes like "Feel free to use…"."""
    a = re.sub(r'\s+', ' ', html.unescape(a or '')).strip()               # "Read &amp; Co." → "Read & Co."
    a = re.sub(r'^\S+\.(jpe?g|png|tiff?)\s*:\s*', '', a, flags=re.I)        # "File.jpg: Name" (a derivative's source)
    a = re.sub(r'^(.+?)\1$', r'\1', a)                                        # "Unknown authorUnknown author"
    a = re.sub(r'^(this photo was taken by|photo by|photograph by|by)\s+', '', a, flags=re.I)
    a = re.split(r'\.\s|\s[-–]\s|;|\(|\bFeel free\b|\bPlease\b', a)[0].strip(' .,')
    return (a[:48] + '…' if len(a) > 48 else a) or 'Unknown'


def commons_info(files, width):
    """License, author and a thumbnail URL for each file (50 per request)."""
    out = {}
    for i in range(0, len(files), 50):
        chunk = files[i:i + 50]
        q = urllib.parse.urlencode({'action': 'query', 'format': 'json', 'prop': 'imageinfo', 'iiprop': 'url|extmetadata|size|mime',
                                    'iiurlwidth': width, 'titles': '|'.join('File:' + f for f in chunk), 'maxlag': 5})
        d = json.loads(get('https://commons.wikimedia.org/w/api.php?' + q))
        norm = {n['to']: n['from'] for n in d['query'].get('normalized', [])}
        for p in d['query']['pages'].values():
            if 'imageinfo' not in p: continue
            ii = p['imageinfo'][0]; m = ii.get('extmetadata', {})
            strip = lambda s: re.sub(r'<[^>]+>', '', s or '').strip()
            name = norm.get(p['title'], p['title'])[5:]
            out[name] = {
                'license': strip(m.get('LicenseShortName', {}).get('value')),
                'artist': short_artist(strip(m.get('Artist', {}).get('value'))),
                'page': ii.get('descriptionurl'), 'thumb': ii.get('thumburl') or ii.get('url'),
                'mime': ii.get('mime'), 'w': ii.get('width', 0),
            }
        time.sleep(2)
    return out


def crop_save(data, path, w, h):
    im = Image.open(io.BytesIO(data)).convert('RGB')
    r = w / h
    iw, ih = im.size
    if iw / ih > r:
        nw = int(ih * r); box = ((iw - nw) // 2, 0, (iw - nw) // 2 + nw, ih)
    else:
        nh = int(iw / r); top = max(0, int((ih - nh) * 0.4)); box = (0, top, iw, top + nh)
    im.crop(box).resize((w, h), Image.LANCZOS).save(path, 'WEBP', quality=72, method=6)


def main():
    force = '--force' in sys.argv
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = [('era', k, a, [], 960, 540) for k, a in ERAS] + [('city', k, a, names, 640, 320) for k, a, names in CITIES]
    files = {}
    for kind, key, article, names, w, h in jobs:
        ck = f'lead:{article}'
        if ck not in cache:
            try:
                cache[ck] = lead_file(article); save_cache()
            except Exception as e:
                print(f'  {kind} {key}: no article image ({e})', flush=True)
            time.sleep(2.5)
        files[(kind, key)] = cache.get(ck)
    info = {}
    for width in (1280, 900):
        want = [f for (kind, key), f in files.items() if f and (width == 1280) == (kind == 'era')]
        ck = f'info:{width}:' + '|'.join(sorted(set(want)))
        if ck not in cache:
            cache[ck] = commons_info(sorted(set(want)), width); save_cache()
        info.update({(width, f): v for f, v in cache[ck].items()})
    index = {'era': {}, 'city': {}}
    credits = []
    for kind, key, article, names, w, h in jobs:
        f = files.get((kind, key))
        meta = info.get((1280 if kind == 'era' else 900, f)) if f else None
        if not meta:
            print(f'  skip {kind} {key}: no Commons file'); continue
        if not ALLOWED.match(meta['license']) or meta['mime'] not in ('image/jpeg', 'image/png', 'image/tiff', 'image/webp'):
            print(f'  skip {kind} {key}: {f} ({meta["license"]}, {meta["mime"]})'); continue
        path = OUT / f'{kind}-{key}.webp'
        if force or not path.exists():
            try:
                crop_save(get(meta['thumb']), path, w, h)
            except Exception as e:
                print(f'  skip {kind} {key}: download failed ({e})', flush=True); continue
            time.sleep(3)
        credit = f'{short_artist(meta["artist"])} · {meta["license"]} · Wikimedia Commons'
        entry = {'file': f'assets/images/{path.name}', 'credit': credit, 'title': f}
        if kind == 'city': entry['names'] = names
        index[kind][key] = entry
        credits.append((kind, key, article, f, meta))
        print(f'  ok {kind} {key}: {f} ({meta["license"]})')
    js = ('// Generated by tools/fetch-images.py: era art and city pictures with their credits (docs/IMAGES.md).\n'
          f'export const ERA_IMAGES = {json.dumps(index["era"], ensure_ascii=False, indent=2)};\n'
          f'export const CITY_IMAGES = {json.dumps(index["city"], ensure_ascii=False, indent=2)};\n')
    (ROOT / 'js' / 'image-index.js').write_text(js)
    rows = '\n'.join(f'| {kind} | {key} | [{f}]({m["page"]}) | {short_artist(m["artist"])} | {m["license"]} |' for kind, key, article, f, m in credits)
    (ROOT / 'docs' / 'IMAGES.md').write_text(f"""# Images

Era art and city pictures (step 16) come from Wikimedia Commons: for each subject, the lead image of its
English Wikipedia article, kept only if it is public domain, CC0, CC BY or CC BY-SA. Each is cropped and
resized to WebP in `assets/images/` by `python3 tools/fetch-images.py`, which also writes this table and
`js/image-index.js`. In the game the credit is shown with each picture (hover or tap the ⓘ).

CC BY-SA images are adapted (cropped, resized); the adapted files are shared under the same license.

| Kind | Key | File (Commons page) | Author | License |
|---|---|---|---|---|
{rows}
""")
    total = sum(p.stat().st_size for p in OUT.glob('*.webp'))
    print(f'{len(credits)} images, {total / 1024:.0f} KB in {OUT}')


if __name__ == '__main__':
    main()
