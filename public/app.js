// Select DOM Elements
const canvas = document.getElementById('drawing-canvas');
const ctx = canvas.getContext('2d');
const colorButtons = document.querySelectorAll('.color-btn');
const sizeButtons = document.querySelectorAll('.size-btn');
const undoBtn = document.getElementById('undo-btn');
const clearBtn = document.getElementById('clear-btn');
const shareBtn = document.getElementById('share-btn');
const roomDisplayName = document.getElementById('room-display-name');
const roomStatusIndicator = document.getElementById('room-status-indicator');
const toastNotification = document.getElementById('toast-notification');
const peerCursorsContainer = document.getElementById('peer-cursors');

// Modal Elements
const clearModal = document.getElementById('clear-confirm-modal');
const confirmClearYes = document.getElementById('confirm-clear-yes');
const confirmClearNo = document.getElementById('confirm-clear-no');

// Application State
let currentColor = '#2d3436';
let currentSize = 12;
let isEraserMode = false;
let isDrawing = false;
let lastX = 0;
let lastY = 0;
let currentStrokePoints = [];

// --- Hybrid Sync State ---
let localHistory = []; // Cached DIFF strokes only (not yet merged into background image)
let hasBgImage = false;
let bgImageUrl = null;
let bgImageObj = null;

// Automerge trigger thresholds
const MERGE_DELAY_MS = 5000;  // 5 seconds of silence
const MAX_DIFF_STROKES = 30;  // Force merge if 30 unmerged lines accumulate
let mergeTimer = null;

// Peer Cursors state
const peerCursors = {};

// Get Room ID from URL query parameter or generate a random one
function getOrGenerateRoom() {
  const urlParams = new URLSearchParams(window.location.search);
  let room = urlParams.get('room');
  
  if (!room) {
    const adjectives = ['happy', 'sunny', 'cozy', 'warm', 'sweet', 'smile'];
    const nouns = ['family', 'home', 'house', 'room', 'nest', 'canvas'];
    const randomAdjective = adjectives[Math.floor(Math.random() * adjectives.length)];
    const randomNoun = nouns[Math.floor(Math.random() * nouns.length)];
    const randomNum = Math.floor(100 + Math.random() * 900);
    
    room = `${randomAdjective}-${randomNoun}-${randomNum}`;
    urlParams.set('room', room);
    window.location.search = urlParams.toString();
  }
  return room;
}

const roomId = getOrGenerateRoom();
roomDisplayName.textContent = `へや名: ${roomId}`;

// --- Communication Layer (Hybrid: Socket.io & BroadcastChannel) ---
let socket = null;
let broadcastChannel = null;
let isMockMode = false;

const clientId = Math.random().toString(36).substring(2, 15);

function initCommunication() {
  const isLocalFile = window.location.protocol === 'file:';
  
  if (isLocalFile || typeof io === 'undefined') {
    enableMockMode("ローカル環境 (サーバーなし)");
  } else {
    try {
      socket = io({
        reconnectionAttempts: 3,
        timeout: 5000
      });

      socket.on('connect', () => {
        console.log('Connected to server');
        isMockMode = false;
        roomStatusIndicator.className = ''; // Connected green dot
        roomStatusIndicator.querySelector('.status-dot').style.backgroundColor = '';
        roomDisplayName.textContent = `へや名: ${roomId}`;
        socket.emit('join-room', roomId);
      });

      socket.on('connect_error', (err) => {
        console.warn('Socket connection error, falling back to Local Mock Mode:', err.message);
        if (!isMockMode) {
          enableMockMode("接続エラー (自動フォールバック)");
        }
      });

      // WebSocket Receivers
      socket.on('history', (data) => {
        loadAndDrawBgImage(data.imageUrl, () => {
          localHistory = data.diffStrokes;
          redrawAllStrokes(localHistory);
          updateUndoButtonState();
        });
      });

      socket.on('draw-step', (data) => {
        drawSegment(data.x0, data.y0, data.x1, data.y1, data.color, data.size, data.isEraser);
      });

      socket.on('draw-stroke', (stroke) => {
        localHistory.push(stroke);
        updateUndoButtonState();
      });

      socket.on('canvas-merged', (data) => {
        console.log('Server confirmed canvas merge.');
        loadAndDrawBgImage(data.imageUrl, () => {
          localHistory = [];
          redrawAllStrokes(localHistory);
          updateUndoButtonState();
        });
      });

      socket.on('clear-canvas', () => {
        localHistory = [];
        hasBgImage = false;
        bgImageUrl = null;
        bgImageObj = null;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        updateUndoButtonState();
      });

      socket.on('cursor-move', (data) => {
        handlePeerCursorMove(data.userId, data.x, data.y);
      });

      socket.on('cursor-remove', (data) => {
        removeCursor(data.userId);
      });

    } catch (e) {
      console.error('Failed to init Socket.io, enabling mock mode:', e);
      enableMockMode("初期化エラー");
    }
  }
}

function enableMockMode(reason) {
  isMockMode = true;
  console.log(`[Mock Mode Enabled] Reason: ${reason}`);
  
  roomStatusIndicator.className = 'connecting';
  roomDisplayName.textContent = `へや名: ${roomId} (ローカルテスト中)`;
  const statusDot = roomStatusIndicator.querySelector('.status-dot');
  if (statusDot) {
    statusDot.style.backgroundColor = '#f1c40f';
  }

  const channelName = `hoppen-room-${roomId}`;
  broadcastChannel = new BroadcastChannel(channelName);

  sendEvent('join-room', { requesterId: clientId });

  broadcastChannel.onmessage = (e) => {
    const { senderId, event, data } = e.data;
    if (senderId === clientId) return;

    switch (event) {
      case 'join-room':
        sendEvent('history', {
          targetId: data.requesterId,
          hasImage: hasBgImage,
          imageUrl: bgImageUrl,
          diffStrokes: localHistory
        });
        break;
        
      case 'history':
        if (data.targetId === clientId) {
          loadAndDrawBgImage(data.imageUrl, () => {
            localHistory = data.diffStrokes;
            redrawAllStrokes(localHistory);
            updateUndoButtonState();
          });
        }
        break;

      case 'draw-step':
        drawSegment(data.x0, data.y0, data.x1, data.y1, data.color, data.size, data.isEraser);
        break;

      case 'draw-stroke':
        localHistory.push(data);
        updateUndoButtonState();
        break;

      case 'merge-canvas':
        // Lightweight Mock Sync: DONT transfer raw giant base64 via postMessage. 
        // Just sync background image data state and clear local diffs.
        loadAndDrawBgImage(data.imageData, () => {
          localHistory = [];
          redrawAllStrokes(localHistory);
          updateUndoButtonState();
        });
        break;

      case 'clear-canvas':
        localHistory = [];
        hasBgImage = false;
        bgImageUrl = null;
        bgImageObj = null;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        updateUndoButtonState();
        break;

      case 'undo-stroke':
        if (localHistory.length > 0) {
          localHistory.pop();
          redrawAllStrokes(localHistory);
          updateUndoButtonState();
        }
        break;

      case 'cursor-move':
        handlePeerCursorMove(senderId, data.x, data.y);
        break;
    }
  };
}

// Unified Event Sender
function sendEvent(event, data) {
  if (isMockMode && broadcastChannel) {
    broadcastChannel.postMessage({
      senderId: clientId,
      event: event,
      data: data
    });
  } else if (socket && socket.connected) {
    socket.emit(event, data);
  }
}

// --- Background Image Loader ---
function loadAndDrawBgImage(url, callback) {
  if (!url) {
    hasBgImage = false;
    bgImageUrl = null;
    bgImageObj = null;
    if (callback) callback();
    return;
  }

  hasBgImage = true;
  bgImageUrl = url;
  bgImageObj = new Image();
  bgImageObj.onload = () => {
    if (callback) callback();
  };
  bgImageObj.src = url;
}

// --- Canvas Setup & Drawing Logic ---

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  canvas.width = rect.width;
  canvas.height = rect.height;
  redrawAllStrokes(localHistory);
}

window.addEventListener('resize', resizeCanvas);
setTimeout(resizeCanvas, 100);

function initCtx() {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

function generateId() {
  return Math.random().toString(36).substring(2, 9);
}

function drawSegment(x0, y0, x1, y1, color, size, isEraser) {
  ctx.save();
  initCtx();
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.strokeStyle = color;
  ctx.lineWidth = size;
  
  if (isEraser) {
    ctx.globalCompositeOperation = 'destination-out';
  } else {
    ctx.globalCompositeOperation = 'source-over';
  }
  
  ctx.stroke();
  ctx.restore();
}

function redrawAllStrokes(strokes) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  
  if (hasBgImage && bgImageObj) {
    ctx.drawImage(bgImageObj, 0, 0, canvas.width, canvas.height);
  }
  
  strokes.forEach(stroke => {
    const points = stroke.points;
    if (!points || points.length === 0) return;
    
    if (points.length === 1) {
      drawSegment(points[0].x, points[0].y, points[0].x, points[0].y, stroke.color, stroke.size, stroke.isEraser);
    } else {
      for (let i = 1; i < points.length; i++) {
        drawSegment(points[i-1].x, points[i-1].y, points[i].x, points[i].y, stroke.color, stroke.size, stroke.isEraser);
      }
    }
  });
}

// --- Automerge Logic ---

function triggerCanvasMerge() {
  if (isDrawing) return; // Do not merge while drawing
  
  console.log("Triggering canvas merge...");
  
  const dataUrl = canvas.toDataURL('image/png');
  
  if (isMockMode) {
    loadAndDrawBgImage(dataUrl, () => {
      localHistory = [];
      redrawAllStrokes(localHistory);
      updateUndoButtonState();
    });
    sendEvent('merge-canvas', { imageData: dataUrl });
  } else {
    sendEvent('merge-canvas', dataUrl);
  }
}

function resetMergeTimer() {
  if (mergeTimer) {
    clearTimeout(mergeTimer);
  }

  if (localHistory.length > 0) {
    if (localHistory.length >= MAX_DIFF_STROKES) {
      triggerCanvasMerge();
    } else {
      mergeTimer = setTimeout(triggerCanvasMerge, MERGE_DELAY_MS);
    }
  }
}

// --- Pointer & Multi-touch Management ---
const activePointers = new Map();
let drawingPointerId = null;

function getPointerPos(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: e.clientX - rect.left,
    y: e.clientY - rect.top
  };
}

function cancelDrawingStroke() {
  if (!isDrawing) return;
  isDrawing = false;
  drawingPointerId = null;
  currentStrokePoints = [];
  // Redraw to remove any temporary line segment drawn before second finger touch
  redrawAllStrokes(localHistory);
}

function startDrawing(e) {
  // Only handle primary button (left click) or touch/pen
  if (e.pointerType === 'mouse' && e.button !== 0) {
    return;
  }

  const pos = getPointerPos(e);
  activePointers.set(e.pointerId, pos);

  // If already 2 or more touches, do not start drawing (multi-touch gesture)
  if (activePointers.size > 1) {
    cancelDrawingStroke();
    return;
  }

  if (mergeTimer) {
    clearTimeout(mergeTimer);
  }

  isDrawing = true;
  drawingPointerId = e.pointerId;
  lastX = pos.x;
  lastY = pos.y;
  
  currentStrokePoints = [{ x: lastX, y: lastY }];
  drawSegment(lastX, lastY, lastX, lastY, currentColor, currentSize, isEraserMode);
}

function draw(e) {
  const pos = getPointerPos(e);
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, pos);
  }

  // Multi-touch guard: if multiple fingers are active, cancel any drawing immediately
  if (activePointers.size > 1) {
    if (isDrawing) {
      cancelDrawingStroke();
    }
    return;
  }

  sendEvent('cursor-move', { x: pos.x, y: pos.y });

  // Only allow the designated drawing pointer
  if (!isDrawing || e.pointerId !== drawingPointerId) return;

  const x = pos.x;
  const y = pos.y;
  
  // Distance filter (throttling) to skip minor jitter and bloated messages
  const dist = Math.hypot(x - lastX, y - lastY);
  if (dist < 3) return;

  drawSegment(lastX, lastY, x, y, currentColor, currentSize, isEraserMode);
  
  sendEvent('draw-step', {
    x0: lastX,
    y0: lastY,
    x1: x,
    y1: y,
    color: currentColor,
    size: currentSize,
    isEraser: isEraserMode
  });
  
  currentStrokePoints.push({ x, y });
  lastX = x;
  lastY = y;
}

function stopDrawing(e) {
  if (e && e.pointerId) {
    activePointers.delete(e.pointerId);
  }

  if (!isDrawing) return;
  if (e && e.pointerId !== drawingPointerId) return;

  isDrawing = false;
  drawingPointerId = null;
  
  // Make sure we have at least one point
  if (currentStrokePoints.length > 0) {
    const newStroke = {
      id: generateId(),
      points: currentStrokePoints,
      color: currentColor,
      size: currentSize,
      isEraser: isEraserMode
    };
    
    localHistory.push(newStroke);
    sendEvent('draw-stroke', newStroke);
  }
  currentStrokePoints = [];

  updateUndoButtonState();
  resetMergeTimer();
}

function handlePointerCancel(e) {
  if (e && e.pointerId) {
    activePointers.delete(e.pointerId);
  }
  if (isDrawing && e && e.pointerId === drawingPointerId) {
    cancelDrawingStroke();
  }
}

canvas.addEventListener('pointerdown', startDrawing);
canvas.addEventListener('pointermove', draw);
canvas.addEventListener('pointerup', stopDrawing);
canvas.addEventListener('pointercancel', handlePointerCancel);
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse') {
    stopDrawing(e);
    sendEvent('cursor-move', { x: -9999, y: -9999 });
  }
});

canvas.addEventListener('touchstart', (e) => {
  if (e.target === canvas) {
    e.preventDefault();
  }
}, { passive: false });

canvas.addEventListener('touchmove', (e) => {
  if (e.target === canvas) {
    e.preventDefault();
  }
}, { passive: false });


// --- Peer Cursor Renderers ---

function handlePeerCursorMove(userId, x, y) {
  if (x < 0 || y < 0) {
    removeCursor(userId);
    return;
  }

  let cursorEl = peerCursors[userId];
  if (!cursorEl) {
    cursorEl = document.createElement('div');
    cursorEl.className = 'peer-cursor';
    cursorEl.innerHTML = `
      <span class="peer-cursor-pointer">✏️</span>
      <span class="peer-cursor-label">かぞく</span>
    `;
    peerCursorsContainer.appendChild(cursorEl);
    peerCursors[userId] = cursorEl;
  }
  
  cursorEl.style.left = `${x}px`;
  cursorEl.style.top = `${y}px`;
}

function removeCursor(userId) {
  if (peerCursors[userId]) {
    peerCursors[userId].remove();
    delete peerCursors[userId];
  }
}


// --- UI Interaction Event Listeners ---

function updateUndoButtonState() {
  if (localHistory.length > 0) {
    undoBtn.style.opacity = '1';
    undoBtn.style.pointerEvents = 'auto';
    undoBtn.setAttribute('title', `1つ戻る (残り${localHistory.length}本戻せます)`);
  } else {
    undoBtn.style.opacity = '0.35';
    undoBtn.style.pointerEvents = 'none';
    undoBtn.setAttribute('title', 'これ以上は戻せません');
  }
}

// 1. Color Selector
colorButtons.forEach(btn => {
  btn.addEventListener('click', (e) => {
    colorButtons.forEach(b => b.classList.remove('active'));
    
    const isEraser = btn.getAttribute('data-eraser') === 'true';
    if (isEraser) {
      isEraserMode = true;
      btn.classList.add('active');
    } else {
      isEraserMode = false;
      currentColor = btn.getAttribute('data-color');
      btn.classList.add('active');
    }
    vibrate(20);
  });
});

// 2. Brush Size Selector
sizeButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    sizeButtons.forEach(b => b.classList.remove('active'));
    currentSize = parseInt(btn.getAttribute('data-size'));
    btn.classList.add('active');
    vibrate(20);
  });
});

// 3. Undo Stroke Action
undoBtn.addEventListener('click', () => {
  if (isDrawing) return;
  
  if (isMockMode) {
    if (localHistory.length > 0) {
      localHistory.pop();
      redrawAllStrokes(localHistory);
      sendEvent('undo-stroke');
      updateUndoButtonState();
      resetMergeTimer();
    }
  } else {
    socket.emit('undo-stroke');
  }
  vibrate(40);
});

// 4. Clear Canvas (Shows modal dialog)
clearBtn.addEventListener('click', () => {
  clearModal.classList.remove('hidden');
  vibrate([30, 30]);
});

confirmClearYes.addEventListener('click', () => {
  if (mergeTimer) clearTimeout(mergeTimer);
  
  if (isMockMode) {
    localHistory = [];
    hasBgImage = false;
    bgImageUrl = null;
    bgImageObj = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    sendEvent('clear-canvas');
    updateUndoButtonState();
  } else {
    socket.emit('clear-canvas');
  }
  clearModal.classList.add('hidden');
  vibrate(60);
});

confirmClearNo.addEventListener('click', () => {
  clearModal.classList.add('hidden');
  vibrate(10);
});

// 5. Share link to family
shareBtn.addEventListener('click', () => {
  const shareUrl = window.location.href;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(shareUrl).then(showToast).catch(fallbackCopy);
  } else {
    fallbackCopy(shareUrl);
  }
  vibrate(50);
});

function fallbackCopy(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    showToast();
  } catch (err) {
    console.error('Fallback copy failed', err);
  }
  document.body.removeChild(textarea);
}

function showToast() {
  toastNotification.classList.remove('hidden');
  setTimeout(() => {
    toastNotification.classList.add('hidden');
  }, 4000);
}

function vibrate(pattern) {
  if (navigator.vibrate) {
    navigator.vibrate(pattern);
  }
}

// Start communication layer setup
initCommunication();
updateUndoButtonState();
