from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from logic.maze import (
    DIRECTIONS,
    GRID_SIZE,
    Coord,
    MazeLayout,
    WallEdge,
    is_in_bounds,
    normalize_wall,
)

Direction = Literal["U", "D", "L", "R"]
GameStatus = Literal["ongoing", "win_a", "win_b", "draw"]


@dataclass
class PlayerState:
    position: Coord
    known_walls: set[WallEdge] = field(default_factory=set)
    reached_goal: bool = False


@dataclass
class SlideResult:
    start_pos: Coord
    end_pos: Coord
    path: list[Coord]
    hit_wall: WallEdge | None
    hit_boundary: bool
    reached_goal: bool


@dataclass
class TurnReport:
    turn: int
    status: GameStatus
    result_a: SlideResult
    result_b: SlideResult


@dataclass
class GameEngine:
    """同時ターン制・B方式滑走のゲームエンジン。

    - maze_for_a: プレイヤーBが作成した迷路（Aのゴールと壁）
    - maze_for_b: プレイヤーAが作成した迷路（Bのゴールと壁）
    """

    maze_for_a: MazeLayout
    maze_for_b: MazeLayout
    size: int = GRID_SIZE
    turn: int = 0
    status: GameStatus = "ongoing"
    state_a: PlayerState = field(init=False)
    state_b: PlayerState = field(init=False)

    def __post_init__(self) -> None:
        self.state_a = PlayerState(
            position=self.maze_for_a.start,
            reached_goal=(self.maze_for_a.start == self.maze_for_a.goal),
        )
        self.state_b = PlayerState(
            position=self.maze_for_b.start,
            reached_goal=(self.maze_for_b.start == self.maze_for_b.goal),
        )
        self._sync_initial_status()

    def _sync_initial_status(self) -> None:
        if self.state_a.reached_goal and self.state_b.reached_goal:
            self.status = "draw"
        elif self.state_a.reached_goal:
            self.status = "win_a"
        elif self.state_b.reached_goal:
            self.status = "win_b"

    def slide_player(
        self,
        state: PlayerState,
        maze: MazeLayout,
        direction: Direction,
    ) -> SlideResult:
        """B方式滑走：壁または盤外に当たるまで進み、衝突した壁のみ既知化する。"""
        if direction not in DIRECTIONS:
            raise ValueError(f"Invalid direction: {direction}")

        dr, dc = DIRECTIONS[direction]
        current = state.position
        path: list[Coord] = [current]
        hit_wall: WallEdge | None = None
        hit_boundary = False
        reached_goal = (current == maze.goal)

        if reached_goal:
            state.reached_goal = True
            return SlideResult(
                start_pos=current,
                end_pos=current,
                path=path,
                hit_wall=None,
                hit_boundary=False,
                reached_goal=True,
            )

        while True:
            nxt = (current[0] + dr, current[1] + dc)
            if not is_in_bounds(nxt, self.size):
                hit_boundary = True
                break

            edge = normalize_wall(current, nxt, self.size)
            if edge in maze.walls:
                hit_wall = edge
                state.known_walls.add(edge)
                break

            current = nxt
            path.append(current)

            if current == maze.goal:
                reached_goal = True
                break

        state.position = current
        if reached_goal:
            state.reached_goal = True

        return SlideResult(
            start_pos=path[0],
            end_pos=current,
            path=path,
            hit_wall=hit_wall,
            hit_boundary=hit_boundary,
            reached_goal=reached_goal,
        )

    def step(self, move_a: Direction, move_b: Direction) -> TurnReport:
        """AとBの入力を同時解決して1ターン進める。"""
        if self.status != "ongoing":
            raise RuntimeError(f"Game already finished with status: {self.status}")

        self.turn += 1
        res_a = self.slide_player(self.state_a, self.maze_for_a, move_a)
        res_b = self.slide_player(self.state_b, self.maze_for_b, move_b)

        if res_a.reached_goal and res_b.reached_goal:
            self.status = "draw"
        elif res_a.reached_goal:
            self.status = "win_a"
        elif res_b.reached_goal:
            self.status = "win_b"

        return TurnReport(
            turn=self.turn,
            status=self.status,
            result_a=res_a,
            result_b=res_b,
        )

    def view_for(self, role: Literal["A", "B", "C", "D"]) -> dict:
        """役割ごとの表示用スナップショットを返す。"""
        if role == "A":
            return {
                "role": "A",
                "turn": self.turn,
                "status": self.status,
                "pos": self.state_a.position,
                "goal": self.maze_for_a.goal,
                "known_walls": sorted(self.state_a.known_walls),
            }
        if role == "B":
            return {
                "role": "B",
                "turn": self.turn,
                "status": self.status,
                "pos": self.state_b.position,
                "goal": self.maze_for_b.goal,
                "known_walls": sorted(self.state_b.known_walls),
            }
        if role in ("C", "D"):
            return {
                "role": role,
                "turn": self.turn,
                "status": self.status,
                "pos_a": self.state_a.position,
                "goal_a": self.maze_for_a.goal,
                "walls_for_a": sorted(self.maze_for_a.walls),
                "pos_b": self.state_b.position,
                "goal_b": self.maze_for_b.goal,
                "walls_for_b": sorted(self.maze_for_b.walls),
            }
        raise ValueError(f"Unknown role: {role}")
