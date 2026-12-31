(() => {
  const E = window.LabyrinthEngine;
  const FIXED_START = [0, 0];
  const FIXED_GOAL = [5, 5];
  const MAX_CPU_STEPS_PER_TURN = 64;

  const $ = (id) => document.getElementById(id);
  const setHidden = (id, hidden) => $(id)?.classList.toggle("hidden", hidden);
  const showScreen = (id) => {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    $(id)?.classList.add("active");
  };

  const cloneCoord = (coord) => (Array.isArray(coord) && coord.length >= 2 ? [Number(coord[0]), Number(coord[1])] : [...FIXED_START]);
  const sameCoord = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];
  const toWallSet = (walls) => (!walls ? new Set() : walls instanceof Set ? new Set(walls) : new Set(walls));

  function decodeFixedMaze(code) {
    const decoded = E.decodeMaze(code) || {};
    return {
      ...decoded,
      wallSet: toWallSet(decoded.wallSet),
      start: [...FIXED_START],
      goal: [...FIXED_GOAL],
    };
  }

  const state = {
    wallSet: new Set(),
    validatedMazeCode: "",
    bgmEnabled: false,

    status: "idle", // "idle" | "ongoing" | "win" | "lose" | "draw"
    turn: 0,
    playerTurnActive: false,
    cpuAnimating: false,
    cpuTimer: null,

    oppMaze: null,
    pos: [...FIXED_START],
    knownWalls: new Set(),
    revealOppWalls: false,
    reachedGoal: false,

    cpuMaze: null,
    cpuPos: [...FIXED_START],
    cpuKnownWalls: new Set(),
    cpuMoved: false,
  };

  function clearCpuTimer() {
    if (state.cpuTimer) {
      clearTimeout(state.cpuTimer);
      state.cpuTimer = null;
    }
    state.cpuAnimating = false;
  }

  function syncBgmButton() {
    const btn = $("btn-toggle-bgm");
    if (!btn) return;
    btn.textContent = state.bgmEnabled ? "BGM: ON" : "BGM: OFF";
    btn.classList.toggle("active-toggle", state.bgmEnabled);
  }

  async function toggleBgm() {
    const audio = $("bgm-audio");
    if (!audio) return;
    if (!state.bgmEnabled) {
      try {
        await audio.play();
        state.bgmEnabled = true;
      } catch (_) {
        state.bgmEnabled = false;
      }
    } else {
      audio.pause();
      state.bgmEnabled = false;
    }
    syncBgmButton();
  }

  function syncEndUi() {
    const isFinished = state.status === "win" || state.status === "lose" || state.status === "draw";
    setHidden("match-end-panel", !isFinished);
    if (isFinished && $("match-end-message")) {
      $("match-end-message").textContent =
        state.status === "win"
          ? "ゴール到達！あなたの勝利です。"
          : state.status === "draw"
            ? "引き分けです。"
            : "CPUの勝利です。";
    }
  }

  function resetMatchState(keepMaze = true) {
    clearCpuTimer();
    Object.assign(state, {
      status: "idle",
      turn: 0,
      playerTurnActive: false,
      oppMaze: null,
      pos: [...FIXED_START],
      knownWalls: new Set(),
      revealOppWalls: false,
      reachedGoal: false,
      cpuMaze: null,
      cpuPos: [...FIXED_START],
      cpuKnownWalls: new Set(),
      cpuMoved: false,
    });
    if (!keepMaze) {
      state.wallSet = new Set();
      state.validatedMazeCode = "";
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証";
      if ($("setup-errors")) $("setup-errors").textContent = "";
    }
    if ($("btn-to-play")) $("btn-to-play").disabled = !state.validatedMazeCode;
    syncEndUi();
  }

  function wallClasses(r, c, wallSet) {
    const cls = [];
    if (r > 0 && wallSet.has(E.normalizeWall([r, c], [r - 1, c]))) cls.push("wall-top");
    if (r < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r + 1, c]))) cls.push("wall-bottom");
    if (c > 0 && wallSet.has(E.normalizeWall([r, c], [r, c - 1]))) cls.push("wall-left");
    if (c < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r, c + 1]))) cls.push("wall-right");
    return cls;
  }

  function renderBoard(el, { wallSet, pos, tokenText, tokenClass = "", showGoal = true }) {
    if (!el || !E) return;
    const walls = toWallSet(wallSet);
    el.innerHTML = "";
    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const cell = document.createElement("div");
        cell.className = "cell";
        wallClasses(r, c, walls).forEach((k) => cell.classList.add(k));
        if (showGoal && r === FIXED_GOAL[0] && c === FIXED_GOAL[1]) {
          cell.classList.add("goal");
          cell.textContent = "G";
        }
        if (pos && pos[0] === r && pos[1] === c) {
          const token = document.createElement("div");
          const sprite = tokenText === "YOU" || tokenText === "S" ? "token-kaba" : tokenText === "CPU" ? "token-ahiru" : "";
          token.className = `token ${tokenClass} ${sprite}`.trim();
          token.textContent = tokenText || "";
          cell.appendChild(token);
        }
        el.appendChild(cell);
      }
    }
  }

  function renderPlayBoards() {
    const gameOver = state.status === "win" || state.status === "lose" || state.status === "draw";
    const mineCard = $("card-board-mine");
    const oppCard = $("card-board-opp");
    mineCard?.classList.remove("turn-mine", "turn-opp");
    oppCard?.classList.remove("turn-mine", "turn-opp");

    const reveal = Boolean((state.revealOppWalls || gameOver) && state.oppMaze);
    renderBoard($("play-board-mine"), {
      wallSet: reveal ? state.oppMaze.wallSet : state.knownWalls,
      pos: state.oppMaze ? state.pos : [...FIXED_START],
      tokenText: "YOU",
      showGoal: true,
    });

    // CPUが攻略する盤面には、常にプレイヤーが作成した迷路（state.wallSet）を表示する
    const playerMazeWalls = state.cpuMaze?.wallSet?.size ? state.cpuMaze.wallSet : state.wallSet;
    renderBoard($("play-board-opp"), {
      wallSet: playerMazeWalls,
      pos: state.cpuMoved ? state.cpuPos : [...FIXED_START],
      tokenText: "CPU",
      tokenClass: "cpu",
      showGoal: true,
    });

    if (!gameOver && state.status === "ongoing") {
      if (state.playerTurnActive && !state.cpuAnimating) {
        mineCard?.classList.add("turn-mine");
        if ($("badge-board-mine")) $("badge-board-mine").textContent = "あなたの番";
        if ($("badge-board-opp")) $("badge-board-opp").textContent = "待機";
      } else {
        oppCard?.classList.add("turn-opp");
        if ($("badge-board-mine")) $("badge-board-mine").textContent = "待機";
        if ($("badge-board-opp")) $("badge-board-opp").textContent = "CPUの番";
      }
    } else {
      if ($("badge-board-mine")) $("badge-board-mine").textContent = "終了";
      if ($("badge-board-opp")) $("badge-board-opp").textContent = "終了";
    }

    if ($("play-header")) $("play-header").textContent = `ターン ${Math.max(1, state.turn)}`;
  }

  function renderSetupBoard() {
    const board = $("setup-board");
    if (!board || !E) return;
    board.innerHTML = "";
    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cell";
        if (r === FIXED_START[0] && c === FIXED_START[1]) {
          btn.classList.add("start");
          const token = document.createElement("div");
          token.className = "token token-kaba";
          token.textContent = "S";
          btn.appendChild(token);
        } else if (r === FIXED_GOAL[0] && c === FIXED_GOAL[1]) {
          btn.classList.add("goal");
          btn.textContent = "G";
        }
        wallClasses(r, c, state.wallSet).forEach((k) => btn.classList.add(k));
        btn.addEventListener("click", (ev) => {
          const rect = ev.currentTarget.getBoundingClientRect();
          const dx = ev.clientX - (rect.left + rect.width / 2);
          const dy = ev.clientY - (rect.top + rect.height / 2);
          const target = Math.abs(dx) > Math.abs(dy) ? [r, c + (dx > 0 ? 1 : -1)] : [r + (dy > 0 ? 1 : -1), c];
          if (target[0] < 0 || target[0] >= E.GRID_SIZE || target[1] < 0 || target[1] >= E.GRID_SIZE) return;
          const key = E.normalizeWall([r, c], target);
          if (state.wallSet.has(key)) state.wallSet.delete(key);
          else if (state.wallSet.size < E.REQUIRED_WALLS) state.wallSet.add(key);
          state.validatedMazeCode = "";
          if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証（変更あり）";
          renderSetupBoard();
        });
        board.appendChild(btn);
      }
    }
    if ($("wall-count")) $("wall-count").textContent = `壁: ${state.wallSet.size} / ${E.REQUIRED_WALLS}`;
    if ($("btn-to-play")) $("btn-to-play").disabled = !state.validatedMazeCode;
  }

  function finishCpuTurnToPlayer() {
    clearCpuTimer();
    state.turn += 1;
    state.playerTurnActive = true;
    if ($("play-status")) $("play-status").textContent = `ターン ${state.turn}：あなたの番です。`;
    renderPlayBoards();
  }

  function runCpuUntilWall() {
    clearCpuTimer();
    state.cpuAnimating = true;
    state.playerTurnActive = false;
    if ($("play-status")) $("play-status").textContent = "壁に衝突！CPUが壁にぶつかるまで進みます...";
    renderPlayBoards();

    let steps = 0;
    let lastDir = null;
    const dirs = ["U", "D", "L", "R"];

    const tick = () => {
      if (state.status !== "ongoing") return clearCpuTimer();
      if (steps >= MAX_CPU_STEPS_PER_TURN) return finishCpuTurnToPlayer();

      const candidates = dirs
        .map((dir) => ({ dir, step: E.stepOneCell(state.cpuPos, state.cpuMaze, dir, state.cpuKnownWalls) }))
        .filter((x) => !x.step.hitBoundary);

      const preferred = lastDir ? candidates.filter((x) => x.dir === lastDir) : [];
      const pool = preferred.length ? preferred : candidates;
      if (!pool.length) return finishCpuTurnToPlayer();

      const pick = pool[Math.floor(Math.random() * pool.length)];
      lastDir = pick.dir;

      if (pick.step.hitWall) {
        return finishCpuTurnToPlayer();
      }

      state.cpuPos = cloneCoord(pick.step.nextPos);
      state.cpuMoved = true;
      steps += 1;
      renderPlayBoards();

      if (pick.step.reachedGoal || sameCoord(state.cpuPos, FIXED_GOAL)) {
        clearCpuTimer();
        state.status = state.reachedGoal ? "draw" : "lose";
        state.revealOppWalls = true;
        syncEndUi();
        if ($("play-status")) $("play-status").textContent = state.reachedGoal ? "引き分け！" : "CPUの勝利！";
        return renderPlayBoards();
      }

      state.cpuTimer = setTimeout(tick, 180);
    };

    state.cpuTimer = setTimeout(tick, 180);
  }

  function startMatch() {
    if (!state.validatedMazeCode) return;
    clearCpuTimer();
    const cpuMaze = E.generateRandomMaze(E.GRID_SIZE, E.REQUIRED_WALLS, [...FIXED_START], [...FIXED_GOAL]);
    const encodedOpp = E.encodeMaze({ ...cpuMaze, start: [...FIXED_START], goal: [...FIXED_GOAL] });
    const decodedPlayerMaze = decodeFixedMaze(state.validatedMazeCode);
    if (!decodedPlayerMaze.wallSet.size && state.wallSet.size) {
      decodedPlayerMaze.wallSet = new Set(state.wallSet);
    }

    Object.assign(state, {
      oppMaze: decodeFixedMaze(encodedOpp),
      pos: [...FIXED_START],
      knownWalls: new Set(),
      revealOppWalls: false,
      reachedGoal: false,
      cpuMaze: decodedPlayerMaze,
      cpuPos: [...FIXED_START],
      cpuKnownWalls: new Set(),
      cpuMoved: false,
      turn: 1,
      playerTurnActive: true,
      status: "ongoing",
    });
    syncEndUi();
    if ($("play-status")) $("play-status").textContent = "ターン 1：あなたの番です。";
    renderPlayBoards();
    showScreen("screen-play");
  }

  const onClick = (id, fn) => $(id)?.addEventListener("click", fn);

  onClick("btn-toggle-bgm", toggleBgm);
  onClick("btn-to-setup", () => {
    renderSetupBoard();
    showScreen("screen-setup");
  });
  onClick("btn-back-title-setup", () => {
    clearCpuTimer();
    showScreen("screen-title");
  });
  onClick("btn-back-title-play", () => {
    resetMatchState(true);
    showScreen("screen-title");
  });
  onClick("btn-end-return-title", () => {
    resetMatchState(true);
    showScreen("screen-title");
  });
  onClick("btn-go-setup-play", () => {
    resetMatchState(true);
    renderSetupBoard();
    showScreen("screen-setup");
  });
  onClick("btn-rematch", () => {
    resetMatchState(true);
    renderSetupBoard();
    showScreen("screen-setup");
  });

  onClick("btn-random-maze", () => {
    const gen = E.generateRandomMaze(E.GRID_SIZE, E.REQUIRED_WALLS, [...FIXED_START], [...FIXED_GOAL]);
    state.wallSet = toWallSet(gen.wallSet);
    state.validatedMazeCode = "";
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証（ランダム配置）";
    renderSetupBoard();
  });

  onClick("btn-clear-walls", () => {
    state.wallSet.clear();
    state.validatedMazeCode = "";
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証（壁クリア）";
    renderSetupBoard();
  });

  onClick("btn-validate-export", () => {
    const walls = Array.from(state.wallSet).map((k) => E.parseWallKey(k));
    const res = E.validateMaze([...FIXED_START], [...FIXED_GOAL], walls);
    if ($("setup-errors")) $("setup-errors").textContent = res.errors.join("\n");
    if (!res.ok) {
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: NG";
      return;
    }
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: OK";
    state.validatedMazeCode = E.encodeMaze({ start: [...FIXED_START], goal: [...FIXED_GOAL], wallSet: new Set(state.wallSet) });
    if ($("btn-to-play")) $("btn-to-play").disabled = false;
  });

  onClick("btn-to-play", startMatch);

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.status !== "ongoing" || !state.playerTurnActive || state.cpuAnimating || !state.oppMaze) return;
      const step = E.stepOneCell(state.pos, state.oppMaze, btn.dataset.dir, state.knownWalls);
      if (step.hitBoundary) return;

      if (step.hitWall) {
        runCpuUntilWall();
        return;
      }

      state.pos = cloneCoord(step.nextPos);
      if (step.reachedGoal || sameCoord(state.pos, FIXED_GOAL)) {
        state.reachedGoal = true;
        state.status = "win";
        state.revealOppWalls = true;
        clearCpuTimer();
        syncEndUi();
        if ($("play-status")) $("play-status").textContent = "ゴール到達！あなたの勝利です。";
      }
      renderPlayBoards();
    });
  });

  syncBgmButton();
  syncEndUi();
  renderSetupBoard();
})();
