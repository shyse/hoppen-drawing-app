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

// Zoom & Pan DOM Elements
const zoomInBtn = document.getElementById('zoom-in-btn');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomFitBtn = document.getElementById('zoom-fit-btn');
const zoomResetBtn = document.getElementById('zoom-reset-btn');
const zoomLevelBadge = document.getElementById('zoom-level-badge');

// Modal Elements
const clearModal = document.getElementById('clear-confirm-modal');
const confirmClearYes = document.getElementById('confirm-clear-yes');
const confirmClearNo = document.getElementById('confirm-clear-no');

// --- World Canvas Constants & Setup ---
// 端末の画面サイズに関わらず描画データの一貫性を保つ固定ワールド座標系
const WORLD_WIDTH = 3000;
const WORLD_HEIGHT = 2000;

const worldCanvas = document.createElement('canvas');
worldCanvas.width = WORLD_WIDTH;
worldCanvas.height = WORLD_HEIGHT;
const worldCtx = worldCanvas.getContext('2d');
worldCtx.lineCap = 'round';
worldCtx.lineJoin = 'round';

// 初期背景を白で初期化
worldCtx.fillStyle = '#ffffff';
worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

// Viewport Transform State (パン & ズーム倍率)
let scale = 1.0;
let panX = 0;
let panY = 0;
const MIN_SCALE = 0.15;
const MAX_SCALE = 4.0;
let isInitialFitDone = false;

// Drawing State (すべてワールド座標で管理)
let currentColor = '#2d3436';
let currentSize = 12;
let isEraserMode = false;
let isDrawing = false;
let lastWorldX = 0;
let lastWorldY = 0;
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

// Peer Cursors state (ワールド座標を保持: { [userId]: { el, wx, wy } })
const peerCursors = {};

// Space key and Middle click panning state
let isSpacePressed = false;
let isMousePanning = false;
let lastMouseScreenX = 0;
let lastMouseScreenY = 0;

// Multi-touch tracking
const activePointers = new Map(); // pointerId -> { clientX, clientY }
let drawingPointerId = null;
let touchPinchStartDist = 0;
let touchPinchStartScale = 1.0;
let touchPinchCenter = { x: 0, y: 0 };
let isTouchPinching = false;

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
        roomStatusIndicator.className = '';
        const statusDot = roomStatusIndicator.querySelector('.status-dot');
        if (statusDot) statusDot.style.backgroundColor = '';
        roomDisplayName.textContent = `へや名: ${roomId}`;
        socket.emit('join-room', roomId);
      });

      socket.on('connect_error', (err) => {
        console.warn('Socket connection error, falling back to Local Mock Mode:', err.message);
        if (!isMockMode) {
          enableMockMode("接続エラー (自動フォールバック)");
        }
      });

      // WebSocket Receivers (すべてワールド座標基準)
      socket.on('history', (data) => {
        loadAndDrawBgImage(data.imageUrl, () => {
          localHistory = data.diffStrokes;
          redrawAllStrokes(localHistory);
          updateUndoButtonState();
        });
      });

      socket.on('draw-step', (data) => {
        drawSegmentToWorld(data.x0, data.y0, data.x1, data.y1, data.color, data.size, data.isEraser);
        renderViewport();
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
        worldCtx.fillStyle = '#ffffff';
        worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
        renderViewport();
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
        drawSegmentToWorld(data.x0, data.y0, data.x1, data.y1, data.color, data.size, data.isEraser);
        renderViewport();
        break;

      case 'draw-stroke':
        localHistory.push(data);
        updateUndoButtonState();
        break;

      case 'merge-canvas':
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
        worldCtx.fillStyle = '#ffffff';
        worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
        renderViewport();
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

// --- 座標変換システム (Screen ⇄ World) ---

function screenToWorld(sx, sy) {
  return {
    x: (sx - panX) / scale,
    y: (sy - panY) / scale
  };
}

function worldToScreen(wx, wy) {
  return {
    x: wx * scale + panX,
    y: wy * scale + panY
  };
}

function updateZoomBadge() {
  if (zoomLevelBadge) {
    zoomLevelBadge.textContent = `${Math.round(scale * 100)}%`;
  }
}

function setZoom(newScale, centerScreenX, centerScreenY) {
  const targetScale = Math.min(Math.max(newScale, MIN_SCALE), MAX_SCALE);
  if (targetScale === scale) return;

  const cx = centerScreenX !== undefined ? centerScreenX : canvas.width / 2;
  const cy = centerScreenY !== undefined ? centerScreenY : canvas.height / 2;

  // ズーム中心を保つように pan を補正
  panX = cx - (cx - panX) * (targetScale / scale);
  panY = cy - (cy - panY) * (targetScale / scale);
  scale = targetScale;

  updateZoomBadge();
  renderViewport();
  updateAllPeerCursors();
}

function fitCanvasToScreen() {
  const padding = 30;
  const availW = Math.max(canvas.width - padding * 2, 100);
  const availH = Math.max(canvas.height - padding * 2, 100);

  const scaleX = availW / WORLD_WIDTH;
  const scaleY = availH / WORLD_HEIGHT;
  const fitScale = Math.min(scaleX, scaleY);

  scale = Math.min(Math.max(fitScale, MIN_SCALE), 1.0);
  panX = (canvas.width - WORLD_WIDTH * scale) / 2;
  panY = (canvas.height - WORLD_HEIGHT * scale) / 2;

  updateZoomBadge();
  renderViewport();
  updateAllPeerCursors();
}

function resetZoom100() {
  scale = 1.0;
  panX = (canvas.width - WORLD_WIDTH) / 2;
  panY = (canvas.height - WORLD_HEIGHT) / 2;

  updateZoomBadge();
  renderViewport();
  updateAllPeerCursors();
}

// --- Canvas Setup & Viewport Rendering ---

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  canvas.width = rect.width;
  canvas.height = rect.height;

  if (!isInitialFitDone) {
    fitCanvasToScreen();
    isInitialFitDone = true;
  } else {
    renderViewport();
    updateAllPeerCursors();
  }
}

window.addEventListener('resize', resizeCanvas);
setTimeout(resizeCanvas, 50);

function generateId() {
  return Math.random().toString(36).substring(2, 9);
}

// ワールドCanvas上に描画する
function drawSegmentToWorld(x0, y0, x1, y1, color, size, isEraser) {
  worldCtx.save();
  worldCtx.beginPath();
  worldCtx.moveTo(x0, y0);
  worldCtx.lineTo(x1, y1);
  worldCtx.strokeStyle = color;
  worldCtx.lineWidth = size;
  worldCtx.lineCap = 'round';
  worldCtx.lineJoin = 'round';
  
  if (isEraser) {
    worldCtx.globalCompositeOperation = 'destination-out';
  } else {
    worldCtx.globalCompositeOperation = 'source-over';
  }
  
  worldCtx.stroke();
  worldCtx.restore();
}

// メインCanvas上に現在のViewport（pan/zoom）をレンダリングする
function renderViewport() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.translate(panX, panY);
  ctx.scale(scale, scale);

  // キャンバスのシャドウと背景領域
  ctx.save();
  ctx.shadowColor = 'rgba(44, 62, 80, 0.2)';
  ctx.shadowBlur = 16 / scale;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 6 / scale;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  ctx.restore();

  // ワールドCanvasの描画内容を転送
  ctx.drawImage(worldCanvas, 0, 0);

  // キャンバス境界線の描画
  ctx.strokeStyle = '#d1ccc0';
  ctx.lineWidth = Math.max(1, 2 / scale);
  ctx.strokeRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

  ctx.restore();
}

function redrawAllStrokes(strokes) {
  worldCtx.clearRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  worldCtx.fillStyle = '#ffffff';
  worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  
  if (hasBgImage && bgImageObj) {
    worldCtx.drawImage(bgImageObj, 0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  }
  
  strokes.forEach(stroke => {
    const points = stroke.points;
    if (!points || points.length === 0) return;
    
    if (points.length === 1) {
      drawSegmentToWorld(points[0].x, points[0].y, points[0].x, points[0].y, stroke.color, stroke.size, stroke.isEraser);
    } else {
      for (let i = 1; i < points.length; i++) {
        drawSegmentToWorld(points[i-1].x, points[i-1].y, points[i].x, points[i].y, stroke.color, stroke.size, stroke.isEraser);
      }
    }
  });

  renderViewport();
}

// --- Automerge Logic ---

function triggerCanvasMerge() {
  if (isDrawing) return; // 描画中はマージしない
  
  console.log("Triggering canvas merge from world canvas...");
  
  // 常に高解像度のワールドCanvasから画像出力を行う（表示倍率・画面サイズ非依存）
  const dataUrl = worldCanvas.toDataURL('image/png');
  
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

// --- Pointer & Gesture Event Handling ---

function getPointerScreenPos(e) {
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
  redrawAllStrokes(localHistory);
}

function startDrawing(e) {
  const screenPos = getPointerScreenPos(e);
  activePointers.set(e.pointerId, { x: screenPos.x, y: screenPos.y });

  // Spaceキー押下中または中ボタン押下時はマウスパン開始
  if (isSpacePressed || (e.pointerType === 'mouse' && e.button === 1)) {
    isMousePanning = true;
    lastMouseScreenX = screenPos.x;
    lastMouseScreenY = screenPos.y;
    canvas.style.cursor = 'grabbing';
    return;
  }

  // マウスの右クリック等の場合は無視
  if (e.pointerType === 'mouse' && e.button !== 0) {
    return;
  }

  // 2本以上の指が検出された場合はピンチ/パンジェスチャーへ移行
  if (activePointers.size === 2) {
    cancelDrawingStroke();
    isTouchPinching = true;
    const pts = Array.from(activePointers.values());
    touchPinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    touchPinchStartScale = scale;
    touchPinchCenter = {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2
    };
    return;
  }

  if (activePointers.size > 2) {
    cancelDrawingStroke();
    return;
  }

  if (mergeTimer) {
    clearTimeout(mergeTimer);
  }

  // 1本指またはマウス左クリックでの通常描画開始
  const wPos = screenToWorld(screenPos.x, screenPos.y);
  isDrawing = true;
  drawingPointerId = e.pointerId;
  lastWorldX = wPos.x;
  lastWorldY = wPos.y;
  
  currentStrokePoints = [{ x: lastWorldX, y: lastWorldY }];
  drawSegmentToWorld(lastWorldX, lastWorldY, lastWorldX, lastWorldY, currentColor, currentSize, isEraserMode);
  renderViewport();
}

function draw(e) {
  const screenPos = getPointerScreenPos(e);
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: screenPos.x, y: screenPos.y });
  }

  // マウスパン処理
  if (isMousePanning) {
    const dx = screenPos.x - lastMouseScreenX;
    const dy = screenPos.y - lastMouseScreenY;
    panX += dx;
    panY += dy;
    lastMouseScreenX = screenPos.x;
    lastMouseScreenY = screenPos.y;
    renderViewport();
    updateAllPeerCursors();
    return;
  }

  // 2本指タッチのピンチズーム & パン処理
  if (activePointers.size === 2) {
    if (isDrawing) cancelDrawingStroke();

    const pts = Array.from(activePointers.values());
    const currentDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const currentCenter = {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2
    };

    if (touchPinchStartDist > 0) {
      const zoomRatio = currentDist / touchPinchStartDist;
      const targetScale = Math.min(Math.max(touchPinchStartScale * zoomRatio, MIN_SCALE), MAX_SCALE);

      // ピンチ中心点をもとに拡大縮小
      panX = touchPinchCenter.x - (touchPinchCenter.x - panX) * (targetScale / scale);
      panY = touchPinchCenter.y - (touchPinchCenter.y - panY) * (targetScale / scale);
      scale = targetScale;

      // 2本指の中心移動（パン）を加算
      panX += (currentCenter.x - touchPinchCenter.x);
      panY += (currentCenter.y - touchPinchCenter.y);
      touchPinchCenter = currentCenter;

      updateZoomBadge();
      renderViewport();
      updateAllPeerCursors();
    }
    return;
  }

  if (activePointers.size > 2) {
    if (isDrawing) cancelDrawingStroke();
    return;
  }

  const wPos = screenToWorld(screenPos.x, screenPos.y);
  sendEvent('cursor-move', { x: wPos.x, y: wPos.y });

  // 単一ポインタでの通常描画
  if (!isDrawing || e.pointerId !== drawingPointerId) return;

  const wx = wPos.x;
  const wy = wPos.y;
  
  // 距離フィルター（微小な揺れや不要メッセージを削減）
  const dist = Math.hypot(wx - lastWorldX, wy - lastWorldY);
  if (dist < 2) return;

  drawSegmentToWorld(lastWorldX, lastWorldY, wx, wy, currentColor, currentSize, isEraserMode);
  renderViewport();
  
  sendEvent('draw-step', {
    x0: lastWorldX,
    y0: lastWorldY,
    x1: wx,
    y1: wy,
    color: currentColor,
    size: currentSize,
    isEraser: isEraserMode
  });
  
  currentStrokePoints.push({ x: wx, y: wy });
  lastWorldX = wx;
  lastWorldY = wy;
}

function stopDrawing(e) {
  if (e && e.pointerId) {
    activePointers.delete(e.pointerId);
  }

  if (isMousePanning && (e.pointerType === 'mouse' || activePointers.size === 0)) {
    isMousePanning = false;
    canvas.style.cursor = isSpacePressed ? 'grab' : 'crosshair';
  }

  if (activePointers.size < 2) {
    isTouchPinching = false;
    touchPinchStartDist = 0;
  }

  if (!isDrawing) return;
  if (e && e.pointerId !== drawingPointerId) return;

  isDrawing = false;
  drawingPointerId = null;
  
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
  if (activePointers.size < 2) {
    isTouchPinching = false;
  }
}

// Mouse Wheel for Zooming
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const screenPos = getPointerScreenPos(e);
  
  // Trackpad pinch またはマウスホイールによるズーム
  const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
  setZoom(scale * zoomFactor, screenPos.x, screenPos.y);
}, { passive: false });

// Keyboard shortcuts for Space pan
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !isSpacePressed && e.target.tagName !== 'INPUT') {
    isSpacePressed = true;
    canvas.style.cursor = 'grab';
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    isSpacePressed = false;
    if (!isMousePanning) {
      canvas.style.cursor = 'crosshair';
    }
  }
});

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


// --- Peer Cursor Renderers (World 座標追従) ---

function handlePeerCursorMove(userId, worldX, worldY) {
  if (worldX < 0 || worldY < 0) {
    removeCursor(userId);
    return;
  }

  let peer = peerCursors[userId];
  if (!peer) {
    const cursorEl = document.createElement('div');
    cursorEl.className = 'peer-cursor';
    cursorEl.innerHTML = `
      <span class="peer-cursor-pointer">✏️</span>
      <span class="peer-cursor-label">かぞく</span>
    `;
    peerCursorsContainer.appendChild(cursorEl);
    peer = { el: cursorEl, wx: worldX, wy: worldY };
    peerCursors[userId] = peer;
  }
  
  peer.wx = worldX;
  peer.wy = worldY;
  
  const screenPos = worldToScreen(worldX, worldY);
  peer.el.style.left = `${screenPos.x}px`;
  peer.el.style.top = `${screenPos.y}px`;
}

function updateAllPeerCursors() {
  for (const userId in peerCursors) {
    const peer = peerCursors[userId];
    if (peer && peer.el) {
      const sPos = worldToScreen(peer.wx, peer.wy);
      peer.el.style.left = `${sPos.x}px`;
      peer.el.style.top = `${sPos.y}px`;
    }
  }
}

function removeCursor(userId) {
  if (peerCursors[userId]) {
    if (peerCursors[userId].el) {
      peerCursors[userId].el.remove();
    }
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
  btn.addEventListener('click', () => {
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
    worldCtx.fillStyle = '#ffffff';
    worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    renderViewport();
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

// 6. Zoom Controls Event Listeners
if (zoomInBtn) {
  zoomInBtn.addEventListener('click', () => {
    setZoom(scale * 1.25);
    vibrate(20);
  });
}

if (zoomOutBtn) {
  zoomOutBtn.addEventListener('click', () => {
    setZoom(scale / 1.25);
    vibrate(20);
  });
}

if (zoomFitBtn) {
  zoomFitBtn.addEventListener('click', () => {
    fitCanvasToScreen();
    vibrate(30);
  });
}

if (zoomResetBtn) {
  zoomResetBtn.addEventListener('click', () => {
    resetZoom100();
    vibrate(30);
  });
}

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
