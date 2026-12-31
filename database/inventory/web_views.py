# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          web_views.py
#       -\-    _|__
#        |\___/  . \        Created on 30 Sep. 2026 at 10:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Front web mobile (page unique) servi par l'API publique.

La page repond aux URLs encodees dans les QR codes (verif?lot=..., badge?m=..., item?id=..., task?id=..., pack?id=...) : scanner
une etiquette avec l'appareil photo du telephone ouvre directement la bonne vue.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from django.http import FileResponse, Http404, HttpRequest, HttpResponse, HttpResponseNotModified
from django.utils.http import http_date, parse_http_date_safe

from .models import ServerSettings, code_prefix

WEB_DIR = Path(__file__).resolve().parent / 'web'

# Module WebAssembly de zxing-cpp (~1 Mo, lu par decoder.js) : nom versionne, garde en cache par le navigateur
WASM = 'vendor/zxing-reader-3.1.6.wasm'

# Fichiers servis (liste blanche) et leur type
ASSETS = {
    'app.css': 'text/css; charset=utf-8',
    'vendor/jsQR.js': 'text/javascript; charset=utf-8',
    'camera-scan.js': 'text/javascript; charset=utf-8',  # lecture limitee au viseur (web/app/ et scanner.js)
    'decoder.js': 'text/javascript; charset=utf-8',  # worker zxing-cpp quand BarcodeDetector manque (Firefox, Safari iOS)
    'vendor/zxing-reader.js': 'text/javascript; charset=utf-8',
    WASM: 'application/wasm',
    'code128.js': 'text/javascript; charset=utf-8',  # codes-barres des etiquettes d'items (web/app/ et scanner.js)
    'vendor/qrcode.js': 'text/javascript; charset=utf-8',  # QR code du lien de deblocage du PIN
    'scanner.js': 'text/javascript; charset=utf-8',
    'douchette.js': 'text/javascript; charset=utf-8',  # easter egg (web/app/ et scanner.js)
    'viewport.js': 'text/javascript; charset=utf-8',  # hauteur de la fenetre visible (--app-h d'app.css)
    # suivi de l'ergonomie (ux_monitor.py) : charge par la page seulement quand un admin l'a active
    'ux-monitor.js': 'text/javascript; charset=utf-8',
    'manifest.webmanifest': 'application/manifest+json',
    'sw.js': 'text/javascript; charset=utf-8',  # service worker des notifications web (portee web/)
    'favicon.png': 'image/png',
    'icon-192.png': 'image/png',
    'icon-512.png': 'image/png',
    'icon-maskable-192.png': 'image/png',  # plein cadre : Android le decoupe en rond (ou autre forme du lanceur)
    'icon-maskable-512.png': 'image/png',
    'apple-touch-icon.png': 'image/png',  # iPhone : sans transparence, iOS arrondit lui-meme les coins
}
# Front web decoupe en scripts classiques charges dans l'ordre par index.html : web/app/<nom>.js
ASSETS.update({f'app/{path.name}': 'text/javascript; charset=utf-8' for path in (WEB_DIR / 'app').glob('*.js')})
# Icones des boutons (web/app/) : un fichier SVG par icone, web/icons/<nom>.svg
ASSETS.update({f'icons/{path.name}': 'image/svg+xml' for path in (WEB_DIR / 'icons').glob('*.svg')})
# Emojis d'Android sur les appareils Apple : police reduite aux emojis du code, generee a la construction du paquet
# (packaging/emoji-font.py, `make emoji-font`). Absente (depot sans construction) : emojis du systeme.
EMOJI_FILES = {'emoji.css': 'text/css; charset=utf-8', 'emoji.ttf': 'font/ttf'}
if all((WEB_DIR / name).is_file() for name in EMOJI_FILES):
    ASSETS.update(EMOJI_FILES)

# Page du bureau (ordinateur, /bureau : web/bureau/*.js, web/bureau.css et son manifeste), a part du web du
# telephone : jamais gardee hors connexion (pas dans offline_files), le telephone ne telecharge rien de plus. Elle
# reutilise les scripts de base de web/app/ (ASSETS).
BUREAU_ASSETS = {
    'bureau.css': 'text/css; charset=utf-8',
    'bureau.webmanifest': 'application/manifest+json',
}
BUREAU_ASSETS.update({f'bureau/{path.name}': 'text/javascript; charset=utf-8' for path in (WEB_DIR / 'bureau').glob('*.js')})
# rendu des etiquettes hors de la page (Web Worker), charge par web/bureau/label-render.js
BUREAU_ASSETS['bureau/workers/label-render.js'] = 'text/javascript; charset=utf-8'
# Moteur de rendu des etiquettes du poste en WebAssembly (editeur d'etiquettes du bureau, `make label-wasm`, construit
# par la CI) : absent (depot sans construction), l'editeur dit qu'il n'est pas installe.
LABEL_WASM_FILES = {
    'bureau/wasm/label-render.js': 'text/javascript; charset=utf-8',
    'bureau/wasm/label-render.wasm': 'application/wasm',
    'bureau/wasm/label-render.data': 'application/octet-stream',  # polices DejaVu du poste
}
if all((WEB_DIR / name).is_file() for name in LABEL_WASM_FILES):
    BUREAU_ASSETS.update(LABEL_WASM_FILES)


def _file(request: HttpRequest, path: Path, content_type: str, cache: str) -> FileResponse | HttpResponseNotModified:
    """Fichier statique avec ETag et Last-Modified : le navigateur garde sa copie et la revalide (304, sans corps)
    au lieu de retelecharger les scripts de web/app/ et les autres (~600 Ko) a chaque ouverture. Comparaison a l'egalite (date et
    taille du fichier) : une mise a jour du paquet est toujours reprise, meme si la date du nouveau fichier est
    plus ancienne."""
    stat = path.stat()
    mtime = int(stat.st_mtime)
    etag = f'"{mtime:x}-{stat.st_size:x}"'
    if_none_match = request.headers.get('If-None-Match')
    if if_none_match is not None:
        # Caddy (encode gzip/zstd) peut renvoyer l'ETag avec un suffixe : "...-zstd"
        tags = [tag.strip().removeprefix('W/') for tag in if_none_match.split(',')]
        fresh = any(tag == etag or tag.startswith(etag[:-1] + '-') for tag in tags)
    else:
        fresh = parse_http_date_safe(request.headers.get('If-Modified-Since', '')) == mtime
    response = HttpResponseNotModified() if fresh else FileResponse(open(path, 'rb'), content_type=content_type)
    response['ETag'] = etag
    response['Last-Modified'] = http_date(mtime)
    response['Cache-Control'] = cache
    response['X-Content-Type-Options'] = 'nosniff'
    return response


def _csp(request: HttpRequest) -> str:
    """Content-Security-Policy des pages : scripts, styles, images et connexions du site seulement. Les styles
    en ligne restent permis (attributs style poses par web/app/, <style> de scanner.html), les images data: aussi
    (QR codes generes par qrcode.js). WebSocket du suivi en direct et de la douchette : meme hote en ws(s)://."""
    host = request.get_host()
    sockets = f'wss://{host}' if request.is_secure() else f'ws://{host} wss://{host}'
    return '; '.join((
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        f"connect-src 'self' {sockets}",
        "worker-src 'self'",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ))


BARCODE_SCRIPT = '  <script src="web/code128.js" defer></script>\n'
EMOJI_STYLESHEET = '  <link rel="stylesheet" href="web/emoji.css">\n'
CODE_PREFIX_META = '<meta name="qrprotec-code-prefix" content="">'


def _page(request: HttpRequest, name: str) -> HttpResponse:
    """Page HTML ; sans le decodeur de codes-barres (web/code128.js) tant que le reglage du serveur le coupe :
    aucune etiquette a code-barres en circulation, la page reste plus legere. Le code de l'antenne (2 lettres ou
    chiffres, sans caractere a echapper) est ecrit dans la page : elle lit les etiquettes, meme hors connexion."""
    html = (WEB_DIR / name).read_text(encoding='utf-8')
    html = html.replace(CODE_PREFIX_META, CODE_PREFIX_META.replace('content=""', f'content="{code_prefix()}"'))
    if not ServerSettings.get().web_barcodes:
        html = html.replace(BARCODE_SCRIPT, '')
    if 'emoji.css' not in ASSETS:  # police des emojis pas construite : pas de lien vers un fichier absent
        html = html.replace(EMOJI_STYLESHEET, '')
    response = HttpResponse(html, content_type='text/html; charset=utf-8')
    response['Cache-Control'] = 'no-cache'
    response['X-Content-Type-Options'] = 'nosniff'
    response['Content-Security-Policy'] = _csp(request)
    return response


def page(request: HttpRequest) -> HttpResponse:
    response = _page(request, 'index.html')
    response['Permissions-Policy'] = 'camera=(self)'
    response['Referrer-Policy'] = 'no-referrer'  # l'URL peut contenir la cle du lot ou du badge
    return response


def scanner_page(request: HttpRequest) -> HttpResponse:
    """Page du telephone-douchette (QR code affiche par le front : scanner?s=SESSION&k=CLE)."""
    response = _page(request, 'scanner.html')
    response['Permissions-Policy'] = 'camera=(self)'
    response['Referrer-Policy'] = 'no-referrer'
    return response


def bureau_page(request: HttpRequest) -> HttpResponse:
    """Page du bureau : la gestion du poste dans le navigateur d'un ordinateur (gestion et admin connectes par passkey,
    voir docs/technique/web-bureau.md). Ni camera ni hors connexion : une douchette USB tape les codes."""
    response = _page(request, 'bureau.html')
    response['Permissions-Policy'] = 'camera=()'
    response['Referrer-Policy'] = 'no-referrer'
    return response


ROBOTS_TXT = 'User-agent: *\nDisallow: /\n'


def robots_txt(request: HttpRequest) -> HttpResponse:
    """Site prive (etiquettes, fiches de lots, connexion) : aucun moteur de recherche ne doit l'indexer. Les
    robots honnetes lisent ce fichier ; l'en-tete X-Robots-Tag (NoIndexMiddleware) couvre les autres pages."""
    response = HttpResponse(ROBOTS_TXT, content_type='text/plain; charset=utf-8')
    response['Cache-Control'] = 'max-age=86400'
    return response


def favicon(request: HttpRequest) -> FileResponse | HttpResponseNotModified:
    # demande d'office par les navigateurs a la racine du site
    return _file(request, WEB_DIR / 'favicon.png', 'image/png', 'max-age=86400')


# Pages de l'appli (URLs des QR codes) : toutes servent index.html. Hors connexion, le service worker de l'appli
# (app-sw.js) repond a chacune avec la copie gardee de la page.
PAGES = ('', 'verif', 'badge', 'item', 'task', 'count', 'liste', 'pack', 'seal', 'unseal', 'pinreset', 'poste')


def offline_files() -> list[str]:
    """Fichiers gardes par le telephone pour ouvrir l'appli sans reseau : la page et tout ASSETS (sauf le service
    worker des notifications et le suivi de l'ergonomie, telecharge seulement s'il est active). Un nouveau fichier du front n'a qu'a etre ajoute a ASSETS."""
    return ['./'] + [f'web/{name}' for name in ASSETS if name not in ('sw.js', 'ux-monitor.js')]


def offline_version() -> str:
    """Empreinte de la version du front (date et taille de chaque fichier, comme l'ETag, et reglage des codes-barres
    et code de l'antenne, qui changent la page) : une mise a jour du paquet change le service worker, qui recharge alors tous les fichiers."""
    digest = hashlib.sha256(f'{ServerSettings.get().web_barcodes}:{code_prefix()}'.encode())
    for name in ['index.html', 'app-sw.js', *ASSETS]:
        stat = (WEB_DIR / name).stat()
        digest.update(f'{name}:{int(stat.st_mtime)}:{stat.st_size};'.encode())
    return digest.hexdigest()[:16]


def app_service_worker(request: HttpRequest) -> HttpResponse:
    """Service worker de l'appli (web/app-sw.js), a la racine pour que sa portee couvre toutes les pages. Version et
    liste des fichiers ecrites dedans : le navigateur le relit a chaque ouverture et le voit changer a chaque mise a
    jour du front."""
    script = (WEB_DIR / 'app-sw.js').read_text(encoding='utf-8')
    script = script.replace("'__VERSION__'", json.dumps(offline_version()))
    script = script.replace("['__FILES__']", json.dumps(offline_files()))
    script = script.replace("['__PAGES__']", json.dumps(list(PAGES)))
    response = HttpResponse(script, content_type='text/javascript; charset=utf-8')
    response['Cache-Control'] = 'no-cache'
    response['X-Content-Type-Options'] = 'nosniff'
    return response


def asset(request: HttpRequest, name: str) -> FileResponse | HttpResponseNotModified:
    content_type = ASSETS.get(name) or BUREAU_ASSETS.get(name)
    if content_type is None:
        raise Http404()
    return _file(request, WEB_DIR / name, content_type, 'max-age=31536000, immutable' if name == WASM else 'no-cache')
