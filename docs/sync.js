(() => {
  const firebaseConfig = {
    apiKey: "AIzaSyCyH3DEHJ4AIyFYH1rtcYu6pJBSzPJ8jC4",
    authDomain: "labyrinth-game-cc8d4.firebaseapp.com",
    databaseURL: "https://labyrinth-game-cc8d4-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "labyrinth-game-cc8d4",
    storageBucket: "labyrinth-game-cc8d4.firebasestorage.app",
    messagingSenderId: "240932999121",
    appId: "1:240932999121:web:65fc80099c355e1e699af0",
    measurementId: "G-SCYKQRWRVV",
  };

  function createFirebaseSync() {
    if (!window.firebase) {
      throw new Error("Firebase SDK が読み込まれていません。");
    }
    if (!firebase.apps.length) {
      firebase.initializeApp(firebaseConfig);
    }
    const db = firebase.database();
    const roomRef = (code) => db.ref(`rooms/${code.trim().toUpperCase()}`);

    function buildInitialRoomPayload(resetAt = Date.now()) {
      return {
        createdAt: Date.now(),
        resetAt,
        turn: 1,
        status: "setup",
        winner: null,
        reason: null,
        surrenderedBy: null,
        finishedAt: null,
        mazes: {},
        mazesMeta: {},
        readyForPlay: { A: false, B: false },
        moves: {},
        positions: { A: [0, 0], B: [0, 0] },
        seats: { A: null, B: null, observers: {} },
      };
    }

    return {
      async ensureRoom(code) {
        const ref = roomRef(code);
        const snap = await ref.get();
        if (!snap.exists()) {
          await ref.set(buildInitialRoomPayload());
        }
      },

      async fetchRoomSnapshot(code) {
        const snap = await roomRef(code).get();
        return snap.exists() ? snap.val() : null;
      },

      async dissolveRoom(code) {
        const ref = roomRef(code);
        const resetAt = Date.now();
        await ref.remove();
        await ref.set(buildInitialRoomPayload(resetAt));
        return resetAt;
      },

      async claimSeat(code, role, clientId) {
        if (role === "OBS") {
          await roomRef(code).child(`seats/observers/${clientId}`).set({
            joinedAt: Date.now(),
          });
          return { ok: true, role: "OBS" };
        }

        const seatRef = roomRef(code).child(`seats/${role}`);
        const result = await seatRef.transaction((current) => {
          if (!current || current.clientId === clientId) {
            return { clientId, updatedAt: Date.now() };
          }
          return;
        });

        if (!result.committed) {
          return { ok: false, reason: "occupied" };
        }
        return { ok: true, role };
      },

      async releaseSeat(code, role, clientId) {
        if (!role || !clientId) return;
        if (role === "OBS") {
          await roomRef(code).child(`seats/observers/${clientId}`).remove();
          return;
        }
        const seatRef = roomRef(code).child(`seats/${role}`);
        await seatRef.transaction((current) => {
          if (current && current.clientId === clientId) {
            return null;
          }
          return current;
        });
      },

      saveMaze(code, role, encodedMaze) {
        return roomRef(code).child(`mazes/${role}`).set(encodedMaze);
      },

      saveMazeMeta(code, role, meta) {
        return roomRef(code).child(`mazesMeta/${role}`).set(meta);
      },

      setPlayerReady(code, role, ready = true) {
        return roomRef(code).child(`readyForPlay/${role}`).set(Boolean(ready));
      },

      updatePosition(code, role, pos) {
        return roomRef(code).update({
          [`positions/${role}`]: pos,
        });
      },

      submitMove(code, turn, role, movePayload) {
        return roomRef(code).child(`moves/${turn}/${role}`).set(movePayload);
      },

      async advanceTurnAfterHit(code, turn, role, movePayload) {
        const nextTurn = Number(turn) + 1;
        await roomRef(code).child(`moves/${turn}/${role}`).set(movePayload);
        await roomRef(code).update({ turn: nextTurn });
        return nextTurn;
      },

      finishMatch(code, winnerRole, positions, turn) {
        return roomRef(code).update({
          status: "finished",
          winner: winnerRole,
          reason: "goal",
          surrenderedBy: null,
          positions,
          turn,
          finishedAt: Date.now(),
        });
      },

      surrenderMatch(code, loserRole, winnerRole, reason = "surrender") {
        return roomRef(code).update({
          status: "finished",
          winner: winnerRole,
          reason,
          surrenderedBy: loserRole,
          finishedAt: Date.now(),
        });
      },

      async armDisconnectForfeit(code, loserRole, winnerRole) {
        if (!code || (loserRole !== "A" && loserRole !== "B")) return null;
        const ref = roomRef(code);
        const disconnectRef = ref.onDisconnect();
        await disconnectRef.update({
          status: "finished",
          winner: winnerRole,
          reason: "disconnect",
          surrenderedBy: loserRole,
          finishedAt: firebase.database.ServerValue.TIMESTAMP,
        });
        return disconnectRef;
      },

      async cancelDisconnectForfeit(disconnectRef) {
        if (!disconnectRef) return;
        try {
          await disconnectRef.cancel();
        } catch (_) {
          // 無視
        }
      },

      resetRoomForRematch(code) {
        return roomRef(code).update({
          status: "setup",
          winner: null,
          reason: null,
          surrenderedBy: null,
          finishedAt: null,
          turn: 1,
          mazes: {},
          mazesMeta: {},
          readyForPlay: { A: false, B: false },
          moves: {},
          positions: { A: [0, 0], B: [0, 0] },
        });
      },

      commitTurnResult(code, nextTurn, positions, status) {
        return roomRef(code).update({ turn: nextTurn, positions, status });
      },

      subscribe(code, onData) {
        const ref = roomRef(code);
        const handler = (snap) => onData(snap.val());
        ref.on("value", handler);
        return () => ref.off("value", handler);
      },
    };
  }

  window.LabyrinthSync = { createFirebaseSync };
})();
