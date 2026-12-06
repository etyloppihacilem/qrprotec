"""Rappels du TECH (Hippolyte, 2026-12-05) : choses a faire ajoutees a la main dans la Gestion de la TECH, comme le
controle annuel des extincteurs. Un rappel sans date est une tache tout de suite ; un rappel date est un evenement
« À venir » puis une tache dans les WINDOW_DAYS jours qui precedent son echeance (comme les revisions). Un rappel qui
revient (`every_months`) repart de son echeance une fois fait."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from django.utils import timezone

from .journal import plural
from .models import TechTodo, add_months

WINDOW_DAYS = 30  # rappel date : une tache dans les 30 jours avant l'echeance
TITLE_MAX = 120
DETAIL_MAX = 2000
EVERY_MAX = 120  # 10 ans


def _day(value: date | datetime) -> str:
    if isinstance(value, datetime):
        value = timezone.localtime(value).date()
    return value.strftime('%d/%m/%Y')


def every_text(months: int) -> str:
    """« tous les ans », « tous les 6 mois », « tous les mois » (vide : une seule fois)."""
    if not months:
        return ''
    if months % 12 == 0:
        years = months // 12
        return 'tous les ans' if years == 1 else f'tous les {years} ans'
    return 'tous les mois' if months == 1 else f'tous les {months} mois'


def open_todos() -> list[TechTodo]:
    return list(TechTodo.objects.filter(done__isnull=True))


def todo_dict(todo: TechTodo, today: date | None = None) -> dict[str, Any]:
    today = today or timezone.localdate()
    return {'id': todo.id, 'title': todo.title, 'detail': todo.detail,
            'due': todo.due.isoformat() if todo.due else None, 'every_months': todo.every_months,
            'every': every_text(todo.every_months), 'late': bool(todo.due and todo.due < today),
            'last_done': timezone.localtime(todo.last_done).isoformat(timespec='seconds') if todo.last_done else None}


def describe(todo: TechTodo) -> str:
    """Detail d'une tache ou d'un evenement de rappel : la note du TECH, la periodicite et la derniere fois."""
    parts = []
    detail = todo.detail.strip()
    if detail:
        # la note du TECH finit par un point, sinon elle se colle a « À refaire … » (Hippolyte, 2026-12-06)
        parts.append(detail if detail[-1] in '.!?…' else detail + '.')
    every = every_text(todo.every_months)
    if every:
        parts.append(f'À refaire {every}.')
    if todo.last_done:
        parts.append(f'Dernière fois le {_day(todo.last_done)}.')
    return ' '.join(parts)


def due_tasks(today: date) -> list[tuple[TechTodo, int | None]]:
    """Rappels a faire maintenant : sans date, ou echeance dans les WINDOW_DAYS jours (retard compris), avec les jours
    qui restent (None : pas de date)."""
    result: list[tuple[TechTodo, int | None]] = []
    for todo in open_todos():
        if todo.due is None:
            result.append((todo, None))
        elif (todo.due - today).days <= WINDOW_DAYS:
            result.append((todo, (todo.due - today).days))
    return result


def when_text(days: int | None, due: date | None) -> str:
    if days is None or due is None:
        return ''
    if days < 0:
        return f"en retard de {plural(-days, 'jour')} (échéance le {_day(due)})"
    return f"à faire avant le {_day(due)}"


def parse(data: dict[str, Any]) -> dict[str, Any]:
    """Champs d'un rappel envoyes par un front : {title, detail, due (AAAA-MM-JJ ou vide), every_months}."""
    title = str(data.get('title') or '').strip()[:TITLE_MAX]
    if not title:
        raise ValueError('Écrivez ce qu\'il y a à faire.')
    detail = str(data.get('detail') or '').strip()[:DETAIL_MAX]
    raw_due = str(data.get('due') or '').strip()
    try:
        due = date.fromisoformat(raw_due) if raw_due else None
    except ValueError:
        raise ValueError('Date du rappel invalide.') from None
    try:
        every = int(data.get('every_months') or 0)
    except (TypeError, ValueError):
        raise ValueError('Périodicité invalide.') from None
    if not 0 <= every <= EVERY_MAX:
        raise ValueError('Périodicité invalide.')
    if every and due is None:
        raise ValueError('Un rappel qui revient a besoin d\'une date : la prochaine fois.')
    return {'title': title, 'detail': detail, 'due': due, 'every_months': every}


def mark_done(todo: TechTodo, identity: str) -> None:
    """« Fait » : un rappel qui revient repart de son echeance (jamais dans le passe), sinon il est clos."""
    now = timezone.now()
    todo.last_done = now
    todo.last_done_by = identity
    if todo.every_months and todo.due:
        today = timezone.localdate()
        due = add_months(todo.due, todo.every_months)
        while due <= today:
            due = add_months(due, todo.every_months)
        todo.due = due
    else:
        todo.done = now
    todo.save()
