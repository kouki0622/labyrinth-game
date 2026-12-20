(() => {
  const E = window.LabyrinthEngine;

  const state = {
    role: null, // "A" | "B" | "C" | "D"
    setupMode: "start", // "start" | "goal" | "wall"
    myMaze: {
      start: [0, 0],
      goal: [5, 5],
      wallSet: new Set(),
    },
    validatedMazeCode: "",
    oppMaze: null, // 自分が探索する相手の迷路
    pos: [0, 0],
    knownWalls: new Set(),
    turn: 0,
    status: "ongoing",
    selectedDir: "R",
    obsMazeA: null,
    obsMazeB: null,
    obsPosA: [0, 0],
    obsPosB: [0, 0],
  };

  const $ = (id) => document.getElementById(id);

  function showScreen(id) {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    $(id).classList.add("active");
  }

  function wallClassesForCell(r, c, wallSet) {
    const cls = [];
    if (r > 0 && wallSet.has(E.normalizeWall([r, c], [r - 1, c]))) cls.push("wall-top");
    if (r < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r + 1, c]))) cls.push("wall-bottom");
    if (c > 0 && wallSet.has(E.normalizeWall([r, c], [r, c - 1]))) cls.push("wall-left");
    if (c < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r, c + 1]))) cls.push("wall-right");
    return cls;
  }

  function renderSetupBoard() {
    const board = $("setup-board");
    board.innerHTML = "";
    const { start, goal, wallSet } = state.myMaze;

    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cell";
        if (start[0] === r && start[1] === c) btn.classList.add("start");
        if (goal[0] === r && goal[1] === c) btn.classList.add("goal");
        wallClassesForCell(r, c, wallSet).forEach((k) => btn.classList.add(k));

        if (start[0] === r && start[1] === c) btn.textContent = "S";
        else if (goal[0] === r && goal[1] === c) btn.textContent = "G";

        btn.addEventListener("click", (ev) => onSetupCellClick(ev, r, c));
        board.appendChild(btn);
      }
    }

    $("wall-count").textContent = `壁: ${wallSet.size} / ${E.REQUIRED_WALLS}`;
  }

  function onSetupCellClick(ev, r, c) {
    if (state.setupMode === "start") {
      state.myMaze.start = [r, c];
    } else if (state.setupMode === "goal") {
      state.myMaze.goal = [r, c];
    } else {
      const rect = ev.currentTarget.getBoundingClientRect();
      const dx = ev.clientX - (rect.left + rect.width / 2);
      const dy = ev.clientY - (rect.top + rect.height / 2);
      let target = null;
      if (Math.abs(dx) > Math.abs(dy)) {
        target = dx > 0 ? [r, c + 1] : [r, c - 1];
      } else {
        target = dy > 0 ? [r + 1, c] : [r - 1, c];
      }
      if (!target || target[0] < 0 || target[0] >= E.GRID_SIZE || target[1] < 0 || target[1] >= E.GRID_SIZE) {
        return;
      }
      const key = E.normalizeWall([r, c], target);
      if (state.myMaze.wallSet.has(key)) {
        state.myMaze.wallSet.delete(key);
      } else if (state.myMaze.wallSet.size < E.REQUIRED_WALLS) {
        state.myMaze.wallSet.add(key);
      }
    }
    state.validatedMazeCode = "";
    $("btn-to-play").disabled = true;
    $("bfs-status").textContent = "BFS: 未検証";
    renderSetupBoard();
  }

  function renderPlayBoard() {
    const board = $("play-board");
    board.innerHTML = "";
    const isObserver = state.role === "C" || state.role === "D";

    const wallsToShow = isObserver
      ? new Set([
          ...(state.obsMazeA ? state.obsMazeA.wallSet : []),
          ...(state.obsMazeB ? state.obsMazeB.wallSet : []),
        ])
      : state.knownWalls;

    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const cell = document.createElement("div");
        cell.className = "cell";
        wallClassesForCell(r, c, wallsToShow).forEach((k) => cell.classList.add(k));

        if (!isObserver && state.oppMaze) {
          if (state.oppMaze.goal[0] === r && state.oppMaze.goal[1] === c) {
            cell.classList.add("goal");
            cell.textContent = "G";
          }
          if (state.pos[0] === r && state.pos[1] === c) {
            const token = document.createElement("div");
            token.className = "token";
            token.textContent = state.role;
            cell.appendChild(token);
          }
        } else if (isObserver) {
          const labels = [];
          if (state.obsPosA && state.obsPosA[0] === r && state.obsPosA[1] === c) labels.push("A");
          if (state.obsPosB && state.obsPosB[0] === r && state.obsPosB[1] === c) labels.push("B");
          if (labels.length > 0) cell.textContent = labels.join("/");
        }
        board.appendChild(cell);
      }
    }

    $("play-header").textContent = `役割 ${state.role} / ターン ${state.turn}`;
  }

  function appendLog(msg) {
    const el = $("play-log");
    el.textContent = `${msg}\n` + el.textContent;
  }

  // 役割選択
  document.querySelectorAll(".role-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.role = btn.dataset.role;
      if (state.role === "A" || state.role === "B") {
        $("setup-role-label").textContent = `プレイヤー ${state.role} の迷路作成`;
        renderSetupBoard();
        showScreen("screen-setup");
      } else {
        $("player-import-box").classList.add("hidden");
        $("observer-import-box").classList.remove("hidden");
        $("dpad-box").classList.add("hidden");
        renderPlayBoard();
        showScreen("screen-play");
      }
    });
  });

  // セットアップ操作
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".mode-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.setupMode = btn.dataset.mode;
    });
  });

  $("btn-clear-walls").addEventListener("click", () => {
    state.myMaze.wallSet.clear();
    state.validatedMazeCode = "";
    $("btn-to-play").disabled = true;
    renderSetupBoard();
  });

  $("btn-validate-export").addEventListener("click", () => {
    const walls = Array.from(state.myMaze.wallSet).map((k) => E.parseWallKey(k));
    const res = E.validateMaze(state.myMaze.start, state.myMaze.goal, walls);
    $("setup-errors").textContent = res.errors.join("\n");
    if (!res.ok) {
      $("bfs-status").textContent = "BFS: NG";
      $("btn-to-play").disabled = true;
      return;
    }
    $("bfs-status").textContent = "BFS: OK";
    const code = E.encodeMaze(state.myMaze);
    state.validatedMazeCode = code;
    $("my-maze-code").value = code;
    $("btn-to-play").disabled = false;
  });

  $("btn-to-play").addEventListener("click", () => {
    $("player-import-box").classList.remove("hidden");
    $("observer-import-box").classList.add("hidden");
    $("dpad-box").classList.remove("hidden");
    renderPlayBoard();
    showScreen("screen-play");
  });

  // 相手迷路取り込み
  $("btn-import-opponent").addEventListener("click", () => {
    try {
      const maze = E.decodeMaze($("opponent-maze-code").value);
      state.oppMaze = maze;
      state.pos = [...maze.start];
      state.knownWalls = new Set();
      state.turn = 0;
      state.status = "ongoing";
      $("play-status").textContent = `相手迷路を反映しました（開始: ${maze.start} / ゴール: ${maze.goal}）`;
      renderPlayBoard();
    } catch (err) {
      $("play-status").textContent = `取り込みエラー: ${err.message}`;
    }
  });

  // 観戦者反映
  $("btn-obs-load").addEventListener("click", () => {
    try {
      state.obsMazeA = E.decodeMaze($("obs-code-a").value);
      state.obsMazeB = E.decodeMaze($("obs-code-b").value);
      state.obsPosA = [...state.obsMazeA.start];
      state.obsPosB = [...state.obsMazeB.start];
      $("play-status").textContent = "観戦用迷路を反映しました。";
      renderPlayBoard();
    } catch (err) {
      $("play-status").textContent = `観戦エラー: ${err.message}`;
    }
  });

  // 十字ボタン選択
  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".dir-btn").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
      state.selectedDir = btn.dataset.dir;
    });
  });

  // 1ターン解決
  $("btn-step").addEventListener("click", () => {
    if (!state.oppMaze) {
      $("play-status").textContent = "先に相手の迷路コードを取り込んでください。";
      return;
    }
    if (state.status !== "ongoing") return;

    state.turn += 1;
    const res = E.slide(state.pos, state.oppMaze, state.selectedDir, state.knownWalls);
    state.pos = res.endPos;

    const oppMove = $("sim-opp-move").value;
    const oppGoalReached = oppMove === "GOAL_TEST_ONLY"; // 同期プロトコル接続時に置換

    if (res.reachedGoal && oppGoalReached) {
      state.status = "draw";
      $("play-status").textContent = "引き分け（同ターン到達）！";
    } else if (res.reachedGoal) {
      state.status = "win";
      $("play-status").textContent = `プレイヤー ${state.role} の勝利！`;
    } else {
      $("play-status").textContent = `現在地: (${state.pos[0]}, ${state.pos[1]}) / 既知壁: ${state.knownWalls.size}`;
    }

    appendLog(`T${state.turn}: ${state.selectedDir} -> (${state.pos[0]}, ${state.pos[1]})`);
    renderPlayBoard();
  });

  $("btn-back-title-setup").addEventListener("click", () => showScreen("screen-title"));
  $("btn-back-title-play").addEventListener("click", () => showScreen("screen-title"));
})();
