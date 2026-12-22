(() => {
  const E = window.LabyrinthEngine;
  const S = window.LabyrinthSync;

  const state = {
    gameMode: "cpu", // "cpu" | "pvp"
    role: null, // "A" | "B" | "C" | "D"
    setupMode: "start", // "start" | "goal" | "wall"
    myMaze: {
      start: [0, 0],
      goal: [5, 5],
      wallSet: new Set(),
    },
    validatedMazeCode: "",
    cpuMode: false,

    roomCode: "",
    syncClient: null,
    unsubscribeRoom: null,
    roomData: null,

    oppMaze: null,
    pos: [0, 0],
    knownWalls: new Set(),
    revealOppWalls: false,
    turnActive: false,
    reachedGoal: false,

    cpuMaze: null,
    cpuPos: [0, 0],
    cpuKnownWalls: new Set(),
    cpuReachedGoal: false,

    turn: 0,
    status: "idle",

    obsMazeA: null,
    obsMazeB: null,
    obsPosA: [0, 0],
    obsPosB: [0, 0],
    obsKnownA: new Set(),
    obsKnownB: new Set(),
    obsTurn: 0,
    obsStatus: "idle",
  };

  const $ = (id) => document.getElementById(id);

  function toWallSet(walls) {
    if (!walls) return new Set();
    if (walls instanceof Set) return walls;
    return new Set(walls);
  }

  function showScreen(id) {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    const target = $(id);
    if (target) target.classList.add("active");
  }

  function updateModeDescription() {
    const desc = $("mode-description");
    if (!desc) return;
    desc.textContent =
      state.gameMode === "cpu"
        ? "1人テスト用：A/Bでも自分の迷路を作成してからCPU戦を始められます。"
        : "2人対戦用：部屋を作って招待URLを送り、迷路と手番を同期します。";
  }

  function generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 4; i += 1) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  function getSyncClient() {
    if (state.syncClient) return state.syncClient;
    if (!S || typeof S.createFirebaseSync !== "function") return null;
    try {
      state.syncClient = S.createFirebaseSync();
      return state.syncClient;
    } catch (err) {
      const statusEl = $("room-status");
      if (statusEl) statusEl.textContent = `Firebase初期化エラー: ${err.message}`;
      return null;
    }
  }

  function updateRoomUrl(code, role) {
    try {
      const url = new URL(location.href);
      if (code) url.searchParams.set("room", code);
      if (role) url.searchParams.set("role", role);
      history.replaceState(null, "", url.toString());
    } catch (_) {
      // 無視
    }
  }

  async function connectRoom(rawCode, { createIfMissing = false } = {}) {
    const code = (rawCode || "").trim().toUpperCase();
    const statusEl = $("room-status");
    if (!code) {
      if (statusEl) statusEl.textContent = "ルームコードを入力してください。";
      return;
    }
    const client = getSyncClient();
    if (!client) {
      if (statusEl) statusEl.textContent = "オフライン/未設定（CPU戦はそのまま遊べます）";
      return;
    }

    try {
      if (state.unsubscribeRoom) {
        state.unsubscribeRoom();
        state.unsubscribeRoom = null;
      }
      if (createIfMissing) {
        await client.ensureRoom(code);
      }
      state.roomCode = code;
      if ($("room-code-input")) $("room-code-input").value = code;
      updateRoomUrl(code, state.role);
      if (statusEl) statusEl.textContent = `接続中: ${code}`;

      state.unsubscribeRoom = client.subscribe(code, (data) => {
        if (!data) return;
        state.roomData = data;
        applyRoomSnapshot(data);
      });
    } catch (err) {
      if (statusEl) statusEl.textContent = `接続エラー: ${err.message}`;
    }
  }

  function applyRoomSnapshot(data) {
    if (state.gameMode !== "pvp" || !state.role || !E) return;
    const mazes = data.mazes || {};
    const oppRole = state.role === "A" ? "B" : state.role === "B" ? "A" : null;

    if (oppRole && mazes[oppRole]) {
      try {
        const decoded = E.decodeMaze(mazes[oppRole]);
        const isNewOpp = !state.oppMaze;
        state.oppMaze = decoded;
        if (isNewOpp) {
          state.pos = [...decoded.start];
          state.knownWalls = new Set();
          state.revealOppWalls = false;
          state.reachedGoal = false;
          state.turn = data.turn || 1;
          state.turnActive = true;
          state.status = "ongoing";
          if ($("play-status")) {
            $("play-status").textContent = `相手（${oppRole}）の迷路を受信しました！`;
          }
        }
      } catch (_) {
        // 無視
      }
    }

    if (state.role === "C" || state.role === "D") {
      try {
        if (mazes.A) state.obsMazeA = E.decodeMaze(mazes.A);
        if (mazes.B) state.obsMazeB = E.decodeMaze(mazes.B);
        if (data.positions?.A) state.obsPosA = data.positions.A;
        if (data.positions?.B) state.obsPosB = data.positions.B;
        if (data.turn) state.obsTurn = data.turn;
      } catch (_) {
        // 無視
      }
    }

    renderPlayBoards();
  }

  function wallClassesForCell(r, c, wallSet) {
    if (!E) return [];
    const cls = [];
    if (r > 0 && wallSet.has(E.normalizeWall([r, c], [r - 1, c]))) cls.push("wall-top");
    if (r < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r + 1, c]))) cls.push("wall-bottom");
    if (c > 0 && wallSet.has(E.normalizeWall([r, c], [r, c - 1]))) cls.push("wall-left");
    if (c < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r, c + 1]))) cls.push("wall-right");
    return cls;
  }

  function renderBoard(boardEl, opts) {
    if (!boardEl || !E) return;
    const { wallSet, pos, goal, tokenText, tokenClass = "", showGoal = true } = opts;
    const safeWalls = toWallSet(wallSet);
    boardEl.innerHTML = "";

    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const cell = document.createElement("div");
        cell.className = "cell";
        wallClassesForCell(r, c, safeWalls).forEach((k) => cell.classList.add(k));
        if (showGoal && goal && goal[0] === r && goal[1] === c) {
          cell.classList.add("goal");
          cell.textContent = "G";
        }
        if (pos && pos[0] === r && pos[1] === c) {
          const token = document.createElement("div");
          token.className = `token ${tokenClass}`.trim();
          token.textContent = tokenText || "";
          cell.appendChild(token);
        }
        boardEl.appendChild(cell);
      }
    }
  }

  function renderSetupBoard() {
    const board = $("setup-board");
    if (!board || !E) return;
    board.innerHTML = "";
    const { start, goal, wallSet } = state.myMaze;
    const safeWalls = toWallSet(wallSet);

    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cell";
        if (start[0] === r && start[1] === c) btn.classList.add("start");
        if (goal[0] === r && goal[1] === c) btn.classList.add("goal");
        wallClassesForCell(r, c, safeWalls).forEach((k) => btn.classList.add(k));

        if (start[0] === r && start[1] === c) btn.textContent = "S";
        else if (goal[0] === r && goal[1] === c) btn.textContent = "G";

        btn.addEventListener("click", (ev) => onSetupCellClick(ev, r, c));
        board.appendChild(btn);
      }
    }

    if ($("wall-count")) {
      $("wall-count").textContent = `壁: ${safeWalls.size} / ${E.REQUIRED_WALLS}`;
    }
  }

  function onSetupCellClick(ev, r, c) {
    if (!E) return;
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
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証";
    if ($("setup-errors")) $("setup-errors").textContent = "";
    renderSetupBoard();
  }

  function renderPlayBoards() {
    const isObserver = state.role === "C" || state.role === "D";

    if (!isObserver) {
      const isGameOver = state.status === "win" || state.status === "lose" || state.status === "draw";
      const shouldReveal = Boolean((state.revealOppWalls || isGameOver) && state.oppMaze);

      if ($("title-board-mine")) {
        $("title-board-mine").textContent = shouldReveal
          ? "自分が攻略中（勝敗確定：全壁公開）"
          : "自分が攻略中（壁は衝突時のみ表示）";
      }
      if ($("title-board-opp")) {
        $("title-board-opp").textContent = "相手が攻略中（自分が作成した迷路・全壁表示）";
      }

      const mineWalls = shouldReveal ? state.oppMaze.wallSet : state.knownWalls;

      renderBoard($("play-board-mine"), {
        wallSet: mineWalls,
        pos: state.oppMaze ? state.pos : null,
        goal: state.oppMaze ? state.oppMaze.goal : null,
        tokenText: state.role,
        showGoal: Boolean(state.oppMaze),
      });

      const oppBoardWalls = state.cpuMode
        ? state.cpuMaze
          ? state.cpuMaze.wallSet
          : new Set()
        : state.myMaze.wallSet;
      const oppBoardPos = state.cpuMode
        ? state.cpuMaze
          ? state.cpuPos
          : null
        : state.roomData?.positions?.[state.role === "A" ? "B" : "A"] || null;

      renderBoard($("play-board-opp"), {
        wallSet: oppBoardWalls,
        pos: oppBoardPos,
        goal: state.myMaze.goal,
        tokenText: state.cpuMode ? "CPU" : state.role === "A" ? "B" : "A",
        tokenClass: "cpu",
        showGoal: true,
      });
      if ($("play-header")) {
        $("play-header").textContent = `[${state.gameMode.toUpperCase()}] 役割 ${state.role} / ターン ${state.turn}`;
      }
    } else {
      if ($("title-board-mine")) $("title-board-mine").textContent = "プレイヤー A の攻略盤面（全壁表示）";
      if ($("title-board-opp")) $("title-board-opp").textContent = "プレイヤー B の攻略盤面（全壁表示）";

      renderBoard($("play-board-mine"), {
        wallSet: state.obsMazeA ? state.obsMazeA.wallSet : new Set(),
        pos: state.obsMazeA ? state.obsPosA : null,
        goal: state.obsMazeA ? state.obsMazeA.goal : null,
        tokenText: "A",
        showGoal: Boolean(state.obsMazeA),
      });

      renderBoard($("play-board-opp"), {
        wallSet: state.obsMazeB ? state.obsMazeB.wallSet : new Set(),
        pos: state.obsMazeB ? state.obsPosB : null,
        goal: state.obsMazeB ? state.obsMazeB.goal : null,
        tokenText: "B",
        tokenClass: "cpu",
        showGoal: Boolean(state.obsMazeB),
      });
      if ($("play-header")) {
        $("play-header").textContent = `[${state.gameMode.toUpperCase()}] 観戦 ${state.role} / ターン ${state.obsTurn}`;
      }
    }
  }

  function appendLog(msg) {
    const el = $("play-log");
    if (!el) return;
    el.textContent = `${msg}\n` + el.textContent;
  }

  function enterPlayScreen() {
    const isObserver = state.role === "C" || state.role === "D";
    $("cpu-controls")?.classList.toggle("hidden", isObserver || state.gameMode !== "cpu");
    $("pvp-controls")?.classList.toggle("hidden", isObserver || state.gameMode !== "pvp");
    $("observer-controls")?.classList.toggle("hidden", !isObserver);
    $("dpad-box")?.classList.toggle("hidden", isObserver);

    if ($("play-status")) {
      if (isObserver) {
        $("play-status").textContent = "「CPU同士の観戦デモを開始」を押してください。";
      } else if (state.gameMode === "cpu") {
        $("play-status").textContent = "「CPUとテスト対戦を開始」を押してください。";
      } else if (!state.oppMaze) {
        $("play-status").textContent = "対人戦モード：相手の迷路を待機中（またはハッシュから反映）。";
      }
    }
    renderPlayBoards();
    showScreen("screen-play");
  }

  function finishTurnWithCpu() {
    if (!state.cpuMode || !state.cpuMaze || !E) return;

    const resCpu = E.runCpuTurn(state.cpuPos, state.cpuMaze, state.cpuKnownWalls);
    state.cpuPos = resCpu.endPos;
    state.cpuReachedGoal = state.cpuReachedGoal || resCpu.reachedGoal;

    if (state.reachedGoal && state.cpuReachedGoal) {
      state.status = "draw";
      state.revealOppWalls = true;
      $("play-status").textContent = "引き分け（同ターン到達）！相手の全壁を公開しました。";
    } else if (state.reachedGoal) {
      state.status = "win";
      state.revealOppWalls = true;
      $("play-status").textContent = `プレイヤー ${state.role} の勝利！相手の全壁を公開しました。`;
    } else if (state.cpuReachedGoal) {
      state.status = "lose";
      state.revealOppWalls = true;
      $("play-status").textContent = "CPUの勝利！相手の全壁を公開しました。";
    } else {
      $("play-status").textContent =
        `ターン ${state.turn} 終了：自分 (${state.pos[0]}, ${state.pos[1]}) / CPU (${state.cpuPos[0]}, ${state.cpuPos[1]})`;
    }

    appendLog(`T${state.turn} CPU -> (${state.cpuPos[0]}, ${state.cpuPos[1]})`);
    state.turnActive = false;
    renderPlayBoards();
  }

  $("btn-create-room")?.addEventListener("click", () => {
    const code = ($("room-code-input")?.value || generateRoomCode()).trim().toUpperCase();
    connectRoom(code, { createIfMissing: true });
  });

  $("btn-join-room")?.addEventListener("click", () => {
    connectRoom($("room-code-input")?.value, { createIfMissing: false });
  });

  $("btn-copy-room-url")?.addEventListener("click", async () => {
    const code = (state.roomCode || $("room-code-input")?.value || "").trim().toUpperCase();
    const statusEl = $("room-status");
    if (!code) {
      if (statusEl) statusEl.textContent = "先に部屋を作るかコードを入力してください。";
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set("room", code);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url.toString());
        if (statusEl) statusEl.textContent = `招待URLをコピーしました（${code}）`;
      } else if (statusEl) {
        statusEl.textContent = url.toString();
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = url.toString();
    }
  });

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".mode-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      state.gameMode = tab.dataset.gameMode;
      updateModeDescription();
    });
  });

  document.querySelectorAll(".role-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.role = btn.dataset.role;
      if (state.roomCode) updateRoomUrl(state.roomCode, state.role);
      const isObserver = state.role === "C" || state.role === "D";
      if (!isObserver) {
        if ($("setup-role-label")) {
          $("setup-role-label").textContent = `プレイヤー ${state.role} の迷路作成`;
        }
        renderSetupBoard();
        showScreen("screen-setup");
      } else {
        enterPlayScreen();
      }
    });
  });

  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".mode-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.setupMode = btn.dataset.mode;
    });
  });

  $("btn-random-maze")?.addEventListener("click", () => {
    if (!E) return;
    state.myMaze = E.generateRandomMaze(
      E.GRID_SIZE,
      E.REQUIRED_WALLS,
      state.myMaze.start,
      state.myMaze.goal
    );
    state.validatedMazeCode = "";
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証";
    if ($("setup-errors")) $("setup-errors").textContent = "";
    renderSetupBoard();
  });

  $("btn-clear-walls")?.addEventListener("click", () => {
    state.myMaze.wallSet.clear();
    state.validatedMazeCode = "";
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証";
    if ($("setup-errors")) $("setup-errors").textContent = "";
    renderSetupBoard();
  });

  $("btn-validate-export")?.addEventListener("click", async () => {
    if (!E) return;
    try {
      const walls = Array.from(state.myMaze.wallSet).map((k) => E.parseWallKey(k));
      const res = E.validateMaze(state.myMaze.start, state.myMaze.goal, walls);
      if ($("setup-errors")) $("setup-errors").textContent = res.errors.join("\n");
      if (!res.ok) {
        if ($("bfs-status")) $("bfs-status").textContent = "BFS: NG";
        return;
      }
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: OK";
      const code = E.encodeMaze(state.myMaze);
      state.validatedMazeCode = code;
      history.replaceState(null, "", `#maze=${code}`);

      const client = getSyncClient();
      if (client && state.roomCode && (state.role === "A" || state.role === "B")) {
        await client.saveMaze(state.roomCode, state.role, code);
        if ($("setup-errors")) {
          $("setup-errors").textContent = `検証OK！部屋 ${state.roomCode} に迷路を送信しました。`;
        }
      } else if ($("setup-errors")) {
        $("setup-errors").textContent = "検証OK！対戦画面へ進めます。";
      }
    } catch (err) {
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: ERR";
      if ($("setup-errors")) $("setup-errors").textContent = err.message;
    }
  });

  $("btn-to-play")?.addEventListener("click", () => enterPlayScreen());

  $("btn-go-setup")?.addEventListener("click", () => {
    if ($("setup-role-label")) $("setup-role-label").textContent = `プレイヤー ${state.role} の迷路作成`;
    renderSetupBoard();
    showScreen("screen-setup");
  });

  $("btn-go-setup-cpu")?.addEventListener("click", () => {
    if ($("setup-role-label")) $("setup-role-label").textContent = `プレイヤー ${state.role} の迷路作成`;
    renderSetupBoard();
    showScreen("screen-setup");
  });

  $("btn-load-hash-opp")?.addEventListener("click", () => {
    if (!E) return;
    try {
      const match = location.hash.match(/maze=([A-Za-z0-9_-]+)/);
      if (!match) {
        $("play-status").textContent = "URLハッシュに迷路データが見つかりません。";
        return;
      }
      const maze = E.decodeMaze(match[1]);
      state.cpuMode = false;
      state.oppMaze = maze;
      state.pos = [...maze.start];
      state.knownWalls = new Set();
      state.revealOppWalls = false;
      state.reachedGoal = false;
      state.turn = 1;
      state.turnActive = true;
      state.status = "ongoing";
      $("play-status").textContent = "ハッシュから迷路を反映しました。";
      renderPlayBoards();
    } catch (err) {
      $("play-status").textContent = `反映エラー: ${err.message}`;
    }
  });

  $("btn-start-cpu")?.addEventListener("click", () => {
    if (!E) return;
    try {
      const cpuMaze = E.generateRandomMaze();
      state.cpuMode = true;
      state.oppMaze = cpuMaze;
      state.pos = [...cpuMaze.start];
      state.knownWalls = new Set();
      state.revealOppWalls = false;
      state.reachedGoal = false;

      let playerMaze = null;
      if (state.validatedMazeCode) {
        try {
          playerMaze = E.decodeMaze(state.validatedMazeCode);
        } catch (_) {
          playerMaze = null;
        }
      }
      if (!playerMaze) {
        playerMaze = E.generateRandomMaze(
          E.GRID_SIZE,
          E.REQUIRED_WALLS,
          state.myMaze.start,
          state.myMaze.goal
        );
      }
      state.cpuMaze = playerMaze;
      state.cpuPos = [...playerMaze.start];
      state.cpuKnownWalls = new Set();
      state.cpuReachedGoal = false;

      state.turn = 1;
      state.turnActive = true;
      state.status = "ongoing";
      if ($("play-log")) $("play-log").textContent = "";
      $("play-status").textContent = "ターン1開始：壁にぶつかるまで自由に移動できます。";
      appendLog("CPU戦スタート（右の盤面は自分が作った迷路・全壁表示）");
      renderPlayBoards();
    } catch (err) {
      $("play-status").textContent = `開始エラー: ${err.message}`;
      appendLog(`ERROR: ${err.message}`);
    }
  });

  $("btn-obs-cpu-demo")?.addEventListener("click", () => {
    if (!E) return;
    state.obsMazeA = E.generateRandomMaze();
    state.obsMazeB = E.generateRandomMaze();
    state.obsPosA = [...state.obsMazeA.start];
    state.obsPosB = [...state.obsMazeB.start];
    state.obsKnownA = new Set();
    state.obsKnownB = new Set();
    state.obsTurn = 0;
    state.obsStatus = "ongoing";
    if ($("play-log")) $("play-log").textContent = "";

    const timer = setInterval(() => {
      if (state.obsStatus !== "ongoing" || state.role === "A" || state.role === "B") {
        clearInterval(timer);
        return;
      }
      state.obsTurn += 1;
      const resA = E.runCpuTurn(state.obsPosA, state.obsMazeA, state.obsKnownA);
      const resB = E.runCpuTurn(state.obsPosB, state.obsMazeB, state.obsKnownB);
      state.obsPosA = resA.endPos;
      state.obsPosB = resB.endPos;

      if (resA.reachedGoal && resB.reachedGoal) {
        state.obsStatus = "draw";
        $("play-status").textContent = "観戦デモ：引き分け！";
        clearInterval(timer);
      } else if (resA.reachedGoal) {
        state.obsStatus = "win_a";
        $("play-status").textContent = "観戦デモ：Aの勝利！";
        clearInterval(timer);
      } else if (resB.reachedGoal) {
        state.obsStatus = "win_b";
        $("play-status").textContent = "観戦デモ：Bの勝利！";
        clearInterval(timer);
      } else {
        $("play-status").textContent = `観戦デモ中：A(${state.obsPosA}) / B(${state.obsPosB})`;
      }

      appendLog(`T${state.obsTurn}: A->(${state.obsPosA}) / B->(${state.obsPosB})`);
      renderPlayBoards();
    }, 650);
  });

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!E || !state.oppMaze || state.status !== "ongoing" || !state.turnActive) return;

      const dir = btn.dataset.dir;
      const res = E.stepOneCell(state.pos, state.oppMaze, dir, state.knownWalls);

      if (res.hitWall || res.hitBoundary) {
        appendLog(`T${state.turn} ${dir}: 壁/境界に衝突！ターン終了`);
        renderPlayBoards();
        if (state.cpuMode) {
          finishTurnWithCpu();
          state.turn += 1;
          if (state.status === "ongoing") state.turnActive = true;
        } else {
          const client = getSyncClient();
          if (client && state.roomCode && (state.role === "A" || state.role === "B")) {
            await client.submitMove(state.roomCode, state.turn, state.role, {
              dir,
              pos: state.pos,
              hit: true,
            });
          }
          state.turnActive = false;
          state.turn += 1;
          state.turnActive = true;
        }
        return;
      }

      state.pos = res.nextPos;
      appendLog(`T${state.turn} ${dir} -> (${state.pos[0]}, ${state.pos[1]})`);

      if (res.reachedGoal) {
        state.reachedGoal = true;
        if (state.cpuMode) {
          finishTurnWithCpu();
        } else {
          state.status = "win";
          state.revealOppWalls = true;
          $("play-status").textContent = `プレイヤー ${state.role} の勝利！相手の全壁を公開しました。`;
          renderPlayBoards();
        }
      } else {
        renderPlayBoards();
      }
    });
  });

  $("btn-back-title-setup")?.addEventListener("click", () => showScreen("screen-title"));
  $("btn-back-title-play")?.addEventListener("click", () => showScreen("screen-title"));

  updateModeDescription();

  const params = new URLSearchParams(location.search);
  const initRoom = params.get("room");
  const initRole = params.get("role");
  if (initRole && ["A", "B", "C", "D"].includes(initRole)) {
    state.role = initRole;
  }
  if (initRoom) {
    state.gameMode = "pvp";
    document.querySelectorAll(".mode-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.gameMode === "pvp");
    });
    updateModeDescription();
    connectRoom(initRoom, { createIfMissing: false });
  }
})();
