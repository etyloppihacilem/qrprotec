"""Premier remplissage des modeles d'etiquettes du serveur (label_templates.py) depuis un dossier de modeles :

    qrprotec-manage import_label_templates /usr/share/qrprotec/templates

Seulement si le serveur n'a encore aucun modele (sinon rien ne change) : d'habitude, c'est le premier poste connecte
qui envoie son dossier. Les .qr du dossier ne sont jamais modifies.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

from django.core.management.base import BaseCommand, CommandError

from inventory import label_templates
from inventory.idendity import format_identity_declared
from inventory.models import LabelTemplate

if TYPE_CHECKING:
    from django.core.management.base import CommandParser


class Command(BaseCommand):
    help = "Modèles d'étiquettes du serveur repris d'un dossier de modèles (*.qr, images/), s'il n'en a encore aucun."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('directory', help='dossier des modèles (*.qr et images/)')

    def handle(self, *args: Any, **options: Any) -> None:
        directory = Path(options['directory'])
        if not directory.is_dir():
            raise CommandError(f'{directory} : dossier introuvable')
        if LabelTemplate.objects.exists():
            self.stdout.write("Le serveur a déjà des modèles d'étiquettes : rien n'est importé.")
            return
        counts = label_templates.import_directory(directory, format_identity_declared('Import du dossier'))
        self.stdout.write(f"{counts['templates']} modèle(s) et {counts['images']} image(s) importés de {directory}.")
