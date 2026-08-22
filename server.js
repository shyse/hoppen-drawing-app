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
  }
});

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

// Serve saved room images from data directory (elder tablet downloads png natively)
app.use('/data', express.static(DATA_DIR));

// Memory cache for rooms: { [roomId]: { hasImage: boolean, imageUrl: string, diffStrokes: Array } }
const roomCache = {};

// Helper to get safe file path
function getSafeFileName(roomId, ext) {
  const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `room_${safeRoomId}.${ext}`;
}

// Load room data (image state and diff strokes)
function getRoomData(roomId) {
  if (roomCache[roomId]) {
    return roomCache[roomId];
  }

  const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
  const imageFileName = getSafeFileName(safeRoomId, 'png');
  const imagePath = path.join(DATA_DIR, imageFileName);
  
  const diffFileName = getSafeFileName(safeRoomId, 'json');
  const diffPath = path.join(DATA_DIR, diffFileName);

  const hasImage = fs.existsSync(imagePath);
  // Add query param timestamp to bypass browser caching when image updates
  const imageUrl = hasImage ? `/data/${imageFileName}?t=${Date.now()}` : null;

  let diffStrokes = [];
  if (fs.existsSync(diffPath)) {
    try {
      const data = fs.readFileSync(diffPath, 'utf8');
      diffStrokes = JSON.parse(data);
    } catch (err) {
      console.error(`Failed to read diff data for room ${roomId}:`, err);
    }
  }

  roomCache[roomId] = {
    hasImage,
    imageUrl,
    diffStrokes
  };

  return roomCache[roomId];
}

// Save diff strokes JSON
function saveRoomDiffStrokes(roomId, diffStrokes) {
  const data = getRoomData(roomId);
  data.diffStrokes = diffStrokes;
  
  const diffPath = path.join(DATA_DIR, getSafeFileName(roomId, 'json'));
  try {
    fs.writeFileSync(diffPath, JSON.stringify(diffStrokes, null, 2), 'utf8');
  } catch (err) {
    console.error(`Failed to save diff data for room ${roomId}:`, err);
  }
}

// Save Base64 Image to PNG file
function saveRoomImage(roomId, base64Data) {
  const data = getRoomData(roomId);
  const imageFileName = getSafeFileName(roomId, 'png');
  const imagePath = path.join(DATA_DIR, imageFileName);

  try {
    // Strip the data URL prefix to get raw base64 bytes
    const base64Bytes = base64Data.replace(/^data:image\/png;base64,/, "");
    fs.writeFileSync(imagePath, base64Bytes, 'base64');
    
    // Reset memory cache and clear the diff strokes JSON file
    data.hasImage = true;
    data.imageUrl = `/data/${imageFileName}?t=${Date.now()}`;
    data.diffStrokes = [];

    const diffPath = path.join(DATA_DIR, getSafeFileName(roomId, 'json'));
    if (fs.existsSync(diffPath)) {
      fs.unlinkSync(diffPath); // Delete diff JSON since it is merged
    }
    
    console.log(`Canvas merged and saved as image for room: ${roomId}`);
  } catch (err) {
    console.error(`Failed to save canvas image for room ${roomId}:`, err);
  }
}

// WebSocket Connection Logic
io.on('connection', (socket) => {
  let currentRoom = null;

  console.log(`Client connected: ${socket.id}`);

  // Join Room
  socket.on('join-room', (roomId) => {
    if (!roomId) return;
    
    const safeRoomId = roomId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeRoomId) return;

    if (currentRoom) {
      socket.leave(currentRoom);
    }

    currentRoom = safeRoomId;
    socket.join(safeRoomId);
    console.log(`Client ${socket.id} joined room: ${safeRoomId}`);

    // Load and send hybrid state to the newly joined client
    const roomData = getRoomData(safeRoomId);
    socket.emit('history', {
      hasImage: roomData.hasImage,
      imageUrl: roomData.imageUrl,
      diffStrokes: roomData.diffStrokes
    });
  });

  // Broadcast drawing steps (real-time, not saved to file)
  socket.on('draw-step', (data) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('draw-step', data);
  });

  // Save complete stroke (on pointer up)
  socket.on('draw-stroke', (stroke) => {
    if (!currentRoom) return;

    const roomData = getRoomData(currentRoom);
    roomData.diffStrokes.push(stroke);
    saveRoomDiffStrokes(currentRoom, roomData.diffStrokes);

    // Broadcast the completed stroke to everyone else
    socket.to(currentRoom).emit('draw-stroke', stroke);
  });

  // Merge entire Canvas to PNG image and reset diff list
  socket.on('merge-canvas', (base64Image) => {
    if (!currentRoom) return;
    
    saveRoomImage(currentRoom, base64Image);

    // Notify all clients in the room to clear their local diff caches
    const roomData = getRoomData(currentRoom);
    io.in(currentRoom).emit('canvas-merged', {
      imageUrl: roomData.imageUrl
    });
  });

  // Broadcast cursor movement for other users' pen visual
  socket.on('cursor-move', (data) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('cursor-move', {
      userId: socket.id,
      ...data
    });
  });

  // Clear Canvas (Both image and diff JSON)
  socket.on('clear-canvas', () => {
    if (!currentRoom) return;

    // Reset memory cache
    const roomData = getRoomData(currentRoom);
    roomData.hasImage = false;
    roomData.imageUrl = null;
    roomData.diffStrokes = [];

    // Delete files
    const imagePath = path.join(DATA_DIR, getSafeFileName(currentRoom, 'png'));
    if (fs.existsSync(imagePath)) {
      fs.unlinkSync(imagePath);
    }
    const diffPath = path.join(DATA_DIR, getSafeFileName(currentRoom, 'json'));
    if (fs.existsSync(diffPath)) {
      fs.unlinkSync(diffPath);
    }

    io.in(currentRoom).emit('clear-canvas');
    console.log(`Canvas completely cleared in room: ${currentRoom}`);
  });

  // Undo Last Stroke (Only allows if there are diff strokes available)
  socket.on('undo-stroke', () => {
    if (!currentRoom) return;

    const roomData = getRoomData(currentRoom);
    if (roomData.diffStrokes.length > 0) {
      roomData.diffStrokes.pop();
      saveRoomDiffStrokes(currentRoom, roomData.diffStrokes);
      
      // Resend the full history (Image + remaining diffs) to redraw
      io.in(currentRoom).emit('history', {
        hasImage: roomData.hasImage,
        imageUrl: roomData.imageUrl,
        diffStrokes: roomData.diffStrokes
      });
      console.log(`Undo action performed in room: ${currentRoom}`);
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
