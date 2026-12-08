"""Processus de prechauffage du cache, lance par manage.py serve (voir inventory/cache_worker.py) : ne pas lancer a
la main, il attend les commandes du serveur sur son entree standard."""

from __future__ import annotations

import os
import sys
from typing import TYPE_CHECKING, Any

from django.core.management.base import BaseCommand

from inventory.cache_worker import run_worker

if TYPE_CHECKING:
    from django.core.management.base import CommandParser


class Command(BaseCommand):
    help = "Processus de préchauffage du cache (lancé par serve, ne pas lancer à la main)"

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--part', type=int, default=0, help="Part des calculs de ce processus (0 a parts - 1)")
        parser.add_argument('--parts', type=int, default=1, help="Nombre de processus de prechauffage")

    def handle(self, *args: Any, **options: Any) -> None:
        # stdout sert aux resultats : ce qui s'ecrirait dessus (print, journaux) va sur stderr
        results = os.fdopen(os.dup(1), 'wb')
        os.dup2(2, 1)
        sys.stdout = sys.stderr
        run_worker(sys.stdin.buffer, results, options['part'], max(1, options['parts']))
