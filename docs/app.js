(() => {
  const E = window.LabyrinthEngine;
  const S = window.LabyrinthSync;
  const DEFAULT_ROOM_CODE = "MAIN";
  const AUTO_DISSOLVE_MS = 10 * 60 * 1000;

  const clientId = (() => {
    const key = "labyrinth_client_id";
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const created = `c_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    sessionStorage.setItem(key, created);
    return created;
  })();

  const $ = (id) => document.getElementById(id);

  function cloneCoord(coord, fallback = [0, 0]) {
    if (!Array.isArray(coord) || coord.length < 2) return [...fallback];
    const r = Number(coord[0]);
    const c = Number(coord[1]);
    return Number.isInteger(r) && Number.isInteger(c) ? [r, c] : [...fallback];
  }

  function sameCoord(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];
  }

  function toWallSet(walls) {
    if (!walls) return new Set();
    return walls instanceof Set ? walls : new Set(walls);
  }

  function getTurnOwner(turn) {
    return Number(turn) % 2 === 0 ? "B" : "A";
  }

  function getTokenSpriteClass(tokenText) {
    if (tokenText === "YOU" || tokenText === "A" || tokenText === "S") return "token-kaba";
    if (tokenText === "CPU" || tokenText === "B") return "token-ahiru";
    return "";
  }

  const state = {
    gameMode: "cpu", // "cpu" | "pvp"
    role: null, // "A" | "B" | "OBS"
    setupMode: "start", // "start" | "goal" | "wall"
    myMaze: { start: [0, 0], goal: [5, 5], wallSet: new Set() },
    validatedMazeCode: "",
    validatedMeta: null,

    roomCode: "",
    syncClient: null,
    unsubscribeRoom: null,
    disconnectForfeitRef: null,
    autoDissolveTimer: null,
    autoDissolveKey: null,
    roomData: null,
    lastResetAt: null,
    handledFinishKey: null,
    pendingFinishData: null,
    opponentSurrendered: false,
    isExitingIntentional: false,
    isSendingMove: false,
    waitingForOpponent: false,
    bgmEnabled: false,

    // 進行状態（PvPは DB の turn を唯一の真実とする）
    status: "idle", // "idle" | "ongoing" | "win" | "lose" | "draw"
    turn: 0,
    cpuTurnActive: false,
    cpuAnimating: false,
    cpuAnimTimer: null,

    oppMaze: null,
    pos: [0, 0],
    knownWalls: new Set(),
    revealOppWalls: false,
    reachedGoal: false,

    cpuMode: false,
    cpuMaze: null,
    cpuPos: [0, 0],
    cpuKnownWalls: new Set(),
    cpuMoved: false,

    obsMazeA: null,
    obsMazeB: null,
    obsPosA: [0, 0],
    obsPosB: [0, 0],
    obsTurn: 0,
    lastObsMazeA: "",
    lastObsMazeB: "",
  };

  const isObserver = () => state.gameMode === "pvp" && state.role === "OBS";
  const isPlayer = (role = state.role) => state.gameMode === "pvp" && (role === "A" || role === "B");
  const getOpponentRole = (role = state.role) => (role === "A" ? "B" : role === "B" ? "A" : null);

  function getAuthoritativeTurn() {
    if (state.gameMode !== "pvp") return Number(state.turn || 1);
    const dbTurn = state.roomData && Number.isFinite(Number(state.roomData.turn)) ? Number(state.roomData.turn) : null;
    if (dbTurn !== null) return dbTurn;
    return Number(state.turn || 1);
  }

  function isMyTurn() {
    if (state.status !== "ongoing" || state.isSendingMove) return false;
    if (state.gameMode === "cpu") return state.cpuMode && !state.cpuAnimating && state.cpuTurnActive;
    if (!isPlayer()) return false;
    if (state.roomData && state.roomData.status && state.roomData.status !== "ongoing" && state.roomData.status !== "setup") {
      return false;
    }
    const currentTurn = getAuthoritativeTurn();
    if (state.turn && Number(state.turn) !== currentTurn) return false;
    return getTurnOwner(currentTurn) === state.role;
  }

  function hasOpponentMoved(oppRole, oppStart) {
    const data = state.roomData;
    if (!data || !oppRole) return false;
    const moves = data.moves || {};
    const movedInMoves = Object.values(moves).some((byTurn) => byTurn && Boolean(byTurn[oppRole]));
    if (movedInMoves) return true;
    const roomPos = data.positions && data.positions[oppRole];
    return Array.isArray(roomPos) && !sameCoord(roomPos, oppStart) && !sameCoord(roomPos, [0, 0]);
  }

  function setHidden(id, hidden) {
    const el = $(id);
    if (el) el.classList.toggle("hidden", hidden);
  }

  function showScreen(id) {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    const el = $(id);
    if (el) el.classList.add("active");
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

  function clearAutoDissolveTimer() {
    if (state.autoDissolveTimer) {
      clearTimeout(state.autoDissolveTimer);
      state.autoDissolveTimer = null;
    }
    state.autoDissolveKey = null;
  }

  function scheduleAutoDissolve(data, finishKey, fallbackMs = Date.now()) {
    if (state.gameMode !== "pvp" || !state.roomCode) return;
    const owner = data && data.winner ? data.winner : "A";
    if (state.role !== owner) return;
    if (state.autoDissolveKey === finishKey && state.autoDissolveTimer) return;

    clearAutoDissolveTimer();
    state.autoDissolveKey = finishKey;

    const rawFinishedAt = data && data.finishedAt ? Number(data.finishedAt) : NaN;
    const finishedAtMs = Number.isFinite(rawFinishedAt) && rawFinishedAt > 0 ? rawFinishedAt : fallbackMs;
    const remainingMs = Math.max(0, AUTO_DISSOLVE_MS - Math.max(0, Date.now() - finishedAtMs));

    const run = async () => {
      clearAutoDissolveTimer();
      if (state.gameMode !== "pvp") return;
      if (state.roomData && state.roomData.status !== "finished") return;
      const client = getSyncClient();
      if (!client || typeof client.dissolveRoom !== "function") return;
      state.isExitingIntentional = true;
      await disarmDisconnectForfeit();
      try {
        const resetAt = await client.dissolveRoom(state.roomCode || DEFAULT_ROOM_CODE);
        state.lastResetAt = resetAt;
        resetLocalState(false, false);
        const statusEl = $("room-status");
        if (statusEl) statusEl.textContent = "試合終了から10分が経過したため部屋を自動解散しました。";
        updateModeUi();
        syncNavigationButtons();
        showScreen("screen-title");
      } finally {
        state.isExitingIntentional = false;
      }
    };

    if (remainingMs === 0) run();
    else state.autoDissolveTimer = setTimeout(run, remainingMs);
  }

  async function disarmDisconnectForfeit() {
    const client = getSyncClient();
    if (client && state.disconnectForfeitRef && typeof client.cancelDisconnectForfeit === "function") {
      await client.cancelDisconnectForfeit(state.disconnectForfeitRef);
    }
    state.disconnectForfeitRef = null;
  }

  async function armDisconnectForfeit() {
    await disarmDisconnectForfeit();
    const client = getSyncClient();
    const opp = getOpponentRole();
    if (!client || !isPlayer() || !state.roomCode || !opp) return;
    try {
      state.disconnectForfeitRef = await client.armDisconnectForfeit(state.roomCode, state.role, opp);
    } catch (_) {}
  }

  function clearCpuTimer() {
    if (state.cpuAnimTimer) {
      clearTimeout(state.cpuAnimTimer);
      state.cpuAnimTimer = null;
    }
    state.cpuAnimating = false;
  }

  function resetLocalState(keepRole = false, keepMaze = false) {
    clearCpuTimer();
    clearAutoDissolveTimer();
    if (!keepRole) state.role = null;
    state.waitingForOpponent = false;
    state.isSendingMove = false;
    state.oppMaze = null;
    state.pos = cloneCoord(state.myMaze.start);
    state.knownWalls = new Set();
    state.revealOppWalls = false;
    state.reachedGoal = false;
    state.cpuTurnActive = false;
    state.cpuMode = false;
    state.cpuMaze = null;
    state.cpuPos = cloneCoord(state.myMaze.start);
    state.cpuKnownWalls = new Set();
    state.cpuMoved = false;
    state.handledFinishKey = null;
    state.pendingFinishData = null;
    state.opponentSurrendered = false;
    state.lastObsMazeA = "";
    state.lastObsMazeB = "";
    state.obsMazeA = null;
    state.obsMazeB = null;
    state.obsPosA = [0, 0];
    state.obsPosB = [0, 0];
    state.obsTurn = 0;
    state.turn = 0;
    state.status = "idle";
    if (!keepMaze) {
      state.validatedMazeCode = "";
      state.validatedMeta = null;
      const bfs = $("bfs-status");
      if (bfs) bfs.textContent = "BFS: 未検証";
    }
    updatePlayProceedButton();
    syncNavigationButtons();
  }

  function updatePlayProceedButton() {
    const btn = $("btn-to-play");
    if (!btn) return;
    btn.disabled = !state.validatedMazeCode;
    btn.title = state.validatedMazeCode ? "" : "先に「検証して確定」を実行してください";
  }

  function updateSeatButtons(seats) {
    const safe = seats || {};
    ["A", "B"].forEach((role) => {
      const btn = document.querySelector(`.role-btn[data-role="${role}"]`);
      if (!btn) return;
      const occ = safe[role];
      const taken = Boolean(occ && occ.clientId && occ.clientId !== clientId);
      btn.disabled = taken;
      btn.textContent = taken ? `プレイヤー ${role}（入室中）` : `プレイヤー ${role}`;
    });
  }

  function updateModeUi() {
    const desc = $("mode-description");
    if (desc) {
      desc.textContent =
        state.gameMode === "cpu"
          ? "1人テスト用：役割分けなしで自分の迷路を作成してからCPU戦を始められます。"
          : "対人戦用：ルームに接続してから「プレイヤー A / B」または「観戦者」を選びます。";
    }
    setHidden("cpu-entry-panel", state.gameMode !== "cpu");
    setHidden("pvp-entry-panel", state.gameMode !== "pvp");
    setHidden("role-select-box", state.gameMode !== "pvp" || !state.roomCode);
    document.querySelectorAll(".role-btn").forEach((b) => b.classList.toggle("active", b.dataset.role === state.role));
    updateSeatButtons(state.roomData && state.roomData.seats);
  }

  function syncNavigationButtons() {
    const isFinished = state.status === "win" || state.status === "lose" || state.status === "draw";
    const locked = isPlayer() && state.status === "ongoing" && !state.opponentSurrendered;
    setHidden("btn-back-title-setup", isPlayer() && !state.opponentSurrendered);
    setHidden("btn-back-title-play", locked);
    setHidden("btn-surrender", !isPlayer() || isFinished || state.opponentSurrendered);
    setHidden("btn-go-setup", isPlayer());

    const showEnd = state.gameMode === "pvp" && Boolean(isFinished || state.opponentSurrendered) && Boolean(state.pendingFinishData);
    setHidden("match-end-panel", !showEnd);
    const msg = $("match-end-message");
    if (showEnd && msg) {
      msg.textContent = `${formatFinishText(state.pendingFinishData)} 「ルームへ戻る」または「タイトルへ戻る」を選んでください。`;
    }
  }

  function formatFinishText(data) {
    if (!data) return "試合が終了しました。";
    if (data.reason === "surrender") return `プレイヤー ${data.surrenderedBy} が降参しました！プレイヤー ${data.winner} の勝利です。`;
    if (data.reason === "disconnect") return `プレイヤー ${data.surrenderedBy} が離脱しました！プレイヤー ${data.winner} の勝利です。`;
    return data.winner ? `プレイヤー ${data.winner} のゴールで勝利！` : "試合が終了しました。";
  }

  function buildMazeWithMeta(code, meta) {
    const decoded = E.decodeMaze(code);
    return {
      ...decoded,
      start: cloneCoord(meta && meta.start, decoded.start),
      goal: cloneCoord(meta && meta.goal, decoded.goal),
    };
  }

  function startPvpMatchFromSnapshot(data) {
    const opp = getOpponentRole();
    if (!opp) return false;
    const mazes = data.mazes || {};
    const ready = data.readyForPlay || {};
    if (!mazes[opp] || !ready[opp]) return false;

    const builtOpp = buildMazeWithMeta(mazes[opp], (data.mazesMeta || {})[opp] || null);
    state.oppMaze = builtOpp;
    state.pos = cloneCoord(builtOpp.start);
    state.knownWalls = new Set();
    state.revealOppWalls = false;
    state.reachedGoal = false;
    state.turn = Number(data.turn || 1);
    state.status = "ongoing";
    state.waitingForOpponent = false;

    syncNavigationButtons();
    setHidden("cpu-controls", true);
    setHidden("pvp-controls", false);
    setHidden("dpad-box", false);

    const statusEl = $("play-status");
    const owner = getTurnOwner(state.turn);
    if (statusEl) {
      statusEl.textContent =
        owner === state.role
          ? `両者の迷路が揃いました！ターン ${state.turn}：あなたの番です。`
          : `両者の迷路が揃いました！ターン ${state.turn}：プレイヤー ${owner} の番です。`;
    }
    renderPlayBoards();
    showScreen("screen-play");
    return true;
  }

  function applyRoomSnapshot(data) {
    if (state.gameMode !== "pvp" || !E || !data) return;
    state.roomData = data;
    updateSeatButtons(data.seats);

    if (data.status === "setup" && Object.keys(data.mazes || {}).length === 0) {
      clearAutoDissolveTimer();
      if (state.oppMaze || state.obsMazeA || state.handledFinishKey) {
        resetLocalState(true, false);
      }
      renderPlayBoards();
      return;
    }

    if (data.status === "finished") {
      const finishKey = `${data.finishedAt || "no-ts"}:${data.winner || ""}:${data.reason || ""}:${data.surrenderedBy || ""}`;
      scheduleAutoDissolve(data, finishKey);
      if (finishKey !== state.handledFinishKey) {
        state.handledFinishKey = finishKey;
        state.pendingFinishData = { ...data };
        state.waitingForOpponent = false;
        disarmDisconnectForfeit();

        const isWin = Boolean(data.winner && state.role === data.winner);
        const isSurrender = data.reason === "surrender" || data.reason === "disconnect";
        state.status = isWin ? "win" : "lose";
        state.revealOppWalls = true;
        state.opponentSurrendered = Boolean(isSurrender && (isWin || isObserver()));

        syncNavigationButtons();
        renderPlayBoards();
        showScreen("screen-play");
        const statusEl = $("play-status");
        if (statusEl) statusEl.textContent = formatFinishText(data);
      }
      return;
    }

    if (!state.role) return;

    if (isPlayer() && state.waitingForOpponent) {
      startPvpMatchFromSnapshot(data);
    }

    if (isPlayer() && state.status === "ongoing") {
      const prevTurn = state.turn;
      const nextTurn = Number(data.turn || prevTurn || 1);
      state.turn = nextTurn;
      const owner = getTurnOwner(nextTurn);
      const statusEl = $("play-status");
      if (statusEl && nextTurn !== prevTurn) {
        statusEl.textContent =
          owner === state.role
            ? `ターン ${nextTurn}：あなたの番です。`
            : `ターン ${nextTurn}：プレイヤー ${owner} の番です。`;
      }
    }

    if (isObserver()) {
      const mazes = data.mazes || {};
      const meta = data.mazesMeta || {};
      const pos = data.positions || {};
      if (mazes.A && mazes.A !== state.lastObsMazeA) {
        state.obsMazeA = buildMazeWithMeta(mazes.A, meta.A || null);
        state.lastObsMazeA = mazes.A;
      }
      if (mazes.B && mazes.B !== state.lastObsMazeB) {
        state.obsMazeB = buildMazeWithMeta(mazes.B, meta.B || null);
        state.lastObsMazeB = mazes.B;
      }
      if (Array.isArray(pos.A)) state.obsPosA = cloneCoord(pos.A);
      if (Array.isArray(pos.B)) state.obsPosB = cloneCoord(pos.B);
      if (data.turn) state.obsTurn = Number(data.turn);
    }

    renderPlayBoards();
  }

  function wallClasses(r, c, wallSet) {
    const cls = [];
    if (r > 0 && wallSet.has(E.normalizeWall([r, c], [r - 1, c]))) cls.push("wall-top");
    if (r < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r + 1, c]))) cls.push("wall-bottom");
    if (c > 0 && wallSet.has(E.normalizeWall([r, c], [r, c - 1]))) cls.push("wall-left");
    if (c < E.GRID_SIZE - 1 && wallSet.has(E.normalizeWall([r, c], [r, c + 1]))) cls.push("wall-right");
    return cls;
  }

  function renderBoard(el, { wallSet, pos, goal, tokenText, tokenClass = "", showGoal = true }) {
    if (!el || !E) return;
    const walls = toWallSet(wallSet);
    el.innerHTML = "";
    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const cell = document.createElement("div");
        cell.className = "cell";
        wallClasses(r, c, walls).forEach((k) => cell.classList.add(k));
        if (showGoal && goal && goal[0] === r && goal[1] === c) {
          cell.classList.add("goal");
          cell.textContent = "G";
        }
        if (pos && pos[0] === r && pos[1] === c) {
          const token = document.createElement("div");
          const spriteClass = getTokenSpriteClass(tokenText);
          token.className = `token ${tokenClass} ${spriteClass}`.trim();
          token.textContent = tokenText || "";
          cell.appendChild(token);
        }
        el.appendChild(cell);
      }
    }
  }

  function renderPlayBoards() {
    const observer = isObserver();
    const gameOver = state.status === "win" || state.status === "lose" || state.status === "draw";
    const mineCard = $("card-board-mine");
    const oppCard = $("card-board-opp");
    [mineCard, oppCard].forEach((el) => el && el.classList.remove("turn-mine", "turn-opp"));

    if (observer) {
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
      if ($("badge-board-mine")) $("badge-board-mine").textContent = "A";
      if ($("badge-board-opp")) $("badge-board-opp").textContent = "B";
      if ($("play-header")) $("play-header").textContent = `[PVP / 観戦] ターン ${state.obsTurn}`;
      return;
    }

    const oppRole = getOpponentRole();
    const reveal = Boolean((state.revealOppWalls || gameOver) && state.oppMaze);
    const myMeta = (state.roomData && state.roomData.mazesMeta && state.role && state.roomData.mazesMeta[state.role]) || null;
    const myStart = cloneCoord(myMeta && myMeta.start, cloneCoord(state.validatedMeta && state.validatedMeta.start, state.myMaze.start));
    const myGoal = cloneCoord(myMeta && myMeta.goal, cloneCoord(state.validatedMeta && state.validatedMeta.goal, state.myMaze.goal));

    renderBoard($("play-board-mine"), {
      wallSet: reveal ? state.oppMaze.wallSet : state.knownWalls,
      pos: state.oppMaze ? cloneCoord(state.pos, state.oppMaze.start) : null,
      goal: state.oppMaze ? state.oppMaze.goal : null,
      tokenText: state.gameMode === "cpu" ? "YOU" : state.role || "P",
      showGoal: Boolean(state.oppMaze),
    });

    const roomPos = state.roomData && state.roomData.positions && oppRole ? state.roomData.positions[oppRole] : null;
    const oppMoved = hasOpponentMoved(oppRole, myStart);
    const oppDisplayPos = state.cpuMode
      ? state.cpuMoved
        ? state.cpuPos
        : myStart
      : oppMoved && Array.isArray(roomPos)
        ? cloneCoord(roomPos, myStart)
        : myStart;

    renderBoard($("play-board-opp"), {
      wallSet: state.cpuMode && state.cpuMaze ? state.cpuMaze.wallSet : state.myMaze.wallSet,
      pos: oppDisplayPos,
      goal: myGoal,
      tokenText: state.cpuMode ? "CPU" : oppRole,
      tokenClass: "cpu",
      showGoal: true,
    });

    const myTurn = isMyTurn();
    if (!gameOver && state.status === "ongoing") {
      if (myTurn) {
        mineCard && mineCard.classList.add("turn-mine");
        if ($("badge-board-mine")) $("badge-board-mine").textContent = "あなたの番";
        if ($("badge-board-opp")) $("badge-board-opp").textContent = "待機";
      } else {
        oppCard && oppCard.classList.add("turn-opp");
        if ($("badge-board-mine")) $("badge-board-mine").textContent = "待機";
        if ($("badge-board-opp")) $("badge-board-opp").textContent = state.cpuMode ? "CPUの番" : "相手の番";
      }
    } else {
      if ($("badge-board-mine")) $("badge-board-mine").textContent = "終了";
      if ($("badge-board-opp")) $("badge-board-opp").textContent = "終了";
    }

    if ($("play-header")) {
      const label = state.gameMode === "cpu" ? "CPU" : `PVP / ${state.role || "-"}`;
      $("play-header").textContent = `[${label}] ターン ${getAuthoritativeTurn()}`;
    }
  }

  function renderSetupBoard() {
    const board = $("setup-board");
    if (!board || !E) return;
    board.innerHTML = "";
    const { start, goal, wallSet } = state.myMaze;
    for (let r = 0; r < E.GRID_SIZE; r += 1) {
      for (let c = 0; c < E.GRID_SIZE; c += 1) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cell";
        if (start[0] === r && start[1] === c) {
          btn.classList.add("start");
          const token = document.createElement("div");
          token.className = "token token-kaba";
          token.textContent = "S";
          btn.appendChild(token);
        } else if (goal[0] === r && goal[1] === c) {
          btn.classList.add("goal");
          btn.textContent = "G";
        }
        wallClasses(r, c, wallSet).forEach((k) => btn.classList.add(k));
        btn.addEventListener("click", (ev) => {
          if (state.setupMode === "start") state.myMaze.start = [r, c];
          else if (state.setupMode === "goal") state.myMaze.goal = [r, c];
          else {
            const rect = ev.currentTarget.getBoundingClientRect();
            const dx = ev.clientX - (rect.left + rect.width / 2);
            const dy = ev.clientY - (rect.top + rect.height / 2);
            const target = Math.abs(dx) > Math.abs(dy) ? [r, c + (dx > 0 ? 1 : -1)] : [r + (dy > 0 ? 1 : -1), c];
            if (target[0] < 0 || target[0] >= E.GRID_SIZE || target[1] < 0 || target[1] >= E.GRID_SIZE) return;
            const key = E.normalizeWall([r, c], target);
            if (state.myMaze.wallSet.has(key)) state.myMaze.wallSet.delete(key);
            else if (state.myMaze.wallSet.size < E.REQUIRED_WALLS) state.myMaze.wallSet.add(key);
          }
          state.validatedMazeCode = "";
          state.validatedMeta = null;
          if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証（変更あり）";
          renderSetupBoard();
        });
        board.appendChild(btn);
      }
    }
    if ($("wall-count")) $("wall-count").textContent = `壁: ${wallSet.size} / ${E.REQUIRED_WALLS}`;
    updatePlayProceedButton();
  }

  function runCpuTurn() {
    clearCpuTimer();
    state.cpuAnimating = true;
    state.cpuTurnActive = false;
    renderPlayBoards();

    const visited = new Set([`${state.cpuPos[0]},${state.cpuPos[1]}`]);
    let steps = 0;

    const tick = () => {
      if (state.gameMode !== "cpu" || state.status !== "ongoing") return clearCpuTimer();
      if (steps >= 6) {
        clearCpuTimer();
        state.turn += 1;
        state.cpuTurnActive = true;
        if ($("play-status")) $("play-status").textContent = `ターン ${state.turn}：あなたの番です。`;
        return renderPlayBoards();
      }
      const candidates = ["U", "D", "L", "R"]
        .map((d) => ({ d, step: E.stepOneCell(state.cpuPos, state.cpuMaze, d, state.cpuKnownWalls) }))
        .filter((x) => !x.step.hitWall && !x.step.hitBoundary);
      if (!candidates.length) {
        clearCpuTimer();
        state.turn += 1;
        state.cpuTurnActive = true;
        return renderPlayBoards();
      }
      const unvisited = candidates.filter((x) => !visited.has(`${x.step.nextPos[0]},${x.step.nextPos[1]}`));
      const pick = (unvisited.length ? unvisited : candidates)[Math.floor(Math.random() * (unvisited.length ? unvisited.length : candidates.length))];
      state.cpuPos = cloneCoord(pick.step.nextPos);
      state.cpuMoved = true;
      visited.add(`${state.cpuPos[0]},${state.cpuPos[1]}`);
      steps += 1;
      renderPlayBoards();
      if (pick.step.reachedGoal) {
        clearCpuTimer();
        state.status = state.reachedGoal ? "draw" : "lose";
        state.revealOppWalls = true;
        if ($("play-status")) $("play-status").textContent = state.reachedGoal ? "引き分け！" : "CPUの勝利！";
        return renderPlayBoards();
      }
      state.cpuAnimTimer = setTimeout(tick, 190);
    };

    state.cpuAnimTimer = setTimeout(tick, 190);
  }

  async function refreshCurrentScreen() {
    if (state.gameMode === "pvp" && state.roomCode) {
      const client = getSyncClient();
      if (client && typeof client.fetchRoomSnapshot === "function") {
        const latest = await client.fetchRoomSnapshot(state.roomCode);
        if (latest) applyRoomSnapshot(latest);
      }
      if (state.waitingForOpponent) {
        if ($("wait-opp-role-label")) $("wait-opp-role-label").textContent = `プレイヤー ${state.role || "-"}`;
        showScreen("screen-wait-opp");
      }
    }
    const active = document.querySelector(".screen.active");
    if (active && active.id === "screen-setup") renderSetupBoard();
    else renderPlayBoards();
  }

  async function connectDefaultRoom() {
    const client = getSyncClient();
    if (!client) return;
    if (state.unsubscribeRoom) state.unsubscribeRoom();
    await client.ensureRoom(DEFAULT_ROOM_CODE);
    state.roomCode = DEFAULT_ROOM_CODE;
    if ($("room-status")) $("room-status").textContent = "接続済み（役割を選んでください）";
    updateModeUi();

    state.unsubscribeRoom = client.subscribe(DEFAULT_ROOM_CODE, (data) => {
      if (!data) return;
      if (data.resetAt && state.lastResetAt && data.resetAt !== state.lastResetAt) {
        state.lastResetAt = data.resetAt;
        state.roomData = data;
        resetLocalState(false, false);
        if ($("room-status")) $("room-status").textContent = "部屋が解散・初期化されました。";
        updateModeUi();
        syncNavigationButtons();
        return showScreen("screen-title");
      }
      if (data.resetAt) state.lastResetAt = data.resetAt;
      applyRoomSnapshot(data);
    });
  }

  async function returnToTitleFromScreen() {
    if (isPlayer() && state.status === "ongoing" && !state.opponentSurrendered) return;
    clearCpuTimer();
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    try {
      if (client && state.roomCode && state.role) {
        await client.releaseSeat(state.roomCode, state.role, clientId);
      }
    } catch (_) {}
    resetLocalState(false, true);
    updateModeUi();
    syncNavigationButtons();
    showScreen("screen-title");
    state.isExitingIntentional = false;
  }

  // イベント登録
  const onClick = (id, fn) => $(id) && $(id).addEventListener("click", fn);

  onClick("btn-toggle-bgm", toggleBgm);
  onClick("btn-back-title-setup", returnToTitleFromScreen);
  onClick("btn-back-title-play", returnToTitleFromScreen);

  onClick("btn-cpu-setup", () => {
    resetLocalState(false, true);
    if ($("setup-role-label")) $("setup-role-label").textContent = "CPU対戦の迷路作成";
    renderSetupBoard();
    showScreen("screen-setup");
  });

  onClick("btn-connect-pvp", connectDefaultRoom);
  onClick("btn-refresh-boards", refreshCurrentScreen);

  onClick("btn-dissolve-room", async () => {
    if (!window.confirm("本当に部屋を解散しますか？")) return;
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    try {
      if (client) {
        const resetAt = await client.dissolveRoom(state.roomCode || DEFAULT_ROOM_CODE);
        state.lastResetAt = resetAt;
      }
      resetLocalState(false, false);
      if ($("room-status")) $("room-status").textContent = "部屋を解散しました。";
      updateModeUi();
      syncNavigationButtons();
      showScreen("screen-title");
    } finally {
      state.isExitingIntentional = false;
    }
  });

  onClick("btn-surrender", async () => {
    if (!isPlayer() || !window.confirm("降参しますか？")) return;
    const loser = state.role;
    const winner = getOpponentRole(loser);
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    if (client && state.roomCode && winner) await client.surrenderMatch(state.roomCode, loser, winner, "surrender");
    if (client && state.roomCode && loser) await client.releaseSeat(state.roomCode, loser, clientId);
    resetLocalState(false, false);
    updateModeUi();
    syncNavigationButtons();
    showScreen("screen-title");
    state.isExitingIntentional = false;
  });

  onClick("btn-end-return-room", async () => {
    const winner = state.pendingFinishData && state.pendingFinishData.winner;
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    if (client && state.roomCode && state.role === winner) await client.resetRoomForRematch(state.roomCode);
    if (client && state.roomCode && state.role) await client.releaseSeat(state.roomCode, state.role, clientId);
    resetLocalState(false, false);
    updateModeUi();
    syncNavigationButtons();
    showScreen("screen-title");
    state.isExitingIntentional = false;
  });
  onClick("btn-end-return-title", () => $("btn-end-return-room").click());

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".mode-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      state.gameMode = tab.dataset.gameMode;
      if (state.gameMode === "cpu") state.role = null;
      updateModeUi();
      syncNavigationButtons();
    });
  });

  document.querySelectorAll(".role-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.gameMode !== "pvp" || !state.roomCode) return;
      const role = btn.dataset.role;
      const client = getSyncClient();
      if (client) {
        const claim = await client.claimSeat(state.roomCode, role, clientId);
        if (!claim.ok) {
          if ($("room-status")) $("room-status").textContent = `プレイヤー ${role} は入室中です。`;
          return;
        }
        if (role === "A" && state.roomData && state.roomData.status === "finished") {
          await client.resetRoomForRematch(state.roomCode);
        }
      }
      state.role = role;
      if (isPlayer()) await armDisconnectForfeit();
      else await disarmDisconnectForfeit();
      updateModeUi();
      syncNavigationButtons();
      if (isObserver()) {
        renderPlayBoards();
        showScreen("screen-play");
      } else {
        if ($("setup-role-label")) $("setup-role-label").textContent = `プレイヤー ${role} の迷路作成`;
        renderSetupBoard();
        showScreen("screen-setup");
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

  onClick("btn-random-maze", () => {
    const gen = E.generateRandomMaze(E.GRID_SIZE, E.REQUIRED_WALLS, state.myMaze.start, state.myMaze.goal);
    state.myMaze = { start: cloneCoord(gen.start), goal: cloneCoord(gen.goal), wallSet: toWallSet(gen.wallSet) };
    state.validatedMazeCode = "";
    state.validatedMeta = null;
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証（ランダム配置）";
    renderSetupBoard();
  });

  onClick("btn-clear-walls", () => {
    state.myMaze.wallSet.clear();
    state.validatedMazeCode = "";
    state.validatedMeta = null;
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証（壁クリア）";
    renderSetupBoard();
  });

  onClick("btn-validate-export", async () => {
    const start = cloneCoord(state.myMaze.start);
    const goal = cloneCoord(state.myMaze.goal);
    const walls = Array.from(state.myMaze.wallSet).map((k) => E.parseWallKey(k));
    const res = E.validateMaze(start, goal, walls);
    if ($("setup-errors")) $("setup-errors").textContent = res.errors.join("\n");
    if (!res.ok) {
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: NG";
      return;
    }
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: OK";
    const code = E.encodeMaze({ start, goal, wallSet: new Set(state.myMaze.wallSet) });
    state.validatedMazeCode = code;
    state.validatedMeta = { start, goal };
    updatePlayProceedButton();
    history.replaceState(null, "", `#maze=${code}`);

    const client = getSyncClient();
    if (client && isPlayer() && state.roomCode) {
      await client.saveMaze(state.roomCode, state.role, code);
      await client.saveMazeMeta(state.roomCode, state.role, { start: [...start], goal: [...goal] });
      await client.updatePosition(state.roomCode, state.role, [...start]);
    }
  });

  onClick("btn-to-play", async () => {
    if (!isObserver() && !state.validatedMazeCode) return;
    if (isPlayer()) {
      const client = getSyncClient();
      if (client && state.roomCode) await client.setPlayerReady(state.roomCode, state.role, true);
      if (!startPvpMatchFromSnapshot(state.roomData || {})) {
        state.waitingForOpponent = true;
        if ($("wait-opp-role-label")) $("wait-opp-role-label").textContent = `プレイヤー ${state.role}`;
        showScreen("screen-wait-opp");
      }
      return;
    }
    setHidden("cpu-controls", isObserver() || state.gameMode !== "cpu");
    setHidden("pvp-controls", true);
    setHidden("dpad-box", isObserver());
    renderPlayBoards();
    showScreen("screen-play");
  });

  onClick("btn-go-setup", () => !isPlayer() && showScreen("screen-setup"));
  onClick("btn-go-setup-cpu", () => showScreen("screen-setup"));

  onClick("btn-start-cpu", () => {
    if (!state.validatedMazeCode) return;
    clearCpuTimer();
    const myStart = cloneCoord(state.validatedMeta && state.validatedMeta.start, state.myMaze.start);
    const myGoal = cloneCoord(state.validatedMeta && state.validatedMeta.goal, state.myMaze.goal);
    const cpuMaze = E.generateRandomMaze();
    state.cpuMode = true;
    state.oppMaze = { ...cpuMaze, start: cloneCoord(cpuMaze.start), goal: cloneCoord(cpuMaze.goal) };
    state.pos = cloneCoord(cpuMaze.start);
    state.knownWalls = new Set();
    state.revealOppWalls = false;
    state.reachedGoal = false;
    state.cpuMaze = { ...buildMazeWithMeta(state.validatedMazeCode, { start: myStart, goal: myGoal }) };
    state.cpuPos = cloneCoord(myStart);
    state.cpuKnownWalls = new Set();
    state.cpuMoved = false;
    state.turn = 1;
    state.cpuTurnActive = true;
    state.status = "ongoing";
    if ($("play-status")) $("play-status").textContent = "ターン1：あなたの番です。";
    renderPlayBoards();
  });

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!isMyTurn() || !state.oppMaze) return;
      const dir = btn.dataset.dir;
      const delta = { U: [-1, 0], D: [1, 0], L: [0, -1], R: [0, 1] }[dir] || [0, 0];
      const next = [state.pos[0] + delta[0], state.pos[1] + delta[1]];
      if (next[0] < 0 || next[0] >= E.GRID_SIZE || next[1] < 0 || next[1] >= E.GRID_SIZE) return;

      const step = E.stepOneCell(state.pos, state.oppMaze, dir, state.knownWalls);
      if (step.hitBoundary) return;

      state.isSendingMove = true;
      try {
        if (state.gameMode === "pvp") {
          const client = getSyncClient();
          if (client && state.roomCode && typeof client.fetchRoomSnapshot === "function") {
            const latest = await client.fetchRoomSnapshot(state.roomCode);
            if (latest) {
              state.roomData = latest;
              const latestTurn = Number(latest.turn || 1);
              if (latest.status !== "ongoing" || getTurnOwner(latestTurn) !== state.role) {
                state.turn = latestTurn;
                renderPlayBoards();
                return;
              }
              state.turn = latestTurn;
            }
          }
        }

        if (step.hitWall) {
          if (state.cpuMode) {
            runCpuTurn();
          } else {
            const client = getSyncClient();
            if (client && state.roomCode && isPlayer()) {
              if (typeof client.advanceTurnAfterHit === "function") {
                state.turn = await client.advanceTurnAfterHit(state.roomCode, state.turn, state.role, {
                  dir,
                  pos: state.pos,
                  hit: true,
                });
              } else {
                await client.submitMove(state.roomCode, state.turn, state.role, { dir, pos: state.pos, hit: true });
                state.turn += 1;
                await client.commitTurnResult(state.roomCode, state.turn, (state.roomData && state.roomData.positions) || {}, "ongoing");
              }
            }
            if ($("play-status")) $("play-status").textContent = `壁に衝突！ターン ${state.turn}：相手の番です。`;
            renderPlayBoards();
          }
          return;
        }

        state.pos = cloneCoord(step.nextPos, state.pos);
        if (state.gameMode === "pvp") {
          const client = getSyncClient();
          if (client && state.roomCode && isPlayer()) {
            await client.updatePosition(state.roomCode, state.role, state.pos);
          }
        }

        const goalCoord = state.oppMaze && state.oppMaze.goal;
        const reached = Boolean(step.reachedGoal || (goalCoord && sameCoord(state.pos, goalCoord)));

        if (reached) {
          state.reachedGoal = true;
          if (state.cpuMode) {
            state.status = "win";
            state.revealOppWalls = true;
            state.cpuTurnActive = false;
            clearCpuTimer();
            if ($("play-status")) $("play-status").textContent = "ゴール到達！あなたの勝利です！";
            renderPlayBoards();
          } else {
            const finishedAt = Date.now();
            state.status = "win";
            state.revealOppWalls = true;
            state.pendingFinishData = { winner: state.role, finishedAt, reason: "goal" };
            await disarmDisconnectForfeit();
            syncNavigationButtons();
            if ($("play-status")) $("play-status").textContent = `ゴール到達！プレイヤー ${state.role} の勝利！`;
            renderPlayBoards();
            const client = getSyncClient();
            if (client && state.roomCode && isPlayer()) {
              await client.finishMatch(state.roomCode, state.role, state.pos, state.turn);
            }
            scheduleAutoDissolve({ winner: state.role, finishedAt }, `${finishedAt}:${state.role}:goal`, finishedAt);
          }
        } else {
          renderPlayBoards();
        }
      } finally {
        state.isSendingMove = false;
      }
    });
  });

  window.addEventListener("pagehide", () => {
    clearCpuTimer();
    clearAutoDissolveTimer();
    if (state.isExitingIntentional || state.opponentSurrendered) return;
    const client = getSyncClient();
    if (isPlayer() && client && state.roomCode) {
      const winner = getOpponentRole(state.role);
      if (winner) client.surrenderMatch(state.roomCode, state.role, winner, "disconnect").catch(() => {});
      client.releaseSeat(state.roomCode, state.role, clientId).catch(() => {});
    }
  });

  window.LabyrinthApp = { loadMazeFromHash: (h = location.hash) => E.decodeMaze((h.match(/maze=([A-Za-z0-9_-]+)/) || [])[1]) };
  syncBgmButton();
  updatePlayProceedButton();
  updateModeUi();
  syncNavigationButtons();
})();
