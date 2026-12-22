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

  function stepOneCell(pos, maze, dir, knownWalls, size = GRID_SIZE) {
    const [dr, dc] = DIRS[dir];
    const nxt = [pos[0] + dr, pos[1] + dc];

    if (pos[0] === maze.goal[0] && pos[1] === maze.goal[1]) {
      return { nextPos: [...pos], moved: false, hitWall: false, hitBoundary: false, reachedGoal: true };
    }
    if (!inBounds(nxt, size)) {
      return { nextPos: [...pos], moved: false, hitWall: false, hitBoundary: true, reachedGoal: false };
    }
    const edge = normalizeWall(pos, nxt, size);
    if (maze.wallSet.has(edge)) {
      knownWalls.add(edge);
      return { nextPos: [...pos], moved: false, hitWall: true, hitBoundary: false, reachedGoal: false };
    }
    const reachedGoal = nxt[0] === maze.goal[0] && nxt[1] === maze.goal[1];
    return { nextPos: nxt, moved: true, hitWall: false, hitBoundary: false, reachedGoal };
  }

  function generateRandomMaze(size = GRID_SIZE, requiredWalls = REQUIRED_WALLS, start = [0, 0], goal = [size - 1, size - 1]) {
    const allEdges = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (r + 1 < size) allEdges.push([[r, c], [r + 1, c]]);
        if (c + 1 < size) allEdges.push([[r, c], [r, c + 1]]);
      }
    }

    const safeStart = start[0] === goal[0] && start[1] === goal[1] ? [0, 0] : start;
    const safeGoal =
      safeStart[0] === goal[0] && safeStart[1] === goal[1] ? [size - 1, size - 1] : goal;

    for (let attempt = 0; attempt < 500; attempt += 1) {
      const pool = [...allEdges];
      for (let i = pool.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const picked = pool.slice(0, requiredWalls);
      const res = validateMaze(safeStart, safeGoal, picked, size, requiredWalls);
      if (res.ok) {
        return { start: [...safeStart], goal: [...safeGoal], wallSet: res.wallSet };
      }
    }
    // フォールバック：空の壁集合から最小限の壁で到達可能盤面を返す
    return { start: [...safeStart], goal: [...safeGoal], wallSet: new Set() };
  }

  function runCpuTurn(pos, maze, knownWalls, maxSteps = 5, size = GRID_SIZE) {
    let cur = [...pos];
    const path = [[...cur]];
    let reachedGoal = cur[0] === maze.goal[0] && cur[1] === maze.goal[1];
    let hitStop = false;

    for (let step = 0; step < maxSteps && !reachedGoal && !hitStop; step += 1) {
      const candidates = Object.keys(DIRS).map((dir) => {
        const [dr, dc] = DIRS[dir];
        const nxt = [cur[0] + dr, cur[1] + dc];
        const blocked = !inBounds(nxt, size) || knownWalls.has(normalizeWall(cur, nxt, size));
        const dist = blocked
          ? 999
          : Math.abs(maze.goal[0] - nxt[0]) + Math.abs(maze.goal[1] - nxt[1]);
        return { dir, blocked, dist };
      });
      candidates.sort((a, b) => a.dist - b.dist + (Math.random() - 0.5) * 1.2);
      const chosen = candidates[0].dir;

      const res = stepOneCell(cur, maze, chosen, knownWalls, size);
      if (res.hitWall || res.hitBoundary) {
        hitStop = true;
        break;
      }
      cur = res.nextPos;
      path.push([...cur]);
      reachedGoal = res.reachedGoal;
    }

    return { endPos: cur, path, reachedGoal, hitStop };
  }

  window.LabyrinthEngine = {
    GRID_SIZE,
    REQUIRED_WALLS,
    normalizeWall,
    parseWallKey,
    validateMaze,
    encodeMaze,
    decodeMaze,
    stepOneCell,
    generateRandomMaze,
    runCpuTurn,
  };
})();
