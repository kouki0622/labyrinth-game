(() => {
  const E = window.LabyrinthEngine;
  const S = window.LabyrinthSync;
  const DEFAULT_ROOM_CODE = "MAIN";
  const AUTO_DISSOLVE_MS = 10 * 60 * 1000;
  const FIXED_START = [0, 0];
  const FIXED_GOAL = [5, 5];

  const clientId = (() => {
    const key = "labyrinth_client_id";
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const created = `c_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    sessionStorage.setItem(key, created);
    return created;
  })();

  const $ = (id) => document.getElementById(id);
  const setHidden = (id, hidden) => $(id) && $(id).classList.toggle("hidden", hidden);
  const showScreen = (id) => {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    $(id) && $(id).classList.add("active");
  };

  function cloneCoord(coord, fallback = FIXED_START) {
    if (!Array.isArray(coord) || coord.length < 2) return [...fallback];
    const r = Number(coord[0]);
    const c = Number(coord[1]);
    return Number.isInteger(r) && Number.isInteger(c) ? [r, c] : [...fallback];
  }

  const sameCoord = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];
  const toWallSet = (walls) => (!walls ? new Set() : walls instanceof Set ? walls : new Set(walls));
  const getTurnOwner = (turn) => (Number(turn) % 2 === 0 ? "B" : "A");

  function getTokenSpriteClass(tokenText) {
    if (tokenText === "YOU" || tokenText === "A" || tokenText === "S") return "token-kaba";
    if (tokenText === "CPU" || tokenText === "B") return "token-ahiru";
    return "";
  }

  const state = {
    gameMode: "cpu", // "cpu" | "pvp"
    role: null, // "A" | "B" | "OBS"
    wallSet: new Set(),
    validatedMazeCode: "",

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

    status: "idle", // "idle" | "ongoing" | "win" | "lose" | "draw"
    turn: 0,
    cpuTurnActive: false,
    cpuAnimating: false,
    cpuAnimTimer: null,

    oppMaze: null,
    pos: [...FIXED_START],
    knownWalls: new Set(),
    revealOppWalls: false,
    reachedGoal: false,

    cpuMaze: null,
    cpuPos: [...FIXED_START],
    cpuKnownWalls: new Set(),
    cpuMoved: false,

    obsMazeA: null,
    obsMazeB: null,
    obsPosA: [...FIXED_START],
    obsPosB: [...FIXED_START],
    obsTurn: 0,
    obsCodeA: "",
    obsCodeB: "",
  };

  const isCpuMode = () => state.gameMode === "cpu";
  const isObserver = () => state.gameMode === "pvp" && state.role === "OBS";
  const isPlayer = (role = state.role) => state.gameMode === "pvp" && (role === "A" || role === "B");
  const getOpponentRole = (role = state.role) => (role === "A" ? "B" : role === "B" ? "A" : null);

  function getAuthoritativeTurn() {
    if (isCpuMode()) return Number(state.turn || 1);
    const dbTurn = state.roomData && Number.isFinite(Number(state.roomData.turn)) ? Number(state.roomData.turn) : null;
    return dbTurn !== null ? dbTurn : Number(state.turn || 1);
  }

  function isMyTurn() {
    if (state.status !== "ongoing" || state.isSendingMove) return false;
    if (isCpuMode()) return !state.cpuAnimating && state.cpuTurnActive;
    if (!isPlayer()) return false;
    if (state.roomData && state.roomData.status && state.roomData.status !== "ongoing" && state.roomData.status !== "setup") {
      return false;
    }
    return getTurnOwner(getAuthoritativeTurn()) === state.role;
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
      if ($("room-status")) $("room-status").textContent = `Firebase初期化エラー: ${err.message}`;
      return null;
    }
  }

  function clearCpuTimer() {
    if (state.cpuAnimTimer) {
      clearTimeout(state.cpuAnimTimer);
      state.cpuAnimTimer = null;
    }
    state.cpuAnimating = false;
  }

  function clearAutoDissolveTimer() {
    if (state.autoDissolveTimer) {
      clearTimeout(state.autoDissolveTimer);
      state.autoDissolveTimer = null;
    }
    state.autoDissolveKey = null;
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

  function resetLocalState(keepRole = false, keepMaze = false) {
    clearCpuTimer();
    clearAutoDissolveTimer();
    if (!keepRole) state.role = null;
    Object.assign(state, {
      waitingForOpponent: false,
      isSendingMove: false,
      oppMaze: null,
      pos: [...FIXED_START],
      knownWalls: new Set(),
      revealOppWalls: false,
      reachedGoal: false,
      cpuTurnActive: false,
      cpuMaze: null,
      cpuPos: [...FIXED_START],
      cpuKnownWalls: new Set(),
      cpuMoved: false,
      handledFinishKey: null,
      pendingFinishData: null,
      opponentSurrendered: false,
      obsMazeA: null,
      obsMazeB: null,
      obsPosA: [...FIXED_START],
      obsPosB: [...FIXED_START],
      obsTurn: 0,
      obsCodeA: "",
      obsCodeB: "",
      turn: 0,
      status: "idle",
    });
    if (!keepMaze) {
      state.validatedMazeCode = "";
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: 未検証";
    }
    if ($("btn-to-play")) {
      $("btn-to-play").disabled = !state.validatedMazeCode;
      $("btn-to-play").title = state.validatedMazeCode ? "" : "先に「検証して確定」を実行してください";
    }
    syncNavigationButtons();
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
    if ($("mode-description")) {
      $("mode-description").textContent = isCpuMode()
        ? "1人テスト用：役割分けなしで自分の迷路を作成してからCPU戦を始められます。"
        : "対人戦用：ルームに接続してから「プレイヤー A / B」または「観戦者」を選びます。";
    }
    setHidden("cpu-entry-panel", !isCpuMode());
    setHidden("pvp-entry-panel", isCpuMode());
    setHidden("role-select-box", isCpuMode() || !state.roomCode);
    document.querySelectorAll(".role-btn").forEach((b) => b.classList.toggle("active", b.dataset.role === state.role));
    updateSeatButtons(state.roomData && state.roomData.seats);
  }

  function formatFinishText(data) {
    if (!data) return "試合が終了しました。";
    if (data.reason === "surrender") return `プレイヤー ${data.surrenderedBy} が降参しました！プレイヤー ${data.winner} の勝利です。`;
    if (data.reason === "disconnect") return `プレイヤー ${data.surrenderedBy} が離脱しました！プレイヤー ${data.winner} の勝利です。`;
    return data.winner ? `プレイヤー ${data.winner} のゴールで勝利！` : "試合が終了しました。";
  }

  function syncNavigationButtons() {
    const isFinished = state.status === "win" || state.status === "lose" || state.status === "draw";
    const locked = isPlayer() && state.status === "ongoing" && !state.opponentSurrendered;
    setHidden("btn-back-title-setup", isPlayer() && !state.opponentSurrendered);
    setHidden("btn-back-title-play", locked);
    setHidden("btn-surrender", !isPlayer() || isFinished || state.opponentSurrendered);
    setHidden("btn-go-setup", isPlayer());

    const showEnd = Boolean(isFinished || state.opponentSurrendered) && (isCpuMode() || Boolean(state.pendingFinishData));
    setHidden("match-end-panel", !showEnd);
    if (showEnd && $("match-end-message")) {
      if (isCpuMode()) {
        $("match-end-message").textContent =
          state.status === "win"
            ? "ゴール到達！あなたの勝利です。「ルームへ戻る」または「タイトルへ戻る」を選んでください。"
            : state.status === "draw"
              ? "引き分けです。「ルームへ戻る」または「タイトルへ戻る」を選んでください。"
              : "CPUの勝利です。「ルームへ戻る」または「タイトルへ戻る」を選んでください。";
      } else {
        $("match-end-message").textContent = `${formatFinishText(state.pendingFinishData)} 「ルームへ戻る」または「タイトルへ戻る」を選んでください。`;
      }
    }
  }

  async function applyTitleReset(statusMessage, keepMaze = false) {
    resetLocalState(false, keepMaze);
    if (statusMessage && $("room-status")) $("room-status").textContent = statusMessage;
    updateModeUi();
    syncNavigationButtons();
    showScreen("screen-title");
  }

  const buildFixedMaze = (code) => ({ ...E.decodeMaze(code), start: [...FIXED_START], goal: [...FIXED_GOAL] });

  function scheduleAutoDissolve(data, finishKey, fallbackMs = Date.now()) {
    if (isCpuMode() || !state.roomCode || state.role !== (data?.winner || "A")) return;
    if (state.autoDissolveKey === finishKey && state.autoDissolveTimer) return;

    clearAutoDissolveTimer();
    state.autoDissolveKey = finishKey;
    const finishedAtMs = Number.isFinite(Number(data?.finishedAt)) && Number(data.finishedAt) > 0 ? Number(data.finishedAt) : fallbackMs;
    const remainingMs = Math.max(0, AUTO_DISSOLVE_MS - Math.max(0, Date.now() - finishedAtMs));

    const run = async () => {
      clearAutoDissolveTimer();
      if (isCpuMode() || state.roomData?.status !== "finished") return;
      const client = getSyncClient();
      if (!client?.dissolveRoom) return;
      state.isExitingIntentional = true;
      await disarmDisconnectForfeit();
      try {
        state.lastResetAt = await client.dissolveRoom(state.roomCode || DEFAULT_ROOM_CODE);
        await applyTitleReset("試合終了から10分が経過したため部屋を自動解散しました。", false);
      } finally {
        state.isExitingIntentional = false;
      }
    };

    if (remainingMs === 0) run();
    else state.autoDissolveTimer = setTimeout(run, remainingMs);
  }

  function startPvpMatchFromSnapshot(data) {
    const opp = getOpponentRole();
    if (!opp || !data?.mazes?.[opp] || !data?.readyForPlay?.[opp]) return false;

    state.oppMaze = buildFixedMaze(data.mazes[opp]);
    state.pos = [...FIXED_START];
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

    const owner = getTurnOwner(state.turn);
    if ($("play-status")) {
      $("play-status").textContent =
        owner === state.role
          ? `両者の迷路が揃いました！ターン ${state.turn}：あなたの番です。`
          : `両者の迷路が揃いました！ターン ${state.turn}：プレイヤー ${owner} の番です。`;
    }
    renderPlayBoards();
    showScreen("screen-play");
    return true;
  }

  function applyRoomSnapshot(data) {
    if (isCpuMode() || !E || !data) return;
    state.roomData = data;
    updateSeatButtons(data.seats);

    if (data.status === "setup" && Object.keys(data.mazes || {}).length === 0) {
      clearAutoDissolveTimer();
      if (state.oppMaze || state.obsMazeA || state.handledFinishKey) resetLocalState(true, false);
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
        if ($("play-status")) $("play-status").textContent = formatFinishText(data);
      }
      return;
    }

    if (!state.role) return;
    if (isPlayer() && state.waitingForOpponent) startPvpMatchFromSnapshot(data);

    if (isPlayer() && state.status === "ongoing") {
      const prevTurn = state.turn;
      const nextTurn = Number(data.turn || prevTurn || 1);
      state.turn = nextTurn;
      const owner = getTurnOwner(nextTurn);
      if ($("play-status") && nextTurn !== prevTurn) {
        $("play-status").textContent =
          owner === state.role ? `ターン ${nextTurn}：あなたの番です。` : `ターン ${nextTurn}：プレイヤー ${owner} の番です。`;
      }
    }

    if (isObserver()) {
      const mazes = data.mazes || {};
      const pos = data.positions || {};
      if (mazes.A && mazes.A !== state.obsCodeA) {
        state.obsMazeA = buildFixedMaze(mazes.A);
        state.obsCodeA = mazes.A;
      }
      if (mazes.B && mazes.B !== state.obsCodeB) {
        state.obsMazeB = buildFixedMaze(mazes.B);
        state.obsCodeB = mazes.B;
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
          token.className = `token ${tokenClass} ${getTokenSpriteClass(tokenText)}`.trim();
          token.textContent = tokenText || "";
          cell.appendChild(token);
        }
        el.appendChild(cell);
      }
    }
  }

  function renderPlayBoards() {
    const observer = isObserver();
    const cpu = isCpuMode();
    const gameOver = state.status === "win" || state.status === "lose" || state.status === "draw";
    const mineCard = $("card-board-mine");
    const oppCard = $("card-board-opp");
    [mineCard, oppCard].forEach((el) => el && el.classList.remove("turn-mine", "turn-opp"));

    if (observer) {
      renderBoard($("play-board-mine"), { wallSet: state.obsMazeA?.wallSet, pos: state.obsMazeA ? state.obsPosA : null, goal: FIXED_GOAL, tokenText: "A", showGoal: Boolean(state.obsMazeA) });
      renderBoard($("play-board-opp"), { wallSet: state.obsMazeB?.wallSet, pos: state.obsMazeB ? state.obsPosB : null, goal: FIXED_GOAL, tokenText: "B", tokenClass: "cpu", showGoal: Boolean(state.obsMazeB) });
      if ($("badge-board-mine")) $("badge-board-mine").textContent = "A";
      if ($("badge-board-opp")) $("badge-board-opp").textContent = "B";
      if ($("play-header")) $("play-header").textContent = `[PVP / 観戦] ターン ${state.obsTurn}`;
      return;
    }

    const oppRole = getOpponentRole();
    const reveal = Boolean((state.revealOppWalls || gameOver) && state.oppMaze);
    renderBoard($("play-board-mine"), {
      wallSet: reveal ? state.oppMaze.wallSet : state.knownWalls,
      pos: state.oppMaze ? cloneCoord(state.pos, FIXED_START) : null,
      goal: FIXED_GOAL,
      tokenText: cpu ? "YOU" : state.role || "P",
      showGoal: Boolean(state.oppMaze),
    });

    const roomPos = state.roomData?.positions?.[oppRole];
    const oppDisplayPos = cpu ? (state.cpuMoved ? state.cpuPos : [...FIXED_START]) : cloneCoord(roomPos, FIXED_START);
    renderBoard($("play-board-opp"), {
      wallSet: cpu && state.cpuMaze ? state.cpuMaze.wallSet : state.wallSet,
      pos: oppDisplayPos,
      goal: FIXED_GOAL,
      tokenText: cpu ? "CPU" : oppRole,
      tokenClass: "cpu",
      showGoal: true,
    });

    if (!gameOver && state.status === "ongoing") {
      if (isMyTurn()) {
        mineCard?.classList.add("turn-mine");
        if ($("badge-board-mine")) $("badge-board-mine").textContent = "あなたの番";
        if ($("badge-board-opp")) $("badge-board-opp").textContent = "待機";
      } else {
        oppCard?.classList.add("turn-opp");
        if ($("badge-board-mine")) $("badge-board-mine").textContent = "待機";
        if ($("badge-board-opp")) $("badge-board-opp").textContent = cpu ? "CPUの番" : "相手の番";
      }
    } else {
      if ($("badge-board-mine")) $("badge-board-mine").textContent = "終了";
      if ($("badge-board-opp")) $("badge-board-opp").textContent = "終了";
    }

    if ($("play-header")) $("play-header").textContent = `[${cpu ? "CPU" : `PVP / ${state.role || "-"}`}] ターン ${getAuthoritativeTurn()}`;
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

  function runCpuTurn() {
    clearCpuTimer();
    state.cpuAnimating = true;
    state.cpuTurnActive = false;
    renderPlayBoards();

    const visited = new Set([`${state.cpuPos[0]},${state.cpuPos[1]}`]);
    let steps = 0;

    const tick = () => {
      if (!isCpuMode() || state.status !== "ongoing") return clearCpuTimer();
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
      const pool = unvisited.length ? unvisited : candidates;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      state.cpuPos = cloneCoord(pick.step.nextPos);
      state.cpuMoved = true;
      visited.add(`${state.cpuPos[0]},${state.cpuPos[1]}`);
      steps += 1;
      renderPlayBoards();
      if (pick.step.reachedGoal || sameCoord(state.cpuPos, FIXED_GOAL)) {
        clearCpuTimer();
        state.status = state.reachedGoal ? "draw" : "lose";
        state.revealOppWalls = true;
        syncNavigationButtons();
        if ($("play-status")) $("play-status").textContent = state.reachedGoal ? "引き分け！" : "CPUの勝利！";
        return renderPlayBoards();
      }
      state.cpuAnimTimer = setTimeout(tick, 190);
    };

    state.cpuAnimTimer = setTimeout(tick, 190);
  }

  async function returnToTitleFromScreen() {
    if (isPlayer() && state.status === "ongoing" && !state.opponentSurrendered) return;
    clearCpuTimer();
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    try {
      if (client && state.roomCode && state.role) await client.releaseSeat(state.roomCode, state.role, clientId);
    } catch (_) {}
    await applyTitleReset(null, true);
    state.isExitingIntentional = false;
  }

  const onClick = (id, fn) => $(id) && $(id).addEventListener("click", fn);

  onClick("btn-toggle-bgm", toggleBgm);
  onClick("btn-back-title-setup", returnToTitleFromScreen);
  onClick("btn-back-title-play", returnToTitleFromScreen);
  onClick("btn-end-return-title", returnToTitleFromScreen);

  onClick("btn-cpu-setup", () => {
    resetLocalState(false, true);
    if ($("setup-role-label")) $("setup-role-label").textContent = "CPU対戦の迷路作成";
    renderSetupBoard();
    showScreen("screen-setup");
  });

  onClick("btn-connect-pvp", async () => {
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
        applyTitleReset("部屋が解散・初期化されました。", false);
        return;
      }
      if (data.resetAt) state.lastResetAt = data.resetAt;
      applyRoomSnapshot(data);
    });
  });

  onClick("btn-refresh-boards", async () => {
    if (!isCpuMode() && state.roomCode) {
      const latest = await getSyncClient()?.fetchRoomSnapshot?.(state.roomCode);
      if (latest) applyRoomSnapshot(latest);
      if (state.waitingForOpponent) {
        if ($("wait-opp-role-label")) $("wait-opp-role-label").textContent = `プレイヤー ${state.role || "-"}`;
        showScreen("screen-wait-opp");
      }
    }
    if (document.querySelector(".screen.active")?.id === "screen-setup") renderSetupBoard();
    else renderPlayBoards();
  });

  onClick("btn-dissolve-room", async () => {
    if (!window.confirm("本当に部屋を解散しますか？")) return;
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    try {
      if (client) state.lastResetAt = await client.dissolveRoom(state.roomCode || DEFAULT_ROOM_CODE);
      await applyTitleReset("部屋を解散しました。", false);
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
    await applyTitleReset(null, false);
    state.isExitingIntentional = false;
  });

  onClick("btn-end-return-room", async () => {
    if (isCpuMode()) {
      resetLocalState(false, true);
      updateModeUi();
      renderSetupBoard();
      return showScreen("screen-setup");
    }
    const winner = state.pendingFinishData?.winner;
    const client = getSyncClient();
    state.isExitingIntentional = true;
    await disarmDisconnectForfeit();
    if (client && state.roomCode && state.role === winner) await client.resetRoomForRematch(state.roomCode);
    if (client && state.roomCode && state.role) await client.releaseSeat(state.roomCode, state.role, clientId);
    await applyTitleReset(null, false);
    state.isExitingIntentional = false;
  });

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".mode-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      state.gameMode = tab.dataset.gameMode;
      if (isCpuMode()) state.role = null;
      updateModeUi();
      syncNavigationButtons();
    });
  });

  document.querySelectorAll(".role-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (isCpuMode() || !state.roomCode) return;
      const role = btn.dataset.role;
      const client = getSyncClient();
      if (client) {
        const claim = await client.claimSeat(state.roomCode, role, clientId);
        if (!claim.ok) {
          if ($("room-status")) $("room-status").textContent = `プレイヤー ${role} は入室中です。`;
          return;
        }
        if (role === "A" && state.roomData?.status === "finished") await client.resetRoomForRematch(state.roomCode);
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

  onClick("btn-validate-export", async () => {
    const walls = Array.from(state.wallSet).map((k) => E.parseWallKey(k));
    const res = E.validateMaze([...FIXED_START], [...FIXED_GOAL], walls);
    if ($("setup-errors")) $("setup-errors").textContent = res.errors.join("\n");
    if (!res.ok) {
      if ($("bfs-status")) $("bfs-status").textContent = "BFS: NG";
      return;
    }
    if ($("bfs-status")) $("bfs-status").textContent = "BFS: OK";
    const code = E.encodeMaze({ start: [...FIXED_START], goal: [...FIXED_GOAL], wallSet: new Set(state.wallSet) });
    state.validatedMazeCode = code;
    if ($("btn-to-play")) $("btn-to-play").disabled = false;
    history.replaceState(null, "", `#maze=${code}`);

    const client = getSyncClient();
    if (client && isPlayer() && state.roomCode) {
      await client.saveMaze(state.roomCode, state.role, code);
      await client.saveMazeMeta(state.roomCode, state.role, { start: [...FIXED_START], goal: [...FIXED_GOAL] });
      await client.updatePosition(state.roomCode, state.role, [...FIXED_START]);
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
    setHidden("cpu-controls", isObserver() || !isCpuMode());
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
    const cpuMaze = E.generateRandomMaze(E.GRID_SIZE, E.REQUIRED_WALLS, [...FIXED_START], [...FIXED_GOAL]);
    Object.assign(state, {
      oppMaze: buildFixedMaze(E.encodeMaze({ ...cpuMaze, start: [...FIXED_START], goal: [...FIXED_GOAL] })),
      pos: [...FIXED_START],
      knownWalls: new Set(),
      revealOppWalls: false,
      reachedGoal: false,
      cpuMaze: buildFixedMaze(state.validatedMazeCode),
      cpuPos: [...FIXED_START],
      cpuKnownWalls: new Set(),
      cpuMoved: false,
      turn: 1,
      cpuTurnActive: true,
      status: "ongoing",
    });
    syncNavigationButtons();
    if ($("play-status")) $("play-status").textContent = "ターン1：あなたの番です。";
    renderPlayBoards();
  });

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!isMyTurn() || !state.oppMaze) return;
      const dir = btn.dataset.dir;
      const step = E.stepOneCell(state.pos, state.oppMaze, dir, state.knownWalls);
      if (step.hitBoundary) return;

      state.isSendingMove = true;
      try {
        if (!isCpuMode()) {
          const client = getSyncClient();
          const latest = client?.fetchRoomSnapshot ? await client.fetchRoomSnapshot(state.roomCode) : null;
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

        if (step.hitWall) {
          if (isCpuMode()) {
            runCpuTurn();
          } else {
            const client = getSyncClient();
            if (client && state.roomCode && isPlayer()) {
              state.turn = await client.advanceTurnAfterHit(state.roomCode, state.turn, state.role, { dir, pos: state.pos, hit: true });
            }
            if ($("play-status")) $("play-status").textContent = `壁に衝突！ターン ${state.turn}：相手の番です。`;
            renderPlayBoards();
          }
          return;
        }

        state.pos = cloneCoord(step.nextPos, FIXED_START);
        if (!isCpuMode() && isPlayer()) {
          await getSyncClient()?.updatePosition?.(state.roomCode, state.role, state.pos);
        }

        if (step.reachedGoal || sameCoord(state.pos, FIXED_GOAL)) {
          state.reachedGoal = true;
          state.status = "win";
          state.revealOppWalls = true;
          if (isCpuMode()) {
            state.cpuTurnActive = false;
            clearCpuTimer();
            syncNavigationButtons();
            if ($("play-status")) $("play-status").textContent = "ゴール到達！あなたの勝利です！";
            renderPlayBoards();
          } else {
            const finishedAt = Date.now();
            state.pendingFinishData = { winner: state.role, finishedAt, reason: "goal" };
            await disarmDisconnectForfeit();
            syncNavigationButtons();
            if ($("play-status")) $("play-status").textContent = `ゴール到達！プレイヤー ${state.role} の勝利！`;
            renderPlayBoards();
            if (isPlayer()) await getSyncClient()?.finishMatch?.(state.roomCode, state.role, state.pos, state.turn);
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
  if ($("btn-to-play")) $("btn-to-play").disabled = !state.validatedMazeCode;
  updateModeUi();
  syncNavigationButtons();
})();
