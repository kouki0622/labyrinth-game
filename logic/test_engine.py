from __future__ import annotations

import unittest

from logic.codec import decode_maze, encode_maze
from logic.engine import GameEngine
from logic.maze import MazeLayout, normalize_walls, validate_maze


def sample_20_walls():
    # 6x6 盤面上の重複なし 20 本の壁（(0,0) -> (5,5) は到達可能）
    return [
        ((0, 1), (0, 2)), ((1, 1), (1, 2)), ((2, 1), (2, 2)), ((3, 1), (3, 2)), ((4, 1), (4, 2)),
        ((0, 3), (0, 4)), ((1, 3), (1, 4)), ((2, 3), (2, 4)), ((3, 3), (3, 4)), ((4, 3), (4, 4)),
        ((1, 0), (2, 0)), ((1, 2), (2, 2)), ((1, 4), (2, 4)), ((3, 0), (4, 0)), ((3, 2), (4, 2)),
        ((3, 4), (4, 4)), ((5, 0), (5, 1)), ((5, 2), (5, 3)), ((0, 5), (1, 5)), ((2, 5), (3, 5)),
    ]


class LabyrinthTests(unittest.TestCase):
    def test_validate_maze_accepts_custom_start_goal_and_20_walls(self) -> None:
        walls = sample_20_walls()
        ok, errors, layout = validate_maze((0, 0), (5, 5), walls)
        self.assertTrue(ok, errors)
        self.assertIsNotNone(layout)
        assert layout is not None
        self.assertEqual(layout.start, (0, 0))
        self.assertEqual(layout.goal, (5, 5))
        self.assertEqual(len(layout.walls), 20)

    def test_validate_maze_rejects_duplicate_walls_and_wrong_count(self) -> None:
        walls = sample_20_walls()
        walls[-1] = walls[0]  # 重複を作ってユニーク数を 19 にする
        ok, errors, layout = validate_maze((0, 0), (5, 5), walls)
        self.assertFalse(ok)
        self.assertIsNone(layout)
        self.assertTrue(any("Duplicate" in e for e in errors))

    def test_validate_maze_rejects_unreachable_goal(self) -> None:
        walls_20 = [
            ((0, 0), (0, 1)),
            ((0, 0), (1, 0)),
        ] + [((r, 2), (r, 3)) for r in range(6)] + [
            ((2, c), (3, c)) for c in range(6)
        ]
        # 2 + 6 + 6 = 14本なので、重複しない6本を追加して20本にする
        walls_20 += [
            ((0, 4), (0, 5)),
            ((1, 4), (1, 5)),
            ((4, 4), (4, 5)),
            ((5, 4), (5, 5)),
            ((4, 0), (5, 0)),
            ((4, 1), (5, 1)),
        ]
        self.assertEqual(len(set(walls_20)), 20)

        ok, errors, _ = validate_maze((0, 0), (5, 5), walls_20)
        self.assertFalse(ok)
        self.assertTrue(any("No valid path" in e for e in errors))


    def test_slide_reveals_only_hit_wall_and_stops_at_goal(self) -> None:
        walls = normalize_walls([((0, 2), (0, 3))])
        # テスト用に直接 MazeLayout を構築（滑走・既知壁の単体確認）
        maze_a = MazeLayout(start=(0, 0), goal=(0, 4), walls=walls)
        maze_b = MazeLayout(start=(5, 5), goal=(5, 0), walls=frozenset())
        engine = GameEngine(maze_for_a=maze_a, maze_for_b=maze_b)

        report = engine.step("R", "L")
        # A は (0,2)-(0,3) の壁に当たって (0,2) で停止し、その壁だけ既知化される
        self.assertEqual(report.result_a.end_pos, (0, 2))
        self.assertEqual(engine.state_a.known_walls, {((0, 2), (0, 3))})
        self.assertFalse(report.result_a.reached_goal)

        # B は壁なしで (5,0) のゴールに到達して即勝利
        self.assertEqual(report.result_b.end_pos, (5, 0))
        self.assertTrue(report.result_b.reached_goal)
        self.assertEqual(report.status, "win_b")

    def test_simultaneous_goal_is_draw(self) -> None:
        maze_a = MazeLayout(start=(0, 0), goal=(0, 5), walls=frozenset())
        maze_b = MazeLayout(start=(5, 5), goal=(5, 0), walls=frozenset())
        engine = GameEngine(maze_for_a=maze_a, maze_for_b=maze_b)

        report = engine.step("R", "L")
        self.assertEqual(report.status, "draw")

    def test_codec_roundtrip(self) -> None:
        walls = normalize_walls(sample_20_walls())
        layout = MazeLayout(start=(1, 0), goal=(4, 5), walls=walls)
        code = encode_maze(layout)
        decoded = decode_maze(code)
        self.assertEqual(decoded.layout, layout)

    def test_observer_view_exposes_full_state_without_mutating_player(self) -> None:
        maze_a = MazeLayout(start=(0, 0), goal=(0, 5), walls=normalize_walls([((0, 2), (0, 3))]))
        maze_b = MazeLayout(start=(5, 5), goal=(5, 0), walls=frozenset())
        engine = GameEngine(maze_for_a=maze_a, maze_for_b=maze_b)

        view_a = engine.view_for("A")
        view_c = engine.view_for("C")
        self.assertEqual(view_a["known_walls"], [])
        self.assertEqual(len(view_c["walls_for_a"]), 1)


if __name__ == "__main__":
    unittest.main()
