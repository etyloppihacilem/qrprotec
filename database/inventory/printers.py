# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          printers.py
#       -\-    _|__
#        |\___/  . \        Created on 01 Jan. 2027 at 11:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Imprimantes d'etiquettes gardees par le serveur (models.Printer), pour imprimer sans le poste : le service
d'impression sans ecran (qrprotec-printd) tourne sur la machine du serveur (API locale) ou sur une petite machine
pres de l'imprimante (cle de front). Voir docs/technique/service-impression.md.

- La machine qui pilote l'imprimante s'annonce (announce) a chaque demarrage et a chaque tour : le serveur lui rend
  ses reglages (ceux de l'app.conf du poste : modele, adresse, noirceur, decalages...), le rouleau en place et les
  operations de maintenance demandees depuis le bureau. La premiere annonce d'une machine cree son imprimante.
- Elle envoie son etat (report_state) : file, pause (mauvais rouleau, erreur), etat lu aupres de l'imprimante. Une
  imprimante en pause depuis plus de PAUSE_TASK_MINUTES donne une tache a la TECH.
- Une machine sans ecran (`headless`) lance d'office les demandes en attente quand elle lit la file
  (launch_pending) : personne n'est la pour cliquer « Lancer l'impression ». On relit ce qu'on envoie avec l'apercu
  du bureau, et on annule une demande tant qu'elle n'est pas imprimee.
- Le bureau (gestion et admins) change les reglages, declare le rouleau en place et demande les operations de
  maintenance (calibrer, avancer, page de configuration...). Chaque changement est signale en direct aux machines
  par /ws/label-prints (print_live.hub.changed), qui relisent alors leur imprimante.
"""

from __future__ import annotations

import math
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db import transaction
from django.utils import timezone

from . import datacache
from . import journal
from .models import (
    LabelPrint, LabelSupport, OperationKind, Printer, PrinterCommand, PrinterCommandAction, PrinterKind,
)
from .print_live import hub as live

if TYPE_CHECKING:
    from datetime import datetime

ONLINE_SECONDS = 90          # pas d'annonce depuis : machine hors ligne (elle s'annonce au moins toutes les 60 s)
PAUSE_TASK_MINUTES = 5       # imprimante en pause depuis : tache TECH
COMMAND_EXPIRY_MINUTES = 30  # operation pas prise par la machine : abandonnee
MAX_STATE_TEXT = 256
SERVER_FRONT = ''            # imprimante de l'API locale : service sur la machine du serveur
SERVER_NAME = 'Imprimante du serveur'
HEADLESS_LAUNCHER = 'imprimante'  # launch_requested_by d'une demande lancee d'office par une machine sans ecran

# Reglages de l'imprimante : cle -> (type, defaut, minimum, maximum), comme RawPrinterSettings et PrintSettings du
# poste (app/src/printer/printer.hpp, bornes de AppSettings::load). Texte : longueur maximale en « maximum ».
SETTINGS: dict[str, tuple[type, Any, float | None, float | None]] = {
    'address': (str, '/dev/usb/lp0', None, 128),  # TSPL / ZPL : peripherique USB ou adresse reseau (port 9100)
    'darkness': (int, 8, 0, 15),
    'ribbon': (bool, True, None, None),          # transfert thermique ; decoche = thermique direct
    'gap_mm': (float, 2.0, 0, 20),
    'offset_x_mm': (float, 0.0, -15, 15),
    'offset_y_mm': (float, 0.0, -15, 15),
    'tear_off_mm': (float, 0.0, -15, 15),
    'speed_ips': (int, 2, 2, 6),
    'device': (str, '/dev/ttyACM0', None, 128),  # Niimbot B1 : port serie
    'baud': (int, 115200, 1200, 921600),
    'density': (int, 3, 1, 5),                   # Niimbot B1
    'label_type': (int, 1, 1, 3),                # Niimbot B1
}


class PrinterError(Exception):
    def __init__(self, message: str, code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def default_settings() -> dict[str, Any]:
    return {key: spec[1] for key, spec in SETTINGS.items()}


def clean_setting(key: str, value: Any) -> Any:
    """Valeur d'un reglage verifiee (type et bornes). Refus avec un message en clair."""
    spec = SETTINGS.get(key)
    if spec is None:
        raise PrinterError(f'Réglage inconnu : {key}')
    kind, _, low, high = spec
    if kind is bool:
        if not isinstance(value, bool):
            raise PrinterError(f'{key} : vrai ou faux attendu')
        return value
    if kind is str:
        if not isinstance(value, str) or not value.strip() or (high is not None and len(value) > high):
            raise PrinterError(f'{key} : texte de 1 à {int(high or 0)} caractères attendu')
        return value.strip()
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise PrinterError(f'{key} : nombre attendu')
    if kind is int:
        if value != int(value):
            raise PrinterError(f'{key} : nombre entier attendu')
        value = int(value)
    else:
        value = round(float(value), 2)
    if (low is not None and value < low) or (high is not None and value > high):
        raise PrinterError(f'{key} : entre {low:g} et {high:g}')
    return value


def settings_of(printer: Printer) -> dict[str, Any]:
    """Reglages complets : les valeurs enregistrees par-dessus les valeurs par defaut (cle inconnue ignoree)."""
    values = default_settings()
    stored = printer.settings if isinstance(printer.settings, dict) else {}
    for key in SETTINGS:
        if key in stored:
            values[key] = stored[key]
    return values


def online(printer: Printer, now: datetime | None = None) -> bool:
    if printer.last_seen is None:
        return False
    return (now or timezone.now()) - printer.last_seen <= timedelta(seconds=ONLINE_SECONDS)


def _pending_commands(printer: Printer) -> list[PrinterCommand]:
    since = timezone.now() - timedelta(minutes=COMMAND_EXPIRY_MINUTES)
    return list(printer.commands.filter(done__isnull=True, created__gte=since).order_by('created'))


def command_dict(command: PrinterCommand) -> dict[str, Any]:
    return {
        'id': command.id, 'action': command.action, 'label': PrinterCommandAction(command.action).label,
        'created': command.created, 'by': command.by, 'done': command.done, 'ok': command.ok,
        'reply': command.reply, 'error': command.error,
    }


def printer_dict(printer: Printer, commands: bool = False) -> dict[str, Any]:
    """Fiche d'une imprimante (bureau, machine qui la pilote). `commands` : operations en attente (machine) ou
    dernieres operations (bureau)."""
    state = printer.state if isinstance(printer.state, dict) else {}
    data: dict[str, Any] = {
        'id': printer.id, 'name': printer.name, 'front': printer.front, 'on_server': printer.front == SERVER_FRONT,
        'headless': printer.headless, 'kind': printer.kind, 'kind_label': PrinterKind(printer.kind).label,
        'settings': settings_of(printer), 'settings_version': printer.settings_version,
        'loaded_label_type': printer.loaded_label_type, 'loaded_label': printer.loaded_label or {},
        'loaded_at': printer.loaded_at, 'loaded_by': printer.loaded_by,
        'online': online(printer), 'last_seen': printer.last_seen, 'version': printer.version,
        'state': state, 'state_at': printer.state_at, 'paused_since': printer.paused_since,
    }
    if commands:
        data['commands'] = [command_dict(command) for command in _pending_commands(printer)]
    return data


def _front_label(front: str) -> str:
    return SERVER_NAME if front == SERVER_FRONT else f'Imprimante de {front}'


def _unique_name(base: str) -> str:
    name, number = base[:64], 2
    while Printer.objects.filter(name=name).exists():
        suffix = f' ({number})'
        name, number = base[:64 - len(suffix)] + suffix, number + 1
    return name


def announce(front: str, data: dict[str, Any], address: str = '') -> dict[str, Any]:
    """Machine qui pilote une imprimante (service d'impression ou poste), a son demarrage puis a chaque tour
    {"headless", "kind"?, "version"?} : cree son imprimante la premiere fois (modele annonce par la machine, reglages
    par defaut), note sa presence. Repond l'imprimante avec ses reglages et les operations a faire."""
    headless = data.get('headless') is True
    kind = data.get('kind')
    if kind is not None and kind not in PrinterKind.values:
        raise PrinterError('kind : b1, tspl ou zpl attendu')
    version = data.get('version')
    with transaction.atomic():
        printer = Printer.objects.select_for_update().filter(front=front).first()
        created = printer is None
        if printer is None:
            printer = Printer(front=front, name=_unique_name(_front_label(front)),
                              kind=kind or PrinterKind.ZPL, settings={})
        presence = ['last_seen', 'last_address', 'version']  # ignorees par le cache des calculs (datacache.IGNORED)
        changed = printer.headless != headless
        printer.headless = headless
        printer.last_seen = timezone.now()
        printer.last_address = (address or '')[:64]
        if isinstance(version, str):
            printer.version = version[:32]
        if created:
            printer.save()
        else:
            printer.save(update_fields=presence + (['headless'] if changed else []))
    if created:
        live.changed()
    return printer_dict(printer, commands=True)


def _machine_printer(front: str) -> Printer:
    printer = Printer.objects.filter(front=front).first()
    if printer is None:
        raise PrinterError("Cette machine n'a pas encore d'imprimante : elle doit d'abord s'annoncer", 404)
    return printer


def report_state(front: str, data: dict[str, Any]) -> dict[str, Any]:
    """Etat envoye par la machine {"pending", "printed", "current", "paused", "error", "needed_label_type",
    "needed_label_summary", "printer_state", "printer_state_known", "printer_state_blocking"}, comme PrintQueueStatus
    du poste. Seules ces cles sont gardees (texte raccourci)."""
    state: dict[str, Any] = {}
    for key in ('pending', 'printed'):
        value = data.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            state[key] = value
    for key in ('paused', 'printer_state_known', 'printer_state_blocking'):
        state[key] = data.get(key) is True
    for key in ('current', 'error', 'needed_label_type', 'needed_label_summary', 'printer_state'):
        value = data.get(key)
        state[key] = value[:MAX_STATE_TEXT] if isinstance(value, str) else ''
    with transaction.atomic():
        printer = Printer.objects.select_for_update().filter(front=front).first()
        if printer is None:
            raise PrinterError("Cette machine n'a pas encore d'imprimante : elle doit d'abord s'annoncer", 404)
        now = timezone.now()
        stopped = state['paused'] or state['printer_state_blocking']
        was_stopped = printer.paused_since is not None
        printer.state = state
        printer.state_at = now
        printer.last_seen = now
        fields = ['state', 'state_at', 'last_seen']  # ignorees par le cache des calculs (datacache.IGNORED)
        if stopped != was_stopped:  # tache « imprimante en pause » : seul ce changement refait les taches
            printer.paused_since = now if stopped else None
            fields.append('paused_since')
        printer.save(update_fields=fields)
    return printer_dict(printer)


def launch_pending(front: str) -> int:
    """Machine sans ecran qui lit la file : les demandes pas encore lancees le sont d'office (personne n'est la pour
    cliquer « Lancer l'impression »). Repond le nombre de demandes lancees."""
    printer = Printer.objects.filter(front=front, headless=True).first()
    if printer is None:
        return 0
    from .label_prints import pending_rows  # label_prints appelle ce module (liste des imprimantes)
    with transaction.atomic():
        ids = list(pending_rows().filter(launch_requested__isnull=True).values_list('id', flat=True))
        if ids:
            LabelPrint.objects.filter(id__in=ids).update(launch_requested=timezone.now(),
                                                         launch_requested_by=f'{HEADLESS_LAUNCHER}:{printer.name}'[:64])
            live.changed()
    return len(ids)


def finish_command(front: str, command_id: int, data: dict[str, Any]) -> dict[str, Any]:
    """Resultat d'une operation faite par la machine {"ok", "reply"?, "error"?}."""
    with transaction.atomic():
        command = PrinterCommand.objects.select_for_update().select_related('printer').filter(
            id=command_id, printer__front=front).first()
        if command is None:
            raise PrinterError('Opération introuvable', 404)
        if command.done is None:
            command.done = timezone.now()
            command.ok = data.get('ok') is True
            reply, error = data.get('reply'), data.get('error')
            command.reply = reply[:8000] if isinstance(reply, str) else ''
            command.error = error[:256] if isinstance(error, str) else ''
            command.save(update_fields=['done', 'ok', 'reply', 'error'])
    return command_dict(command)


# ---------------------------------------------------------------------------------------------------------- bureau

def printer_list() -> dict[str, Any]:
    """Bureau : imprimantes connues (les plus recemment vues d'abord), avec leurs dernieres operations."""
    printers = sorted(Printer.objects.all(), key=lambda row: (not online(row), row.name.lower()))
    result = []
    for printer in printers:
        data = printer_dict(printer)
        data['commands'] = [command_dict(command) for command in printer.commands.order_by('-created')[:10]]
        result.append(data)
    return {'printers': result, 'actions': [{'action': value, 'label': label}
                                            for value, label in PrinterCommandAction.choices],
            'kinds': [{'kind': value, 'label': label} for value, label in PrinterKind.choices],
            'defaults': default_settings()}


def get_printer(printer_id: int) -> Printer:
    printer = Printer.objects.filter(id=printer_id).first()
    if printer is None:
        raise PrinterError('Imprimante introuvable', 404)
    return printer


def update(printer_id: int, data: dict[str, Any], by: str) -> dict[str, Any]:
    """Bureau : {"name"?, "kind"?, "settings"?: {cle: valeur}} (reglages partiels, verifies un par un)."""
    with transaction.atomic():
        printer = Printer.objects.select_for_update().filter(id=printer_id).first()
        if printer is None:
            raise PrinterError('Imprimante introuvable', 404)
        changed: list[str] = []
        name = data.get('name')
        if name is not None:
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 64:
                raise PrinterError('Nom : 1 à 64 caractères')
            if Printer.objects.filter(name=name.strip()).exclude(id=printer.id).exists():
                raise PrinterError('Une autre imprimante porte déjà ce nom', 409)
            if printer.name != name.strip():
                printer.name = name.strip()
                changed.append('nom')
        kind = data.get('kind')
        if kind is not None:
            if kind not in PrinterKind.values:
                raise PrinterError('kind : b1, tspl ou zpl attendu')
            if printer.kind != kind:
                printer.kind = kind
                changed.append('modèle')
        values = data.get('settings')
        if values is not None:
            if not isinstance(values, dict):
                raise PrinterError('settings : objet attendu')
            stored = dict(printer.settings) if isinstance(printer.settings, dict) else {}
            for key, value in values.items():
                clean = clean_setting(str(key), value)
                if settings_of(printer).get(key) != clean:
                    changed.append(str(key))
                stored[key] = clean
            printer.settings = stored
        if changed:
            printer.settings_version += 1
            printer.save()
            journal.record(OperationKind.PRINTER, by, f'Imprimante « {printer.name} » : réglages changés '
                           f'({", ".join(changed)})', printer=printer.id)
            live.changed()
    return printer_dict(printer)


def _clean_format(label: Any) -> dict[str, Any]:
    """Format du rouleau en clair {width_mm, height_mm, support} (support : direct ou transfer)."""
    if not isinstance(label, dict):
        return {}
    result: dict[str, Any] = {}
    for key in ('width_mm', 'height_mm'):
        value = label.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 5 <= value <= 300:
            raise PrinterError(f'{key} : entre 5 et 300 mm')
        result[key] = round(float(value), 1)
    support = label.get('support', LabelSupport.DIRECT)
    if support not in LabelSupport.values:
        raise PrinterError('support : direct ou transfer')
    result['support'] = support
    return result


def set_loaded_roll(printer_id: int, data: dict[str, Any], by: str) -> dict[str, Any]:
    """Rouleau mis en place (bureau, assistant « Changer de rouleau », ou QR du rouleau scanne au telephone)
    {"label_type": nom, "label"?: {width_mm, height_mm, support}}. La machine reprend la file qui attendait ce
    rouleau."""
    name = data.get('label_type')
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 64:
        raise PrinterError('label_type : nom du type d\u2019étiquette attendu')
    label = _clean_format(data.get('label')) if data.get('label') is not None else {}
    with transaction.atomic():
        printer = Printer.objects.select_for_update().filter(id=printer_id).first()
        if printer is None:
            raise PrinterError('Imprimante introuvable', 404)
        printer.loaded_label_type = name.strip()
        printer.loaded_label = label
        printer.loaded_at = timezone.now()
        printer.loaded_by = by[:64]
        printer.settings_version += 1
        printer.save()
        journal.record(OperationKind.PRINTER, by, f'Imprimante « {printer.name} » : rouleau « {printer.loaded_label_type} »'
                       ' mis en place', printer=printer.id)
        live.changed()
    return printer_dict(printer)


def request_command(printer_id: int, action: Any, by: str) -> dict[str, Any]:
    """Operation de maintenance demandee depuis le bureau, faite par la machine a son prochain passage."""
    if action not in PrinterCommandAction.values:
        raise PrinterError('Opération inconnue')
    with transaction.atomic():
        printer = get_printer(printer_id)
        command = PrinterCommand.objects.create(printer=printer, action=action, by=by[:64])
        live.changed()
    return command_dict(command)


def delete(printer_id: int, by: str) -> None:
    """Bureau (admins) : oublie une imprimante (machine remplacee). Elle revient si la machine s'annonce encore."""
    with transaction.atomic():
        printer = get_printer(printer_id)
        name = printer.name
        printer.delete()
        journal.record(OperationKind.PRINTER, by, f'Imprimante « {name} » retirée')


def paused_tasks() -> list[tuple[Printer, str]]:
    """Taches de la TECH : imprimante arretee depuis plus de PAUSE_TASK_MINUTES (mauvais rouleau, plus
    d'etiquettes, tete ouverte...), avec la raison en clair."""
    now = timezone.now()
    result = []
    for printer in Printer.objects.filter(paused_since__isnull=False).order_by('paused_since'):
        due = printer.paused_since + timedelta(minutes=PAUSE_TASK_MINUTES) if printer.paused_since else now
        if due > now:
            datacache.until(due)
            continue
        state = printer.state if isinstance(printer.state, dict) else {}
        if state.get('needed_label_type'):
            reason = f'chargez le rouleau « {state["needed_label_type"]} »'
        else:
            reason = state.get('printer_state') or state.get('error') or 'file arrêtée'
        result.append((printer, f'Imprimante « {printer.name} » en pause : {reason}'))
    return result
