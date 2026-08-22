const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },
  // 高速な連続パケットを遅延なく即時処理するための設定
  pingTimeout: 20000,
  pingInterval: 10000,
  maxHttpBufferSize: 1e8 // 100MB
});

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

// Memory cache for rooms: { [roomId]: { strokes: Array, saveTimer: NodeJS.Timeout|null } }
const roomCache = {};

// Helper to get safe file path
function getSafeFileName(roomId, ext) {
  const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `room_${safeRoomId}.${ext}`;
}

// Load room strokes (Memory-first with Persistent JSON fallback)
function getRoomData(roomId) {
  const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (roomCache[safeRoomId]) {
    return roomCache[safeRoomId];
  }

  const strokesFileName = getSafeFileName(safeRoomId, 'json');
  const strokesPath = path.join(DATA_DIR, strokesFileName);

  let strokes = [];
  if (fs.existsSync(strokesPath)) {
    try {
      const data = fs.readFileSync(strokesPath, 'utf8');
      strokes = JSON.parse(data);
    } catch (err) {
      console.error(`Failed to read strokes data for room ${safeRoomId}:`, err);
    }
  }

  roomCache[safeRoomId] = { strokes, saveTimer: null };
  return roomCache[safeRoomId];
}

// Non-blocking Debounced File Persistence (ノンブロッキング・非同期保存)
function scheduleSaveRoomStrokes(roomId) {
  const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
  const roomData = getRoomData(safeRoomId);

  if (roomData.saveTimer) {
    clearTimeout(roomData.saveTimer);
  }

  // 150msの静止後、またはバックグラウンドで非同期書き込み（イベントループを絶対にブロックしない）
  roomData.saveTimer = setTimeout(() => {
    roomData.saveTimer = null;
    const strokesPath = path.join(DATA_DIR, getSafeFileName(safeRoomId, 'json'));
    fs.writeFile(strokesPath, JSON.stringify(roomData.strokes), 'utf8', (err) => {
      if (err) console.error(`Failed to async save strokes for room ${safeRoomId}:`, err);
    });
  }, 150);
}

// WebSocket Connection Logic
io.on('connection', (socket) => {
  let currentRoom = null;

  // Join Room (非同期安全なjoin処理)
  socket.on('join-room', (roomId) => {
    if (!roomId) return;
    
    const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeRoomId) return;

    if (currentRoom) {
      socket.leave(currentRoom);
    }

    currentRoom = safeRoomId;
    socket.join(safeRoomId);

    // Send complete stroke history from memory
    const roomData = getRoomData(safeRoomId);
    socket.emit('history', {
      strokes: roomData.strokes
    });
  });

  // Broadcast real-time drawing step (即時中継)
  socket.on('draw-step', (data) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('draw-step', data);
  });

  // Broadcast stroke cancellation (ピンチ操作等でのストローク破棄を他端末へ即時同期)
  socket.on('cancel-stroke', () => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('cancel-stroke');
  });

  // Save and broadcast completed stroke (即時ブロードキャスト + 非同期保存)
  socket.on('draw-stroke', (stroke) => {
    if (!currentRoom) {
      console.warn(`[Server] draw-stroke received but socket ${socket.id} has no currentRoom!`);
      return;
    }

    const roomData = getRoomData(currentRoom);
    
    // 重複防止
    if (!roomData.strokes.some(s => s.id === stroke.id)) {
      roomData.strokes.push(stroke);
      scheduleSaveRoomStrokes(currentRoom);
    }

    // 他のクライアントへ即時（遅延ゼロで）ブロードキャスト
    socket.to(currentRoom).emit('draw-stroke', stroke);
  });

  // Cursor movements
  socket.on('cursor-move', (data) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('cursor-move', {
      userId: socket.id,
      ...data
    });
  });

  socket.on('cursor-remove', (data) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('cursor-remove', {
      userId: socket.id
    });
  });

  // Clear Canvas (All strokes)
  socket.on('clear-canvas', () => {
    if (!currentRoom) return;

    const roomData = getRoomData(currentRoom);
    roomData.strokes = [];
    scheduleSaveRoomStrokes(currentRoom);

    io.in(currentRoom).emit('clear-canvas');
    console.log(`Canvas completely cleared in room: ${currentRoom}`);
  });

  // Undo Last Stroke
  socket.on('undo-stroke', () => {
    if (!currentRoom) return;

    const roomData = getRoomData(currentRoom);
    if (roomData.strokes.length > 0) {
      const removed = roomData.strokes.pop();
      scheduleSaveRoomStrokes(currentRoom);
      
      io.in(currentRoom).emit('undo-stroke', {
        strokeId: removed.id,
        strokes: roomData.strokes
      });
    }
  });

  socket.on('disconnect', () => {
    if (currentRoom) {
      socket.to(currentRoom).emit('cursor-remove', { userId: socket.id });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
