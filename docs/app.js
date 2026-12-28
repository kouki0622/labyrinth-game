(() => {
  const E = window.LabyrinthEngine;
  const S = window.LabyrinthSync;
  const DEFAULT_ROOM_CODE = "MAIN";
  const AUTO_DISSOLVE_AFTER_FINISH_MS = 10 * 60 * 1000;

  function getClientId() {
    const key = "labyrinth_client_id";
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = `c_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
      sessionStorage.setItem(key, id);
    }
    return id;
  }

  const clientId = getClientId();

  function cloneCoord(coord, fallback = [0, 0]) {
    if (!Array.isArray(coord) || coord.length < 2) return [...fallback];
    const r = Number(coord[0]);
    const c = Number(coord[1]);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return [...fallback];
    return [r, c];
  }

  const state = {
    gameMode: "cpu", // "cpu" | "pvp"
    role: null, // pvp用: "A" | "B" | "OBS"
    setupMode: "start", // "start" | "goal" | "wall"
    myMaze: {
      start: [0, 0],
      goal: [5, 5],
      wallSet: new Set(),
    },
    validatedMazeCode: "",
    validatedMeta: null, // { start, goal }
    waitingForOpponent: false,
    cpuMode: false,
    cpuAnimating: false,
    cpuAnimTimer: null,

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
    handledOppMoveKey: null,
    lastOppMazeCode: "",
    lastObsMazeA: "",
    lastObsMazeB: "",
    isExitingIntentional: false,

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
    cpuMoved: false,

    turn: 0,
    status: "idle",

    obsMazeA: null,
    obsMazeB: null,
    obsPosA: [0, 0],
    obsPosB: [0, 0],
    obsTurn: 0,
  };

  const $ = (id) => document.getElementById(id);

  function toWallSet(walls) {
    if (!walls) return new Set();
    if (walls instanceof Set) return walls;
    return new Set(walls);
  }

  function setHidden(id, hidden) {
    const el = $(id);
    if (!el) return;
    el.classList.toggle("hidden", hidden);
  }

  function showScreen(id) {
    document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
    const target = $(id);
    if (target) target.classList.add("active");
  }

  function isObserverRole() {
    return state.gameMode === "pvp" && state.role === "OBS";
  }

  function isPlayerRole(role = state.role) {
    return state.gameMode === "pvp" && (role === "A" || role === "B");
  }

  function getOpponentRole(role = state.role) {
    if (role === "A") return "B";
    if (role === "B") return "A";
    return null;
  }

  function getSetupTitleText() {
    if (state.gameMode === "cpu") return "CPU対戦の迷路作成";
    if (state.role) return `プレイヤー ${state.role} の迷路作成`;
    return "迷路作成";
  }

  function invalidateMazeValidation(reasonText = "BFS: 未検証") {
    state.validatedMazeCode = "";
    state.validatedMeta = null;
    const bfs = $("bfs-status");
    if (bfs) bfs.textContent = reasonText;
  }

  function updatePlayProceedButton() {
    const btn = $("btn-to-play");
    if (!btn) return;
    const isVerified = Boolean(state.validatedMazeCode);
    btn.disabled = !isVerified;
    btn.title = isVerified ? "" : "先に「検証して確定」を実行してください";
  }

  function updateSeatButtons(seats) {
    const safeSeats = seats || {};
    ["A", "B"].forEach((role) => {
      const btn = document.querySelector(`.role-btn[data-role="${role}"]`);
      if (!btn) return;
      const occupant = safeSeats[role];
      const takenByOther = Boolean(occupant && occupant.clientId && occupant.clientId !== clientId);
      btn.disabled = takenByOther;
      btn.textContent = takenByOther ? `プレイヤー ${role}（入室中）` : `プレイヤー ${role}`;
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

    document.querySelectorAll(".role-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.role === state.role);
    });
    updateSeatButtons(state.roomData && state.roomData.seats);
  }

  function syncMatchEndPanel() {
    const canReturnByOpponentSurrender =
      state.gameMode === "pvp" && Boolean(state.opponentSurrendered && state.pendingFinishData);
    setHidden("match-end-panel", !canReturnByOpponentSurrender);
    const msgEl = $("match-end-message");
    if (canReturnByOpponentSurrender && msgEl) {
      msgEl.textContent = `${formatFinishText(state.pendingFinishData)} 「ルームへ戻る」または「タイトルへ戻る」を選んでください。`;
    }
  }

  function syncNavigationButtons() {
    const isPvpPlayer = isPlayerRole();
    const lockTitleForPvpPlayer = isPvpPlayer && !state.opponentSurrendered;

    setHidden("btn-back-title-setup", lockTitleForPvpPlayer);
    setHidden("btn-back-title-play", lockTitleForPvpPlayer);
    setHidden("btn-surrender", !isPvpPlayer || state.opponentSurrendered);
    setHidden("btn-go-setup", isPvpPlayer);
    syncMatchEndPanel();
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

  function shouldScheduleAutoDissolve(data) {
    if (state.gameMode !== "pvp" || !state.roomCode) return false;
    const winner = data && data.winner ? data.winner : null;
    if (winner && state.role) {
      return state.role === winner;
    }
    return state.role === "A";
  }

  function scheduleAutoDissolveAfterFinish(data, finishKey, fallbackFinishedAtMs = null) {
    if (!shouldScheduleAutoDissolve(data)) return;
    if (state.autoDissolveKey === finishKey && state.autoDissolveTimer) return;

    clearAutoDissolveTimer();

    const rawFinishedAt = data && data.finishedAt ? Number(data.finishedAt) : NaN;
    const finishedAtMs = Number.isFinite(rawFinishedAt) && rawFinishedAt > 0
      ? rawFinishedAt
      : (fallbackFinishedAtMs || Date.now());
    const elapsedMs = Math.max(0, Date.now() - finishedAtMs);
    const remainingMs = Math.max(0, AUTO_DISSOLVE_AFTER_FINISH_MS - elapsedMs);

    const targetRoomCode = state.roomCode || DEFAULT_ROOM_CODE;
    state.autoDissolveKey = finishKey;

    const runDissolve = async () => {
      clearAutoDissolveTimer();
      if (state.gameMode !== "pvp") return;
      const currentRoom = state.roomData;
      if (currentRoom && currentRoom.status !== "finished") return;

      const client = getSyncClient();
      if (!client || typeof client.dissolveRoom !== "function") return;

      state.isExitingIntentional = true;
      await disarmDisconnectForfeit();
      try {
        const resetAt = await client.dissolveRoom(targetRoomCode);
        state.lastResetAt = resetAt;
        state.roomCode = targetRoomCode;
        resetLocalMatchState(false, false);
        const statusEl = $("room-status");
        if (statusEl) {
          statusEl.textContent = "試合終了から10分が経過したため部屋を自動解散しました。";
        }
        updateModeUi();
        syncNavigationButtons();
        showScreen("screen-title");
      } catch (_) {
        // 無視
      } finally {
        state.isExitingIntentional = false;
      }
    };

    if (remainingMs === 0) {
      runDissolve();
    } else {
      state.autoDissolveTimer = setTimeout(runDissolve, remainingMs);
    }
  }

  async function disarmDisconnectForfeit() {
    const client = getSyncClient();
    if (client && typeof client.cancelDisconnectForfeit === "function" && state.disconnectForfeitRef) {
      await client.cancelDisconnectForfeit(state.disconnectForfeitRef);
    }
    state.disconnectForfeitRef = null;
  }

  async function armDisconnectForfeitIfNeeded() {
    await disarmDisconnectForfeit();
    const client = getSyncClient();
    if (!client || typeof client.armDisconnectForfeit !== "function") return;
    if (!isPlayerRole() || !state.roomCode) return;
    const oppRole = getOpponentRole();
    if (!oppRole) return;
    try {
      state.disconnectForfeitRef = await client.armDisconnectForfeit(state.roomCode, state.role, oppRole);
    } catch (_) {
      // 無視
    }
  }

  function clearCpuAnimTimer() {
    if (state.cpuAnimTimer) {
      clearTimeout(state.cpuAnimTimer);
      state.cpuAnimTimer = null;
    }
    state.cpuAnimating = false;
  }

  function clearCpuState() {
    clearCpuAnimTimer();
    state.cpuMode = false;
    state.cpuMaze = null;
    state.cpuPos = cloneCoord(state.myMaze.start);
    state.cpuKnownWalls = new Set();
    state.cpuReachedGoal = false;
    state.cpuMoved = false;
  }

  function resetLocalMatchState(keepRole = false, keepMaze = false) {
    clearCpuState();
    clearAutoDissolveTimer();
    if (!keepRole) {
      state.role = null;
    }
    state.waitingForOpponent = false;
    state.oppMaze = null;
    state.pos = cloneCoord(state.myMaze.start);
    state.knownWalls = new Set();
    state.revealOppWalls = false;
    state.turnActive = false;
    state.reachedGoal = false;
    state.handledFinishKey = null;
    state.pendingFinishData = null;
    state.opponentSurrendered = false;
    state.handledOppMoveKey = null;
    state.lastOppMazeCode = "";
    state.lastObsMazeA = "";
    state.lastObsMazeB = "";
    state.turn = 0;
    state.status = "idle";
    if (!keepMaze) {
      state.validatedMazeCode = "";
      state.validatedMeta = null;
      invalidateMazeValidation("BFS: 未検証");
    }
    state.obsMazeA = null;
    state.obsMazeB = null;
    state.obsPosA = [0, 0];
    state.obsPosB = [0, 0];
    state.obsTurn = 0;
    updatePlayProceedButton();
    syncNavigationButtons();
  }

  async function releaseCurrentSeat() {
    await disarmDisconnectForfeit();
    const client = getSyncClient();
    if (client && state.roomCode && state.role) {
      try {
        await client.releaseSeat(state.roomCode, state.role, clientId);
      } catch (_) {
        // 無視
      }
    }
    state.role = null;
  }

  async function exitAfterMatchEnd(targetScreen, message = null) {
    const finishData = state.pendingFinishData;
    const winnerRole = finishData && finishData.winner ? finishData.winner : null;

    state.isExitingIntentional = true;
    clearAutoDissolveTimer();
    await disarmDisconnectForfeit();

    const client = getSyncClient();
    if (client && state.roomCode && winnerRole && state.role === winnerRole) {
      try {
        await client.resetRoomForRematch(state.roomCode);
      } catch (_) {
        // 無視
      }
    }

    await releaseCurrentSeat();
    resetLocalMatchState(false, false);
    state.gameMode = "pvp";
    document.querySelectorAll(".mode-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.gameMode === "pvp");
    });

    const statusEl = $("room-status");
    if (statusEl) {
      statusEl.textContent =
        message ||
        (finishData
          ? `${formatFinishText(finishData)} もう一度役割を選んでください。`
          : "試合が終了しました。役割を選び直してください。");
    }
    updateModeUi();
    syncNavigationButtons();
    showScreen(targetScreen || "screen-title");
    state.isExitingIntentional = false;
  }

  async function triggerSurrender(reason = "surrender", skipConfirm = false) {
    if (!isPlayerRole()) {
      await releaseCurrentSeat();
      resetLocalMatchState(false, false);
      updateModeUi();
      syncNavigationButtons();
      showScreen("screen-title");
      return;
    }

    if (!skipConfirm) {
      const ok = window.confirm("降参しますか？\n相手の勝利となり、ルームに戻ります。");
      if (!ok) return;
    }

    const loserRole = state.role;
    const winnerRole = getOpponentRole(loserRole);
    const client = getSyncClient();

    state.isExitingIntentional = true;
    clearAutoDissolveTimer();
    await disarmDisconnectForfeit();

    if (client && state.roomCode && winnerRole) {
      try {
        await client.surrenderMatch(state.roomCode, loserRole, winnerRole, reason);
      } catch (_) {
        // 無視
      }
    }

    await releaseCurrentSeat();
    resetLocalMatchState(false, false);

    const statusEl = $("room-status");
    if (statusEl) {
      statusEl.textContent = `プレイヤー ${loserRole} が降参しました。プレイヤー ${winnerRole} の勝利です。`;
    }
    updateModeUi();
    syncNavigationButtons();
    showScreen("screen-title");
    state.isExitingIntentional = false;
  }

  async function connectDefaultRoom() {
    const code = DEFAULT_ROOM_CODE;
    const statusEl = $("room-status");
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
      await client.ensureRoom(code);
      state.roomCode = code;
      if (statusEl) statusEl.textContent = "接続済み（役割を選んでください）";
      updateModeUi();

      state.unsubscribeRoom = client.subscribe(code, (data) => {
        if (!data) return;

        if (data.resetAt && state.lastResetAt && data.resetAt !== state.lastResetAt) {
          state.lastResetAt = data.resetAt;
          state.roomData = data;
          clearAutoDissolveTimer();
          disarmDisconnectForfeit();
          resetLocalMatchState(false, false);
          const status = $("room-status");
          if (status) status.textContent = "部屋が解散・初期化されました。役割を選び直してください。";
          updateModeUi();
          syncNavigationButtons();
          showScreen("screen-title");
          return;
        }
        if (data.resetAt) {
          state.lastResetAt = data.resetAt;
        }

        state.roomData = data;
        updateSeatButtons(data.seats);
        applyRoomSnapshot(data);
      });
    } catch (err) {
      if (statusEl) statusEl.textContent = `接続エラー: ${err.message}`;
    }
  }

  async function dissolveCurrentRoom() {
    const statusEl = $("room-status");
    const ok = window.confirm(
      "本当に部屋を解散しますか？\n現在の席（A/B/観戦者）・迷路・進行状況がすべて初期化されます。"
    );
    if (!ok) return;

    state.isExitingIntentional = true;
    clearAutoDissolveTimer();
    await disarmDisconnectForfeit();

    const client = getSyncClient();
    if (!client) {
      resetLocalMatchState(false, false);
      state.roomCode = "";
      if (statusEl) statusEl.textContent = "未接続";
      updateModeUi();
      syncNavigationButtons();
      showScreen("screen-title");
      state.isExitingIntentional = false;
      return;
    }

    try {
      const resetAt = await client.dissolveRoom(state.roomCode || DEFAULT_ROOM_CODE);
      state.lastResetAt = resetAt;
      state.roomCode = DEFAULT_ROOM_CODE;
      resetLocalMatchState(false, false);
      if (statusEl) statusEl.textContent = "部屋を解散しました。役割を選び直してください。";
      updateModeUi();
      syncNavigationButtons();
      showScreen("screen-title");
    } catch (err) {
      if (statusEl) statusEl.textContent = `解散エラー: ${err.message}`;
    } finally {
      state.isExitingIntentional = false;
    }
  }

  async function refreshCurrentScreen() {
    const statusEl = $("play-status");
    const prevTurn = state.turn;
    const prevTurnActive = state.turnActive;
    let recoveredTurn = false;

    if (state.gameMode === "pvp" && state.roomCode) {
      const client = getSyncClient();
      if (client && typeof client.fetchRoomSnapshot === "function") {
        try {
          const latest = await client.fetchRoomSnapshot(state.roomCode);
          if (latest) {
            state.roomData = latest;
            updateSeatButtons(latest.seats);
            applyRoomSnapshot(latest);

            const oppRole = getOpponentRole();
            const moves = latest.moves || {};
            if (oppRole && state.status === "ongoing" && !state.turnActive) {
              const turnEntries = Object.entries(moves)
                .map(([t, entry]) => [Number(t), entry])
                .filter(([t, entry]) => Number.isFinite(t) && entry && typeof entry === "object")
                .sort((a, b) => a[0] - b[0]);

              for (const [moveTurn, entry] of turnEntries) {
                const oppMove = entry[oppRole];
                if (!oppMove || !oppMove.hit) continue;
                const moveKey = `${moveTurn}:${oppRole}:${oppMove.dir}:${oppMove.pos ? oppMove.pos.join(",") : ""}`;
                if (moveKey !== state.handledOppMoveKey) {
                  state.handledOppMoveKey = moveKey;
                  state.turn = Math.max(state.turn || 1, moveTurn + 1);
                  state.turnActive = true;
                  recoveredTurn = true;
                }
              }
            }
          }
        } catch (_) {
          // 無視
        }
      }
      if (state.waitingForOpponent) {
        enterWaitOpponentScreen();
      }
    }

    const activeScreen = document.querySelector(".screen.active");
    if (activeScreen && activeScreen.id === "screen-setup") {
      renderSetupBoard();
    } else if (activeScreen && activeScreen.id === "screen-play") {
      renderPlayBoards();
      if (statusEl) {
        if (recoveredTurn) {
          statusEl.textContent = `更新で相手（${getOpponentRole()}）の壁衝突を反映しました！ターン ${state.turn}：あなたの番です。`;
        } else if (state.turn !== prevTurn || state.turnActive !== prevTurnActive) {
          statusEl.textContent = state.turnActive
            ? `最新状態に更新しました。ターン ${state.turn}：あなたの番です。`
            : `最新状態に更新しました。ターン ${state.turn}：相手の番を待っています。`;
        }
      }
    }
  }

  function formatFinishText(data) {
    if (!data) return "試合が終了しました。";
    const winnerRole = data.winner || null;
    const surrenderedBy = data.surrenderedBy || null;
    if (data.reason === "surrender" && surrenderedBy && winnerRole) {
      return `プレイヤー ${surrenderedBy} が降参しました！プレイヤー ${winnerRole} の勝利です。`;
    }
    if (data.reason === "disconnect" && surrenderedBy && winnerRole) {
      return `プレイヤー ${surrenderedBy} が離脱（降参扱い）しました！プレイヤー ${winnerRole} の勝利です。`;
    }
    return winnerRole ? `プレイヤー ${winnerRole} のゴールで終了！` : "試合が終了しました。";
  }

  function buildMazeWithMeta(code, meta) {
    const decoded = E.decodeMaze(code);
    const start = cloneCoord(meta && meta.start, decoded.start);
    const goal = cloneCoord(meta && meta.goal, decoded.goal);
    return {
      ...decoded,
      start,
      goal,
    };
  }

  function enterWaitOpponentScreen() {
    const roleLabel = $("wait-opp-role-label");
    if (roleLabel) roleLabel.textContent = `プレイヤー ${state.role || "-"}`;
    const statusEl = $("wait-opp-status");
    const oppRole = getOpponentRole();
    if (statusEl) {
      statusEl.textContent = `相手の迷路生成を待っています。（プレイヤー ${oppRole || "相手"} の確定待ち）`;
    }
    showScreen("screen-wait-opp");
  }

  function startPvpMatchFromSnapshot(data) {
    const oppRole = getOpponentRole();
    if (!oppRole) return false;
    const mazes = data.mazes || {};
    const mazesMeta = data.mazesMeta || {};
    const readyForPlay = data.readyForPlay || {};

    if (!mazes[oppRole] || !readyForPlay[oppRole]) {
      return false;
    }

    const builtOppMaze = buildMazeWithMeta(mazes[oppRole], mazesMeta[oppRole] || null);
    state.oppMaze = builtOppMaze;
    state.lastOppMazeCode = mazes[oppRole];
    state.pos = cloneCoord(builtOppMaze.start);
    state.knownWalls = new Set();
    state.revealOppWalls = false;
    state.reachedGoal = false;
    state.handledOppMoveKey = null;
    state.turn = data.turn || 1;
    state.turnActive = state.role === "A";
    state.status = "ongoing";
    state.waitingForOpponent = false;

    syncNavigationButtons();
    setHidden("cpu-controls", true);
    setHidden("pvp-controls", false);
    setHidden("dpad-box", false);

    const statusEl = $("play-status");
    if (statusEl) {
      statusEl.textContent = state.turnActive
        ? `両者の迷路が揃いました！ターン ${state.turn}：あなたの番です（相手迷路 S=${builtOppMaze.start}）。`
        : `両者の迷路が揃いました！ターン ${state.turn}：相手の番です（相手迷路 S=${builtOppMaze.start}）。`;
    }
    renderPlayBoards();
    showScreen("screen-play");
    return true;
  }

  function applyRoomSnapshot(data) {
    if (state.gameMode !== "pvp" || !E) return;
    clearCpuState();

    const mazes = data.mazes || {};
    const mazesMeta = data.mazesMeta || {};
    const positions = data.positions || {};
    const moves = data.moves || {};

    if (data.status === "setup" && Object.keys(mazes).length === 0) {
      clearAutoDissolveTimer();
      const hadMatchState = Boolean(
        state.oppMaze ||
          state.obsMazeA ||
          state.obsMazeB ||
          state.handledOppMoveKey ||
          state.handledFinishKey ||
          state.opponentSurrendered
      );
      if (hadMatchState) {
        resetLocalMatchState(true, false);
        const statusEl = $("play-status");
        if (statusEl) statusEl.textContent = "次の試合の準備中です。迷路を確定してください。";
      }
    }

    if (data.status === "finished") {
      const finishKey = `${data.finishedAt || "no-ts"}:${data.winner || ""}:${data.reason || ""}:${data.surrenderedBy || ""}`;
      scheduleAutoDissolveAfterFinish(data, finishKey);

      if (finishKey !== state.handledFinishKey) {
        state.handledFinishKey = finishKey;
        state.pendingFinishData = { ...data };
        state.waitingForOpponent = false;
        disarmDisconnectForfeit();

        const winnerRole = data.winner || null;
        const finishText = formatFinishText(data);
        const isMyWin = Boolean(winnerRole && state.role === winnerRole);
        const isSurrenderFinish = data.reason === "surrender" || data.reason === "disconnect";

        state.status = isMyWin ? "win" : "lose";
        state.revealOppWalls = true;
        state.turnActive = false;
        state.opponentSurrendered = Boolean(isSurrenderFinish && (isMyWin || isObserverRole()));

        syncNavigationButtons();
        renderPlayBoards();
        showScreen("screen-play");

        const playStatus = $("play-status");
        if (playStatus) {
          playStatus.textContent = state.opponentSurrendered
            ? `${finishText} 画面上部のパネルから「ルームへ戻る」または「タイトルへ戻る」を選んでください。`
            : `${finishText} 「ルームへ戻る」または「タイトルへ戻る」を選んでください。`;
        }
      }
      return;
    }

    if (!state.role) return;

    const oppRole = getOpponentRole();

    if (isPlayerRole() && state.waitingForOpponent) {
      startPvpMatchFromSnapshot(data);
    }

    if (oppRole && state.status === "ongoing") {
      const turnEntries = Object.entries(moves)
        .map(([t, entry]) => [Number(t), entry])
        .filter(([t, entry]) => Number.isFinite(t) && entry && typeof entry === "object")
        .sort((a, b) => a[0] - b[0]);

      let pickedNewHit = false;
      for (const [moveTurn, entry] of turnEntries) {
        const oppMove = entry[oppRole];
        if (!oppMove || !oppMove.hit) continue;
        const moveKey = `${moveTurn}:${oppRole}:${oppMove.dir}:${oppMove.pos ? oppMove.pos.join(",") : ""}`;
        if (moveKey !== state.handledOppMoveKey) {
          state.handledOppMoveKey = moveKey;
          state.turn = Math.max(state.turn || 1, moveTurn + 1);
          state.turnActive = true;
          pickedNewHit = true;
        }
      }

      if (pickedNewHit) {
        const statusEl = $("play-status");
        if (statusEl) {
          statusEl.textContent = `相手（${oppRole}）が壁に衝突！ターン ${state.turn}：あなたの番です。`;
        }
      } else if (data.turn && Number(data.turn) > Number(state.turn || 0)) {
        state.turn = Number(data.turn);
      }
    }

    if (isObserverRole()) {
      try {
        if (mazes.A && mazes.A !== state.lastObsMazeA) {
          const builtA = buildMazeWithMeta(mazes.A, mazesMeta.A || null);
          state.obsMazeA = builtA;
          state.lastObsMazeA = mazes.A;
          if (!Array.isArray(positions.A)) state.obsPosA = cloneCoord(builtA.start);
        }
        if (mazes.B && mazes.B !== state.lastObsMazeB) {
          const builtB = buildMazeWithMeta(mazes.B, mazesMeta.B || null);
          state.obsMazeB = builtB;
          state.lastObsMazeB = mazes.B;
          if (!Array.isArray(positions.B)) state.obsPosB = cloneCoord(builtB.start);
        }
        if (Array.isArray(positions.A)) state.obsPosA = cloneCoord(positions.A);
        if (Array.isArray(positions.B)) state.obsPosB = cloneCoord(positions.B);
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

  function updateTurnVisualIndicator(observer, isGameOver) {
    const mineCard = $("card-board-mine");
    const oppCard = $("card-board-opp");
    const badgeMine = $("badge-board-mine");
    const badgeOpp = $("badge-board-opp");

    [mineCard, oppCard].forEach((el) => {
      if (!el) return;
      el.classList.remove("turn-mine", "turn-opp");
    });

    if (observer) {
      if (badgeMine) badgeMine.textContent = "A";
      if (badgeOpp) badgeOpp.textContent = "B";
      return;
    }

    if (isGameOver || state.status !== "ongoing") {
      if (badgeMine) badgeMine.textContent = "終了";
      if (badgeOpp) badgeOpp.textContent = "終了";
      return;
    }

    const useCpu = state.gameMode === "cpu" && state.cpuMode;
    const isMyTurn = useCpu ? !state.cpuAnimating && state.turnActive : Boolean(state.turnActive);
    if (isMyTurn) {
      if (mineCard) mineCard.classList.add("turn-mine");
      if (badgeMine) badgeMine.textContent = "あなたの番";
      if (badgeOpp) badgeOpp.textContent = "待機";
    } else {
      if (oppCard) oppCard.classList.add("turn-opp");
      if (badgeMine) badgeMine.textContent = "待機";
      if (badgeOpp) badgeOpp.textContent = useCpu ? "CPUの番" : "相手の番";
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

    const wallCount = $("wall-count");
    if (wallCount) {
      wallCount.textContent = `壁: ${safeWalls.size} / ${E.REQUIRED_WALLS}`;
    }
    updatePlayProceedButton();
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
    invalidateMazeValidation("BFS: 未検証（変更あり）");
    const errs = $("setup-errors");
    if (errs) errs.textContent = "";
    renderSetupBoard();
  }

  function renderPlayBoards() {
    const observer = isObserverRole();
    const useCpu = state.gameMode === "cpu" && state.cpuMode;

    if (!observer) {
      const isGameOver = state.status === "win" || state.status === "lose" || state.status === "draw";
      const shouldReveal = Boolean((state.revealOppWalls || isGameOver) && state.oppMaze);

      // 左：自分が攻略する盤面（相手が設定した start/goal を使用）
      const oppStart = state.oppMaze ? cloneCoord(state.oppMaze.start) : null;
      const oppGoal = state.oppMaze ? cloneCoord(state.oppMaze.goal) : null;

      // 右：相手（またはCPU）が攻略する盤面（自分が設定した start/goal を使用）
      const oppRole = getOpponentRole();
      const myMeta =
        state.roomData && state.roomData.mazesMeta && state.role
          ? state.roomData.mazesMeta[state.role]
          : null;
      const myStart = cloneCoord(
        myMeta && myMeta.start,
        cloneCoord(state.validatedMeta && state.validatedMeta.start, state.myMaze.start)
      );
      const myGoal = cloneCoord(
        myMeta && myMeta.goal,
        cloneCoord(state.validatedMeta && state.validatedMeta.goal, state.myMaze.goal)
      );

      const titleMine = $("title-board-mine");
      const titleOpp = $("title-board-opp");
      if (titleMine) {
        const suffix = oppStart && oppGoal ? ` (S:${oppStart}→G:${oppGoal})` : "";
        titleMine.textContent = (shouldReveal ? "自分が攻略中（全壁公開）" : "自分が攻略中") + suffix;
      }
      if (titleOpp) {
        const base = useCpu ? "CPUが攻略中" : "相手が攻略中";
        titleOpp.textContent = `${base} (S:${myStart}→G:${myGoal})`;
      }

      const mineWalls = shouldReveal ? state.oppMaze.wallSet : state.knownWalls;
      const mineToken = state.gameMode === "cpu" ? "YOU" : state.role || "P";

      renderBoard($("play-board-mine"), {
        wallSet: mineWalls,
        pos: state.oppMaze ? cloneCoord(state.pos, oppStart || [0, 0]) : null,
        goal: oppGoal,
        tokenText: mineToken,
        showGoal: Boolean(state.oppMaze),
      });

      const roomMoves = state.roomData && state.roomData.moves ? state.roomData.moves : {};
      const oppHasMovedInRoom =
        oppRole &&
        Object.values(roomMoves).some((turnEntry) => turnEntry && typeof turnEntry === "object" && turnEntry[oppRole]);
      const roomPos =
        state.roomData && state.roomData.positions && oppRole ? state.roomData.positions[oppRole] : null;

      const oppBoardWalls = useCpu
        ? state.cpuMaze
          ? state.cpuMaze.wallSet
          : new Set()
        : state.myMaze.wallSet;

      const oppBoardPos = useCpu
        ? state.cpuMaze
          ? state.cpuMoved
            ? cloneCoord(state.cpuPos, myStart)
            : myStart
          : null
        : oppHasMovedInRoom && Array.isArray(roomPos)
          ? cloneCoord(roomPos, myStart)
          : myStart;

      renderBoard($("play-board-opp"), {
        wallSet: oppBoardWalls,
        pos: oppBoardPos,
        goal: myGoal,
        tokenText: useCpu ? "CPU" : oppRole,
        tokenClass: "cpu",
        showGoal: true,
      });

      updateTurnVisualIndicator(false, isGameOver);

      const header = $("play-header");
      if (header) {
        const modeLabel = state.gameMode === "cpu" ? "CPU" : `PVP / ${state.role || "-"}`;
        header.textContent = `[${modeLabel}] ターン ${state.turn}`;
      }
    } else {
      const titleMine = $("title-board-mine");
      const titleOpp = $("title-board-opp");
      if (titleMine) {
        titleMine.textContent = state.obsMazeA
          ? `プレイヤー A (S:${state.obsMazeA.start}→G:${state.obsMazeA.goal})`
          : "プレイヤー A の盤面";
      }
      if (titleOpp) {
        titleOpp.textContent = state.obsMazeB
          ? `プレイヤー B (S:${state.obsMazeB.start}→G:${state.obsMazeB.goal})`
          : "プレイヤー B の盤面";
      }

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

      updateTurnVisualIndicator(true, false);

      const header = $("play-header");
      if (header) {
        header.textContent = `[PVP / 観戦] ターン ${state.obsTurn}`;
      }
    }
  }

  function enterSetupScreen() {
    clearCpuAnimTimer();
    syncNavigationButtons();
    const label = $("setup-role-label");
    if (label) label.textContent = getSetupTitleText();
    renderSetupBoard();
    showScreen("screen-setup");
  }

  async function enterPlayScreen() {
    const observer = isObserverRole();
    if (!observer && !state.validatedMazeCode) {
      const errs = $("setup-errors");
      if (errs) {
        errs.textContent = "対戦画面へ進む前に「検証して確定」を実行し、BFS: OK にしてください。";
      }
      updatePlayProceedButton();
      return;
    }

    if (isPlayerRole()) {
      const client = getSyncClient();
      if (client && state.roomCode && typeof client.setPlayerReady === "function") {
        try {
          await client.setPlayerReady(state.roomCode, state.role, true);
        } catch (_) {
          // 無視
        }
      }
      const latestData = state.roomData || {};
      if (!startPvpMatchFromSnapshot(latestData)) {
        state.waitingForOpponent = true;
        enterWaitOpponentScreen();
      }
      return;
    }

    syncNavigationButtons();
    setHidden("cpu-controls", observer || state.gameMode !== "cpu");
    setHidden("pvp-controls", true);
    setHidden("dpad-box", observer);

    const statusEl = $("play-status");
    if (statusEl && observer) {
      statusEl.textContent = "観戦モード：A/Bの進行を待機中です。";
    } else if (statusEl && state.gameMode === "cpu") {
      statusEl.textContent = "「CPUとテスト対戦を開始」を押してください。";
    }
    renderPlayBoards();
    showScreen("screen-play");
  }

  function pickCpuNextDir(pos, maze, visited) {
    const dirs = ["U", "D", "L", "R"];
    const candidates = [];
    for (const d of dirs) {
      const step = E.stepOneCell(pos, maze, d, state.cpuKnownWalls);
      if (!step.hitWall && !step.hitBoundary) {
        const key = `${step.nextPos[0]},${step.nextPos[1]}`;
        candidates.push({ dir: d, nextPos: step.nextPos, reachedGoal: step.reachedGoal, visited: visited.has(key) });
      }
    }
    if (!candidates.length) return null;
    const unvisited = candidates.filter((c) => !c.visited);
    const pool = unvisited.length ? unvisited : candidates;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function runCpuTurnStepByStep() {
    if (state.gameMode !== "cpu" || !state.cpuMode || !state.cpuMaze || !E) return;

    clearCpuAnimTimer();
    state.cpuAnimating = true;
    state.turnActive = false;

    const statusEl = $("play-status");
    if (statusEl) statusEl.textContent = `ターン ${state.turn}：CPUが移動中...`;
    renderPlayBoards();

    const visited = new Set([`${state.cpuPos[0]},${state.cpuPos[1]}`]);
    let stepsTaken = 0;
    const maxStepsPerTurn = 6;

    const tick = () => {
      if (state.gameMode !== "cpu" || state.status !== "ongoing") {
        clearCpuAnimTimer();
        renderPlayBoards();
        return;
      }

      if (stepsTaken >= maxStepsPerTurn) {
        finishCpuTurn(false);
        return;
      }

      const choice = pickCpuNextDir(state.cpuPos, state.cpuMaze, visited);
      if (!choice) {
        finishCpuTurn(false);
        return;
      }

      state.cpuPos = cloneCoord(choice.nextPos, state.cpuPos);
      state.cpuMoved = true;
      visited.add(`${state.cpuPos[0]},${state.cpuPos[1]}`);
      stepsTaken += 1;
      renderPlayBoards();

      if (choice.reachedGoal) {
        state.cpuReachedGoal = true;
        finishCpuTurn(true);
        return;
      }

      state.cpuAnimTimer = setTimeout(tick, 190);
    };

    state.cpuAnimTimer = setTimeout(tick, 190);
  }

  function finishCpuTurn(cpuHitGoal) {
    clearCpuAnimTimer();
    const statusEl = $("play-status");

    if (state.reachedGoal && cpuHitGoal) {
      state.status = "draw";
      state.revealOppWalls = true;
      if (statusEl) statusEl.textContent = "引き分け（同ターン到達）！相手の全壁を公開しました。";
    } else if (state.reachedGoal) {
      state.status = "win";
      state.revealOppWalls = true;
      if (statusEl) statusEl.textContent = "あなたの勝利！相手の全壁を公開しました。";
    } else if (cpuHitGoal) {
      state.status = "lose";
      state.revealOppWalls = true;
      if (statusEl) statusEl.textContent = "CPUの勝利！相手の全壁を公開しました。";
    } else {
      state.turn += 1;
      state.turnActive = true;
      if (statusEl) statusEl.textContent = `ターン ${state.turn}：あなたの手番です。`;
    }

    renderPlayBoards();
  }

  function getDeltaForDir(dir) {
    if (dir === "U") return [-1, 0];
    if (dir === "D") return [1, 0];
    if (dir === "L") return [0, -1];
    if (dir === "R") return [0, 1];
    return [0, 0];
  }

  function isOutsideGrid(pos) {
    if (!Array.isArray(pos) || pos.length < 2) return true;
    const [r, c] = pos;
    return r < 0 || r >= E.GRID_SIZE || c < 0 || c >= E.GRID_SIZE;
  }

  function loadMazeFromHash(hashText = location.hash) {
    if (!E) throw new Error("エンジンが未初期化です。");
    const match = String(hashText || "").match(/maze=([A-Za-z0-9_-]+)/);
    if (!match) return null;
    return E.decodeMaze(match[1]);
  }

  function onClick(id, handler) {
    const el = $(id);
    if (el) el.addEventListener("click", handler);
  }

  onClick("btn-cpu-setup", () => {
    state.role = null;
    enterSetupScreen();
  });

  onClick("btn-connect-pvp", () => {
    connectDefaultRoom();
  });

  onClick("btn-dissolve-room", () => {
    dissolveCurrentRoom();
  });

  onClick("btn-refresh-boards", () => {
    refreshCurrentScreen();
  });

  onClick("btn-surrender", () => {
    triggerSurrender("surrender", false);
  });

  onClick("btn-end-return-room", () => {
    exitAfterMatchEnd("screen-title", "相手が降参しました。ルームで次の役割を選んでください。");
  });

  onClick("btn-end-return-title", () => {
    exitAfterMatchEnd("screen-title", "相手が降参しました。タイトルへ戻りました。");
  });

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", async () => {
      document.querySelectorAll(".mode-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const nextMode = tab.dataset.gameMode;
      if (state.gameMode === "pvp" && nextMode !== "pvp") {
        if (isPlayerRole() && state.status === "ongoing" && !state.opponentSurrendered) {
          await triggerSurrender("surrender", true);
        } else {
          await releaseCurrentSeat();
        }
      }
      if (nextMode === "pvp") {
        clearCpuState();
      }
      state.gameMode = nextMode;
      if (state.gameMode === "cpu") {
        state.role = null;
      }
      updateModeUi();
      syncNavigationButtons();
    });
  });

  document.querySelectorAll(".role-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.gameMode !== "pvp" || !state.roomCode) return;
      clearCpuState();
      const requestedRole = btn.dataset.role;
      const client = getSyncClient();
      const statusEl = $("room-status");

      if (client) {
        try {
          const claim = await client.claimSeat(state.roomCode, requestedRole, clientId);
          if (!claim.ok) {
            if (statusEl) {
              statusEl.textContent = `プレイヤー ${requestedRole} は既に別の人が入っています。`;
            }
            updateSeatButtons(state.roomData && state.roomData.seats);
            return;
          }

          if (requestedRole === "A" && state.roomData && state.roomData.status === "finished") {
            await client.resetRoomForRematch(state.roomCode);
          }
        } catch (err) {
          if (statusEl) statusEl.textContent = `席確保エラー: ${err.message}`;
          return;
        }
      }

      state.role = requestedRole;
      if (isPlayerRole()) {
        await armDisconnectForfeitIfNeeded();
      } else {
        await disarmDisconnectForfeit();
      }
      if (statusEl) {
        statusEl.textContent =
          requestedRole === "OBS" ? "観戦者として入室しました" : `プレイヤー ${requestedRole} として入室しました`;
      }
      updateModeUi();
      syncNavigationButtons();
      if (isObserverRole()) {
        enterPlayScreen();
      } else {
        enterSetupScreen();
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
    if (!E) return;
    const prevStart = cloneCoord(state.myMaze.start);
    const prevGoal = cloneCoord(state.myMaze.goal);
    const generated = E.generateRandomMaze(E.GRID_SIZE, E.REQUIRED_WALLS, prevStart, prevGoal);
    state.myMaze = {
      start: cloneCoord(generated && generated.start, prevStart),
      goal: cloneCoord(generated && generated.goal, prevGoal),
      wallSet: toWallSet(generated && generated.wallSet),
    };
    invalidateMazeValidation("BFS: 未検証（ランダム配置）");
    const errs = $("setup-errors");
    if (errs) errs.textContent = "";
    renderSetupBoard();
  });

  onClick("btn-clear-walls", () => {
    state.myMaze.wallSet.clear();
    invalidateMazeValidation("BFS: 未検証（壁クリア）");
    const errs = $("setup-errors");
    if (errs) errs.textContent = "";
    renderSetupBoard();
  });

  onClick("btn-validate-export", async () => {
    if (!E) return;
    const bfs = $("bfs-status");
    const errs = $("setup-errors");
    try {
      const start = cloneCoord(state.myMaze.start);
      const goal = cloneCoord(state.myMaze.goal);
      const walls = Array.from(state.myMaze.wallSet).map((k) => E.parseWallKey(k));
      const res = E.validateMaze(start, goal, walls);
      if (errs) errs.textContent = res.errors.join("\n");
      if (!res.ok) {
        invalidateMazeValidation("BFS: NG");
        updatePlayProceedButton();
        return;
      }
      if (bfs) bfs.textContent = "BFS: OK";
      const code = E.encodeMaze({
        start,
        goal,
        wallSet: new Set(state.myMaze.wallSet),
      });
      state.validatedMazeCode = code;
      state.validatedMeta = { start, goal };
      updatePlayProceedButton();
      history.replaceState(null, "", `#maze=${code}`);

      const client = getSyncClient();
      if (client && state.gameMode === "pvp" && state.roomCode && isPlayerRole()) {
        await client.saveMaze(state.roomCode, state.role, code);
        if (typeof client.saveMazeMeta === "function") {
          await client.saveMazeMeta(state.roomCode, state.role, {
            start: [...start],
            goal: [...goal],
          });
        }
        await client.updatePosition(state.roomCode, state.role, [...start]);
        if (errs) {
          errs.textContent = `検証OK！S(${start[0]},${start[1]}) → G(${goal[0]},${goal[1]}) を送信しました。`;
        }
      } else if (errs) {
        errs.textContent = `検証OK！S(${start[0]},${start[1]}) → G(${goal[0]},${goal[1]}) で確定しました。`;
      }
    } catch (err) {
      invalidateMazeValidation("BFS: ERR");
      updatePlayProceedButton();
      if (errs) errs.textContent = err.message;
    }
  });

  onClick("btn-to-play", () => enterPlayScreen());
  onClick("btn-go-setup", () => {
    if (isPlayerRole()) return;
    enterSetupScreen();
  });
  onClick("btn-go-setup-cpu", () => enterSetupScreen());

  onClick("btn-start-cpu", () => {
    if (!E || state.gameMode !== "cpu") return;
    clearCpuAnimTimer();
    const statusEl = $("play-status");
    try {
      if (!state.validatedMazeCode) {
        if (statusEl) {
          statusEl.textContent = "未検証の迷路では開始できません。「迷路作成に戻る」から検証して確定してください。";
        }
        return;
      }

      const myStart = cloneCoord(state.validatedMeta && state.validatedMeta.start, state.myMaze.start);
      const myGoal = cloneCoord(state.validatedMeta && state.validatedMeta.goal, state.myMaze.goal);
      const playerMaze = buildMazeWithMeta(state.validatedMazeCode, { start: myStart, goal: myGoal });

      const cpuMaze = E.generateRandomMaze();
      const cpuStart = cloneCoord(cpuMaze.start);
      const cpuGoal = cloneCoord(cpuMaze.goal);

      state.cpuMode = true;
      state.oppMaze = { ...cpuMaze, start: cpuStart, goal: cpuGoal };
      state.pos = cloneCoord(cpuStart);
      state.knownWalls = new Set();
      state.revealOppWalls = false;
      state.reachedGoal = false;

      state.cpuMaze = { ...playerMaze, start: myStart, goal: myGoal };
      state.cpuPos = cloneCoord(myStart);
      state.cpuKnownWalls = new Set();
      state.cpuReachedGoal = false;
      state.cpuMoved = false;

      state.turn = 1;
      state.turnActive = true;
      state.status = "ongoing";
      if (statusEl) {
        statusEl.textContent = `ターン1：あなたの番です（CPUは (${myStart[0]},${myStart[1]}) から開始）。`;
      }
      renderPlayBoards();
    } catch (err) {
      if (statusEl) statusEl.textContent = `開始エラー: ${err.message}`;
    }
  });

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.cpuAnimating) return;
      if (!E || !state.oppMaze || state.status !== "ongoing" || !state.turnActive) return;

      const dir = btn.dataset.dir;
      const [dr, dc] = getDeltaForDir(dir);
      const candidatePos = [state.pos[0] + dr, state.pos[1] + dc];

      if (isOutsideGrid(candidatePos)) {
        return;
      }

      const res = E.stepOneCell(state.pos, state.oppMaze, dir, state.knownWalls);

      if (res.hitBoundary) {
        return;
      }

      if (res.hitWall) {
        state.turnActive = false;
        renderPlayBoards();
        if (state.gameMode === "cpu" && state.cpuMode) {
          runCpuTurnStepByStep();
        } else {
          const client = getSyncClient();
          if (client && state.roomCode && isPlayerRole()) {
            await client.submitMove(state.roomCode, state.turn, state.role, {
              dir,
              pos: state.pos,
              hit: true,
            });
          }
          state.turn += 1;
          state.turnActive = false;
          const statusEl = $("play-status");
          if (statusEl) statusEl.textContent = `壁に衝突！ターン ${state.turn}：相手の番を待っています。`;
          renderPlayBoards();
        }
        return;
      }

      state.pos = cloneCoord(res.nextPos, state.pos);

      if (state.gameMode === "pvp") {
        const client = getSyncClient();
        if (client && state.roomCode && isPlayerRole()) {
          try {
            await client.updatePosition(state.roomCode, state.role, state.pos);
          } catch (_) {
            // 無視
          }
        }
      }

      if (res.reachedGoal) {
        state.reachedGoal = true;
        if (state.gameMode === "cpu" && state.cpuMode) {
          runCpuTurnStepByStep();
        } else {
          const finishedAtMs = Date.now();
          state.status = "win";
          state.revealOppWalls = true;
          state.turnActive = false;
          await disarmDisconnectForfeit();
          syncNavigationButtons();
          const statusEl = $("play-status");
          if (statusEl) statusEl.textContent = `プレイヤー ${state.role} の勝利！`;
          renderPlayBoards();

          const client = getSyncClient();
          if (client && state.roomCode && isPlayerRole()) {
            try {
              await client.finishMatch(state.roomCode, state.role, state.pos, state.turn);
            } catch (_) {
              // 無視
            }
          }
          scheduleAutoDissolveAfterFinish(
            { winner: state.role, finishedAt: finishedAtMs },
            `${finishedAtMs}:${state.role}:goal:`,
            finishedAtMs
          );
        }
      } else {
        renderPlayBoards();
      }
    });
  });

  onClick("btn-back-title-setup", async () => {
    clearCpuAnimTimer();
    if (state.opponentSurrendered && state.pendingFinishData) {
      await exitAfterMatchEnd("screen-title", "相手が降参しました。タイトルへ戻りました。");
      return;
    }
    if (isPlayerRole()) {
      await triggerSurrender("surrender", false);
      return;
    }
    if (state.gameMode === "pvp") {
      await releaseCurrentSeat();
      updateModeUi();
    }
    syncNavigationButtons();
    showScreen("screen-title");
  });

  onClick("btn-back-title-play", async () => {
    clearCpuAnimTimer();
    if (state.opponentSurrendered && state.pendingFinishData) {
      await exitAfterMatchEnd("screen-title", "相手が降参しました。タイトルへ戻りました。");
      return;
    }
    if (isPlayerRole()) {
      await triggerSurrender("surrender", false);
      return;
    }
    if (state.gameMode === "pvp") {
      await releaseCurrentSeat();
      updateModeUi();
    }
    syncNavigationButtons();
    showScreen("screen-title");
  });

  window.addEventListener("pagehide", () => {
    clearCpuAnimTimer();
    clearAutoDissolveTimer();
    if (state.isExitingIntentional || state.opponentSurrendered) return;
    if (isPlayerRole()) {
      const loserRole = state.role;
      const winnerRole = getOpponentRole(loserRole);
      const client = getSyncClient();
      if (client && state.roomCode && winnerRole) {
        client.surrenderMatch(state.roomCode, loserRole, winnerRole, "disconnect").catch(() => {});
      }
      releaseCurrentSeat();
    } else if (state.gameMode === "pvp") {
      releaseCurrentSeat();
    }
  });

  window.LabyrinthApp = { loadMazeFromHash };

  updatePlayProceedButton();
  updateModeUi();
  syncNavigationButtons();
})();
