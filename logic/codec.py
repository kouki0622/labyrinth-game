from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from typing import Any

from logic.maze import (
    GRID_SIZE,
    Coord,
    MazeConfig,
    MazeLayout,
    WallEdge,
    normalize_walls,
    validate_maze,
)

CODEC_VERSION = 1


@dataclass(frozen=True)
class DecodedMaze:
    version: int
    size: int
    layout: MazeLayout


def _b64_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64_decode(text: str) -> bytes:
    cleaned = text.strip()
    padding = "=" * (-len(cleaned) % 4)
    return base64.urlsafe_b64decode((cleaned + padding).encode("ascii"))


def encode_payload(payload: dict[str, Any]) -> str:
    """任意辞書を URL-safe Base64 文字列に変換する。"""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return _b64_encode(raw)


def decode_payload(code: str) -> dict[str, Any]:
    """URL-safe Base64 文字列を辞書に復元する。"""
    try:
        raw = _b64_decode(code)
        obj = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise ValueError(f"Invalid share code: {exc}") from exc

    if not isinstance(obj, dict):
        raise ValueError("Share code payload must be a JSON object.")
    return obj


def serialize_walls(walls: set[WallEdge] | frozenset[WallEdge]) -> list[list[int]]:
    """壁集合をソート済み [r1, c1, r2, c2] の配列に変換する。"""
    ordered = sorted(walls)
    return [[a[0], a[1], b[0], b[1]] for a, b in ordered]


def deserialize_walls(raw_walls: Any, size: int = GRID_SIZE) -> list[WallEdge]:
    """配列形式の壁データを ((r1, c1), (r2, c2)) のリストに変換する。"""
    if not isinstance(raw_walls, list):
        raise ValueError("Walls field must be a list.")

    parsed: list[WallEdge] = []
    for item in raw_walls:
        if not (isinstance(item, list) and len(item) == 4):
            raise ValueError(f"Invalid wall entry: {item}")
        if not all(isinstance(x, int) and not isinstance(x, bool) for x in item):
            raise ValueError(f"Wall coordinates must be integers: {item}")
        r1, c1, r2, c2 = item
        parsed.append(((r1, c1), (r2, c2)))
    return parsed


def encode_maze(layout: MazeLayout, size: int = GRID_SIZE) -> str:
    """スタート・ゴール・壁を含む迷路レイアウトを共有コード化する。"""
    payload = {
        "v": CODEC_VERSION,
        "type": "maze",
        "size": size,
        "start": [layout.start[0], layout.start[1]],
        "goal": [layout.goal[0], layout.goal[1]],
        "walls": serialize_walls(layout.walls),
    }
    return encode_payload(payload)


def decode_maze(
    code: str,
    config: MazeConfig = MazeConfig(),
    *,
    strict_validate: bool = True,
) -> DecodedMaze:
    """共有コードから迷路を復元し、必要に応じて壁20個＋BFS到達性を検証する。"""
    payload = decode_payload(code)

    version = payload.get("v")
    if version != CODEC_VERSION:
        raise ValueError(f"Unsupported codec version: {version}")
    if payload.get("type") != "maze":
        raise ValueError(f"Unexpected payload type: {payload.get('type')}")

    size = payload.get("size", config.size)
    if not isinstance(size, int) or isinstance(size, bool) or size != config.size:
        raise ValueError(f"Unsupported grid size: {size}")

    start_raw = payload.get("start")
    goal_raw = payload.get("goal")
    if not (
        isinstance(start_raw, list)
        and len(start_raw) == 2
        and isinstance(goal_raw, list)
        and len(goal_raw) == 2
        and all(isinstance(x, int) and not isinstance(x, bool) for x in start_raw + goal_raw)
    ):
        raise ValueError("Invalid start or goal coordinates.")

    start: Coord = (start_raw[0], start_raw[1])
    goal: Coord = (goal_raw[0], goal_raw[1])
    raw_walls = deserialize_walls(payload.get("walls"), size=size)

    if strict_validate:
        ok, errors, layout = validate_maze(start, goal, raw_walls, config)
        if not ok or layout is None:
            raise ValueError("Maze validation failed: " + "; ".join(errors))
    else:
        layout = MazeLayout(
            start=start,
            goal=goal,
            walls=normalize_walls(raw_walls, size=size),
        )

    return DecodedMaze(version=version, size=size, layout=layout)
