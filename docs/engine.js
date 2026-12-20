(() => {
  const GRID_SIZE = 6;
  const REQUIRED_WALLS = 20;
  const CODEC_VERSION = 1;

  const DIRS = {
    U: [-1, 0],
    D: [1, 0],
    L: [0, -1],
    R: [0, 1],
  };

  function inBounds(coord, size = GRID_SIZE) {
    const [r, c] = coord;
    return r >= 0 && r < size && c >= 0 && c < size;
  }

  function normalizeWall(a, b, size = GRID_SIZE) {
    if (!inBounds(a, size) || !inBounds(b, size)) {
      throw new Error("壁座標が盤面外です");
    }
    const dist = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
    if (dist !== 1) {
      throw new Error("壁は隣接セル間のみ指定できます");
    }
    const first = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? a : b;
    const second = first === a ? b : a;
    return `${first[0]},${first[1]}|${second[0]},${second[1]}`;
  }

  function parseWallKey(key) {
    const [p1, p2] = key.split("|");
    const [r1, c1] = p1.split(",").map(Number);
    const [r2, c2] = p2.split(",").map(Number);
    return [[r1, c1], [r2, c2]];
  }

  function isReachable(start, goal, wallSet, size = GRID_SIZE) {
    if (!inBounds(start, size) || !inBounds(goal, size)) return false;
    if (start[0] === goal[0] && start[1] === goal[1]) return true;

    const visited = new Set([`${start[0]},${start[1]}`]);
    const queue = [start];

    while (queue.length > 0) {
      const cur = queue.shift();
      for (const [dr, dc] of Object.values(DIRS)) {
        const nxt = [cur[0] + dr, cur[1] + dc];
        if (!inBounds(nxt, size)) continue;
        const key = normalizeWall(cur, nxt, size);
        if (wallSet.has(key)) continue;
        if (nxt[0] === goal[0] && nxt[1] === goal[1]) return true;
        const nKey = `${nxt[0]},${nxt[1]}`;
        if (!visited.has(nKey)) {
          visited.add(nKey);
          queue.push(nxt);
        }
      }
    }
    return false;
  }

  function validateMaze(start, goal, wallList, size = GRID_SIZE, requiredWalls = REQUIRED_WALLS) {
    const errors = [];
    if (!inBounds(start, size)) errors.push("スタートが盤面外です。");
    if (!inBounds(goal, size)) errors.push("ゴールが盤面外です。");
    if (inBounds(start, size) && inBounds(goal, size) && start[0] === goal[0] && start[1] === goal[1]) {
      errors.push("スタートとゴールは別マスにしてください。");
    }

    const wallSet = new Set();
    for (const pair of wallList) {
      wallSet.add(normalizeWall(pair[0], pair[1], size));
    }

    if (wallList.length !== requiredWalls) {
      errors.push(`壁は ${requiredWalls} 個必要です（現在 ${wallList.length} 個）。`);
    }
    if (wallSet.size !== wallList.length) {
      errors.push("重複した壁が含まれています。");
    }
    if (errors.length === 0 && !isReachable(start, goal, wallSet, size)) {
      errors.push("スタートからゴールへ到達できる経路がありません（BFS失敗）。");
    }

    return { ok: errors.length === 0, errors, wallSet };
  }

  function encodeMaze(maze) {
    const walls = Array.from(maze.wallSet)
      .sort()
      .map((k) => {
        const [[r1, c1], [r2, c2]] = parseWallKey(k);
        return [r1, c1, r2, c2];
      });
    const payload = {
      v: CODEC_VERSION,
      type: "maze",
      size: GRID_SIZE,
      start: maze.start,
      goal: maze.goal,
      walls,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    let bin = "";
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeMaze(code) {
    const padded = code.trim().replace(/-/g, "+").replace(/_/g, "/");
    const norm = padded + "=".repeat((4 - (padded.length % 4)) % 4);
    const bin = atob(norm);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const obj = JSON.parse(new TextDecoder().decode(bytes));

    if (obj.v !== CODEC_VERSION || obj.type !== "maze" || obj.size !== GRID_SIZE) {
      throw new Error("非対応の迷路コードです。");
    }
    const wallPairs = obj.walls.map(([r1, c1, r2, c2]) => [[r1, c1], [r2, c2]]);
    const res = validateMaze(obj.start, obj.goal, wallPairs);
    if (!res.ok) throw new Error(res.errors.join(" / "));
    return { start: obj.start, goal: obj.goal, wallSet: res.wallSet };
  }

  function slide(pos, maze, dir, knownWalls, size = GRID_SIZE) {
    const [dr, dc] = DIRS[dir];
    let cur = [...pos];
    const path = [[...cur]];
    let reachedGoal = cur[0] === maze.goal[0] && cur[1] === maze.goal[1];

    while (!reachedGoal) {
      const nxt = [cur[0] + dr, cur[1] + dc];
      if (!inBounds(nxt, size)) break;
      const edge = normalizeWall(cur, nxt, size);
      if (maze.wallSet.has(edge)) {
        knownWalls.add(edge);
        break;
      }
      cur = nxt;
      path.push([...cur]);
      if (cur[0] === maze.goal[0] && cur[1] === maze.goal[1]) {
        reachedGoal = true;
        break;
      }
    }
    return { endPos: cur, path, reachedGoal };
  }

  window.LabyrinthEngine = {
    GRID_SIZE,
    REQUIRED_WALLS,
    normalizeWall,
    parseWallKey,
    validateMaze,
    encodeMaze,
    decodeMaze,
    slide,
  };
})();
