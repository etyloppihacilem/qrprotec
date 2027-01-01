# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/__init__.py
#       -\-    _|__
#        |\___/  . \        Created on 16 Nov. 2026 at 19:45
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""API JSON, en plusieurs fichiers : common (aides), public (vues des deux API), local (gestion), notif_settings,
douchette, departs (departs en poste), prints (etiquettes demandees depuis le web), bureau_prints (etiquettes demandees depuis le bureau, rendues par le poste), device_sessions (connexions du web liees a l'appareil), purchases (commandes
fournisseurs), printers (imprimantes gardees par le serveur), ux (suivi de l'ergonomie du web). Tout est reexporte ici : urls.py, live.py et les tests ecrivent views.<nom> comme avant le
decoupage."""

from .common import *  # noqa: F401,F403
from .public import *  # noqa: F401,F403
from .local import *  # noqa: F401,F403
from .notif_settings import *  # noqa: F401,F403
from .douchette import *  # noqa: F401,F403
from .departs import *  # noqa: F401,F403
from .prints import *  # noqa: F401,F403
from .passkeys import *  # noqa: F401,F403
from .device_sessions import *  # noqa: F401,F403
from .purchases import *  # noqa: F401,F403
from .bureau_access import *  # noqa: F401,F403
from .bureau_prints import *  # noqa: F401,F403
from .label_templates import *  # noqa: F401,F403
from .printers import *  # noqa: F401,F403
from .ux import *  # noqa: F401,F403
from .common import _permission_call  # noqa: F401
