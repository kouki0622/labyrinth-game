# 上のコードを貼り付け
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Iterable, Sequence

GRID_SIZE = 6
REQUIRED_WALL_COUNT = 20

Coord = tuple[int, int]
WallEdge = tuple[Coord, Coord]

DIRECTIONS: dict[str, Coord] = {
    "U": (-1, 0),
    "D": (1, 0),
    "L": (0, -1),
    "R": (0, 1),
}


@dataclass(frozen=True)
class MazeConfig:
    size: int = GRID_SIZE
    required_walls: int = REQUIRED_WALL_COUNT


@dataclass(frozen=True)
class MazeLayout:
    start: Coord
    goal: Coord
    walls: frozenset[WallEdge]


def is_in_bounds(coord: Coord, size: int = GRID_SIZE) -> bool:
    r, c = coord
    return 0 <= r < size and 0 <= c < size


def normalize_wall(a: Coord, b: Coord, size: int = GRID_SIZE) -> WallEdge:
    """隣接2セル間の壁を順序不変のタプルに正規化する。"""
    if not (is_in_bounds(a, size) and is_in_bounds(b, size)):
        raise ValueError(f"Wall coordinate out of bounds: {a}, {b}")

    dr = abs(a[0] - b[0])
    dc = abs(a[1] - b[1])
    if dr + dc != 1:
        raise ValueError(f"Wall must connect orthogonally adjacent cells: {a}, {b}")

    return (a, b) if a < b else (b, a)


def wall_between(coord: Coord, direction: str, size: int = GRID_SIZE) -> WallEdge | None:
    """セルから指定方向へ抜ける際の壁キーを返す。盤外境界の場合は None。"""
    if direction not in DIRECTIONS:
        raise ValueError(f"Invalid direction: {direction}")

    dr, dc = DIRECTIONS[direction]
    nxt = (coord[0] + dr, coord[1] + dc)
    if not is_in_bounds(nxt, size):
        return None
    return normalize_wall(coord, nxt, size)


def normalize_walls(
    walls: Iterable[tuple[Coord, Coord]],
    size: int = GRID_SIZE,
) -> frozenset[WallEdge]:
    """壁コレクションを正規化し、重複を除いた frozenset にする。"""
    normalized: set[WallEdge] = set()
    for a, b in walls:
        normalized.add(normalize_wall(a, b, size))
    return frozenset(normalized)


def neighbors(
    coord: Coord,
    walls: frozenset[WallEdge],
    size: int = GRID_SIZE,
) -> list[tuple[str, Coord]]:
    """壁で塞がれていない隣接セルを (方向, 次座標) で返す。"""
    result: list[tuple[str, Coord]] = []
    for direction, (dr, dc) in DIRECTIONS.items():
        nxt = (coord[0] + dr, coord[1] + dc)
        if not is_in_bounds(nxt, size):
            continue
        edge = normalize_wall(coord, nxt, size)
        if edge not in walls:
            result.append((direction, nxt))
    return result


def is_reachable(
    start: Coord,
    goal: Coord,
    walls: frozenset[WallEdge],
    size: int = GRID_SIZE,
) -> bool:
    """BFSで start から goal へ到達可能か判定する。"""
    if not (is_in_bounds(start, size) and is_in_bounds(goal, size)):
        return False
    if start == goal:
        return True

    visited: set[Coord] = {start}
    queue: deque[Coord] = deque([start])

    while queue:
        current = queue.popleft()
        for _, nxt in neighbors(current, walls, size):
            if nxt == goal:
                return True
            if nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)

    return False


def validate_maze(
    start: Coord,
    goal: Coord,
    walls: Sequence[tuple[Coord, Coord]] | Iterable[tuple[Coord, Coord]],
    config: MazeConfig = MazeConfig(),
    *,
    strict_unique: bool = True,
) -> tuple[bool, list[str], MazeLayout | None]:
    """プレイヤー設定のスタート・ゴール・壁20個とBFS到達可能性を検証する。"""
    errors: list[str] = []

    if not is_in_bounds(start, config.size):
        errors.append(f"Start out of bounds: {start}")
    if not is_in_bounds(goal, config.size):
        errors.append(f"Goal out of bounds: {goal}")
    if is_in_bounds(start, config.size) and is_in_bounds(goal, config.size) and start == goal:
        errors.append("Start and goal must be different cells.")

    raw_list = list(walls)
    try:
        normalized = normalize_walls(raw_list, config.size)
    except ValueError as exc:
        errors.append(str(exc))
        return False, errors, None

    if strict_unique:
        if len(raw_list) != config.required_walls:
            errors.append(
                f"Expected {config.required_walls} walls, got {len(raw_list)}."
            )
        if len(normalized) != len(raw_list):
            errors.append("Duplicate walls detected after normalization.")
    elif len(normalized) != config.required_walls:
        errors.append(
            f"Expected {config.required_walls} unique walls, got {len(normalized)}."
        )

    if not errors and not is_reachable(start, goal, normalized, config.size):
        errors.append(f"No valid path from start {start} to goal {goal}.")

    if errors:
        return False, errors, None

    return True, [], MazeLayout(start=start, goal=goal, walls=normalized)
