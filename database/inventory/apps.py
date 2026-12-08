"""Application Django de l'inventaire."""

from __future__ import annotations

from typing import Any

from django.apps import AppConfig
from django.db.models.signals import post_migrate


def _install_cache_triggers(sender: AppConfig, **kwargs: Any) -> None:
    """Apres un migrate : declencheurs du cache des calculs lourds sur les tables nouvelles ou reconstruites."""
    from . import datacache
    datacache.ensure_triggers()


class InventoryConfig(AppConfig):
    name = 'inventory'

    def ready(self) -> None:
        post_migrate.connect(_install_cache_triggers, sender=self, dispatch_uid='qrprotec-cache-triggers')
