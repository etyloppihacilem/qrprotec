# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/bureau_docs.py
#       -\-    _|__
#        |\___/  . \        Created on 31 Dec. 2026 at 10:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Documentation du projet (docs/*.md) en lecture pour le bureau, comme Administration > Documentation du poste
(app/src/ui/windows/doc_window.cpp, admins). Le poste embarque la doc a sa construction ; le serveur la lit dans le
dossier docs/ du depot (ou celui du paquet, %{appdir}/docs), ou dans QRPROTEC_DOCS_DIR. Le web fait le rendu Markdown
(web/bureau/docs.js)."""

from __future__ import annotations

import os
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .common import ADMIN, ApiError, desk_user, handle_errors

if TYPE_CHECKING:
    from rest_framework.request import Request

__all__ = ['docs_index', 'docs_page']

# views/ -> inventory/ -> database/ (depot) ou backend/ (paquet) -> racine du depot ou %{appdir}
DOCS_DIR = Path(os.environ.get('QRPROTEC_DOCS_DIR') or Path(__file__).resolve().parents[3] / 'docs')
DOCS_SKIPPED = ('pdf',)  # mise en page des PDF (comme le poste, qui ne les embarque pas)
DOCS_MAX_BYTES = 512 * 1024


def _doc_files() -> list[PurePosixPath]:
    """Pages de la doc, chemins relatifs a docs/ (README.md d'abord, puis par dossier)."""
    if not DOCS_DIR.is_dir():
        return []
    root = DOCS_DIR.resolve()
    files = []
    for path in root.rglob('*.md'):
        relative = PurePosixPath(path.relative_to(root).as_posix())
        if relative.parts[0] in DOCS_SKIPPED or not path.is_file():
            continue
        files.append(relative)
    return sorted(files, key=lambda p: (len(p.parts), p.parts[:-1], p.name != 'README.md', p.name))


def _title(path: Path) -> str:
    """Premier titre de la page (« # ... »), sinon son nom de fichier."""
    try:
        with path.open(encoding='utf-8') as handle:
            for line in handle:
                if line.startswith('# '):
                    return line[2:].strip()
    except OSError:
        pass
    return path.stem


@api_view(['GET'])
@handle_errors
def docs_index(request: Request) -> Response:
    """Pages de la doc : {"pages": [{"path": "technique/back.md", "title"}], "available"} (admins)."""
    desk_user(request, ADMIN)
    root = DOCS_DIR.resolve() if DOCS_DIR.is_dir() else DOCS_DIR
    pages = [{'path': str(path), 'title': _title(root / path)} for path in _doc_files()]
    return Response({'pages': pages, 'available': bool(pages)})


@api_view(['GET'])
@handle_errors
def docs_page(request: Request, path: str) -> Response:
    """Texte Markdown d'une page de docs/ : {"path", "title", "text"} (admins). Seulement les .md de docs/ (pas de
    chemin qui en sorte)."""
    desk_user(request, ADMIN)
    wanted = PurePosixPath(path)
    if wanted.suffix != '.md' or '..' in wanted.parts or wanted.is_absolute() or wanted not in _doc_files():
        raise ApiError('Page de documentation inconnue', status.HTTP_404_NOT_FOUND)
    file = DOCS_DIR.resolve() / wanted
    if file.stat().st_size > DOCS_MAX_BYTES:
        raise ApiError('Page de documentation trop grande', status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
    return Response({'path': str(wanted), 'title': _title(file), 'text': file.read_text(encoding='utf-8')})
