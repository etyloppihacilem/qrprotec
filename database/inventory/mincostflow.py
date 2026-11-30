# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          mincostflow.py
#       -\-    _|__
#        |\___/  . \        Created on 30 Nov. 2026 at 12:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Flot maximum a cout minimum (chemins augmentants les plus courts), pour les echanges suggeres des previsions.

Petit et sans dependance : quelques centaines de noeuds et d'arcs par type d'item. Les couts peuvent etre negatifs
(une recompense) tant que le graphe de depart n'a pas de cycle negatif.
"""

from __future__ import annotations

import heapq
from collections import deque

INFINITE = 1 << 60


class MinCostFlow:
    def __init__(self) -> None:
        self.edges: list[list[int]] = []  # noeud -> arcs sortants (indices)
        self.target: list[int] = []
        self.capacity: list[int] = []
        self.cost: list[int] = []

    def node(self) -> int:
        self.edges.append([])
        return len(self.edges) - 1

    def edge(self, start: int, end: int, capacity: int, cost: int) -> int:
        """Arc start -> end ; retourne son indice (son arc inverse est l'indice suivant)."""
        index = len(self.target)
        for source, target, room, price in ((start, end, capacity, cost), (end, start, 0, -cost)):
            self.edges[source].append(len(self.target))
            self.target.append(target)
            self.capacity.append(room)
            self.cost.append(price)
        return index

    def flow(self, edge: int) -> int:
        """Flot passe par l'arc `edge`."""
        return self.capacity[edge ^ 1]

    def flows(self) -> list[int]:
        """Flot de chaque arc (0 pour les arcs inverses), a decrementer pour suivre les chemins."""
        return [self.capacity[edge ^ 1] if edge % 2 == 0 else 0 for edge in range(len(self.target))]

    def forward(self, node: int) -> list[int]:
        """Arcs sortants de `node` crees par edge() (sans les arcs inverses)."""
        return [edge for edge in self.edges[node] if edge % 2 == 0]

    def run(self, source: int, sink: int) -> tuple[int, int]:
        """Flot maximum de cout minimum de `source` a `sink` : (flot, cout).

        Primal-dual : des potentiels rendent les couts reduits positifs (Bellman-Ford une fois, Dijkstra ensuite),
        puis on augmente le long de tous les chemins de cout reduit nul avant de recalculer les distances."""
        count = len(self.edges)
        potential = self._bellman_ford(source)
        total_flow = total_cost = 0
        while True:
            distance = self._dijkstra(source, potential)
            if distance[sink] == INFINITE:
                return total_flow, total_cost
            for node in range(count):
                if distance[node] < INFINITE:
                    potential[node] += distance[node]
            pushed, cost = self._blocking_flow(source, sink, potential)
            total_flow += pushed
            total_cost += cost

    def _bellman_ford(self, source: int) -> list[int]:
        """Distances depuis `source` avec des couts negatifs (file, SPFA) ; 0 pour les noeuds hors d'atteinte."""
        distance = [INFINITE] * len(self.edges)
        queued = [False] * len(self.edges)
        distance[source] = 0
        queue = deque([source])
        while queue:
            node = queue.popleft()
            queued[node] = False
            for edge in self.edges[node]:
                if self.capacity[edge] <= 0:
                    continue
                target = self.target[edge]
                value = distance[node] + self.cost[edge]
                if value < distance[target]:
                    distance[target] = value
                    if not queued[target]:
                        queued[target] = True
                        queue.append(target)
        return [0 if value == INFINITE else value for value in distance]

    def _dijkstra(self, source: int, potential: list[int]) -> list[int]:
        """Distances en couts reduits (positifs grace aux potentiels)."""
        distance = [INFINITE] * len(self.edges)
        distance[source] = 0
        heap = [(0, source)]
        while heap:
            value, node = heapq.heappop(heap)
            if value > distance[node]:
                continue
            for edge in self.edges[node]:
                if self.capacity[edge] <= 0:
                    continue
                target = self.target[edge]
                reached = value + self.cost[edge] + potential[node] - potential[target]
                if reached < distance[target]:
                    distance[target] = reached
                    heapq.heappush(heap, (reached, target))
        return distance

    def _blocking_flow(self, source: int, sink: int, potential: list[int]) -> tuple[int, int]:
        """Augmente le long des arcs de cout reduit nul (Dinic : niveaux, puis chemins avec un pointeur par noeud)."""
        count = len(self.edges)
        edges, target, capacity, cost = self.edges, self.target, self.capacity, self.cost
        # arcs admissibles de chaque noeud (cout reduit nul) : seule leur capacite change pendant la phase
        admissible = [[edge for edge in edges[node] if cost[edge] + potential[node] - potential[target[edge]] == 0]
                      for node in range(count)]
        total_flow = total_cost = 0
        while True:
            level = [-1] * count
            level[source] = 0
            queue = deque([source])
            while queue:
                node = queue.popleft()
                for edge in admissible[node]:
                    if level[target[edge]] < 0 and capacity[edge] > 0:
                        level[target[edge]] = level[node] + 1
                        queue.append(target[edge])
            if level[sink] < 0:
                return total_flow, total_cost
            pointer = [0] * count
            while True:
                path: list[int] = []
                node = source
                while node != sink:
                    options = admissible[node]
                    position = pointer[node]
                    while position < len(options) and (capacity[options[position]] <= 0
                                                       or level[target[options[position]]] != level[node] + 1):
                        position += 1
                    pointer[node] = position
                    if position < len(options):
                        path.append(options[position])
                        node = target[options[position]]
                        continue
                    if node == source:
                        break
                    level[node] = -1  # impasse pour cette phase
                    node = target[path.pop() ^ 1]
                    pointer[node] += 1
                if node != sink:
                    break
                push = min(capacity[edge] for edge in path)
                for edge in path:
                    capacity[edge] -= push
                    capacity[edge ^ 1] += push
                total_flow += push
                total_cost += push * sum(cost[edge] for edge in path)
