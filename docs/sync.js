(() => {
  // For Firebase JS SDK v7.20.0 and later, measurementId is optional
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

    return {
      async ensureRoom(code) {
        const ref = roomRef(code);
        const snap = await ref.get();
        if (!snap.exists()) {
          await ref.set({
            createdAt: Date.now(),
            turn: 1,
            status: "setup",
            mazes: {},
            moves: {},
            positions: { A: [0, 0], B: [0, 0] },
          });
        }
      },
      saveMaze(code, role, encodedMaze) {
        return roomRef(code).child(`mazes/${role}`).set(encodedMaze);
      },
      submitMove(code, turn, role, movePayload) {
        return roomRef(code).child(`moves/${turn}/${role}`).set(movePayload);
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
