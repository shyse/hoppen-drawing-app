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
const handToolBtn = document.getElementById('hand-tool-btn');
const eraserCursorPreview = document.getElementById('eraser-cursor-preview');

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
let currentTool = 'pen'; // 'pen' | 'eraser' | 'hand'
let currentColor = '#2d3436';
let currentSize = 12;
let isEraserMode = false;
let isDrawing = false;
let lastWorldX = 0;
let lastWorldY = 0;
let currentStrokePoints = [];

// 消しゴム時は太さを3倍にする
function getEffectiveBrushSize() {
  return isEraserMode ? currentSize * 3 : currentSize;
}

// 消しゴムプレビュー（目立たない点線円）状態管理
let lastPointerScreenX = null;
let lastPointerScreenY = null;
let isPointerOverCanvas = false;

function updateEraserPreview(screenX, screenY) {
  if (!eraserCursorPreview) return;

  if (screenX !== undefined && screenY !== undefined) {
    lastPointerScreenX = screenX;
    lastPointerScreenY = screenY;
    isPointerOverCanvas = true;
  }

  if (!isEraserMode || !isPointerOverCanvas || lastPointerScreenX === null || lastPointerScreenY === null) {
    eraserCursorPreview.classList.add('hidden');
    return;
  }

  const effectiveSize = getEffectiveBrushSize();
  const screenDiameter = Math.max(effectiveSize * scale, 4);

  eraserCursorPreview.style.width = `${screenDiameter}px`;
  eraserCursorPreview.style.height = `${screenDiameter}px`;
  eraserCursorPreview.style.left = `${lastPointerScreenX}px`;
  eraserCursorPreview.style.top = `${lastPointerScreenY}px`;
  eraserCursorPreview.classList.remove('hidden');
}

function hideEraserPreview() {
  isPointerOverCanvas = false;
  if (eraserCursorPreview) {
    eraserCursorPreview.classList.add('hidden');
  }
}

function updateCanvasCursor() {
  if (isMousePanning) {
    canvas.style.cursor = 'grabbing';
  } else if (currentTool === 'hand' || isSpacePressed) {
    canvas.style.cursor = 'grab';
  } else {
    canvas.style.cursor = 'crosshair';
  }
  updateEraserPreview();
}

// Persistent Vector Strokes (完全追記型・線の消失ゼロ)
let localHistory = []; // 全ストローク配列

// Peer Cursors state
const peerCursors = {};
const CURSOR_INACTIVE_TIMEOUT_MS = 2500;

// Mouse Panning & Gesture State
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

// --- Communication Layer (Pure Reliable Socket.io) ---
let socket = null;
const clientId = Math.random().toString(36).substring(2, 15);

function initCommunication() {
  try {
    socket = io({
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 2000,
      timeout: 10000
    });

    socket.on('connect', () => {
      console.log('Connected to server, joining room:', roomId);
      roomStatusIndicator.className = '';
      const statusDot = roomStatusIndicator.querySelector('.status-dot');
      if (statusDot) statusDot.style.backgroundColor = '#20bf6b';
      roomDisplayName.textContent = `へや名: ${roomId}`;
      socket.emit('join-room', roomId);
    });

    socket.on('disconnect', (reason) => {
      console.warn('Socket disconnected:', reason);
      roomStatusIndicator.className = 'connecting';
      const statusDot = roomStatusIndicator.querySelector('.status-dot');
      if (statusDot) statusDot.style.backgroundColor = '#f1c40f';
      roomDisplayName.textContent = `へや名: ${roomId} (さいせつぞくちゅう...)`;
    });

    socket.on('connect_error', (err) => {
      console.warn('Socket connection error:', err.message);
      roomStatusIndicator.className = 'connecting';
      const statusDot = roomStatusIndicator.querySelector('.status-dot');
      if (statusDot) statusDot.style.backgroundColor = '#e74c3c';
      roomDisplayName.textContent = `へや名: ${roomId} (つなぎなおしています...)`;
    });

    // WebSocket Receivers (すべてワールド座標基準の完全ベクター同期)
    socket.on('history', (data) => {
      const serverStrokes = data.strokes || [];
      
      if (localHistory.length === 0) {
        localHistory = serverStrokes;
      } else {
        const mergedMap = new Map();
        serverStrokes.forEach(s => mergedMap.set(s.id, s));
        localHistory.forEach(s => {
          if (!mergedMap.has(s.id)) {
            mergedMap.set(s.id, s);
          }
        });
        localHistory = Array.from(mergedMap.values());
      }

      redrawAllStrokes(localHistory);
      updateUndoButtonState();
    });

    // リアルタイム描画ステップ（増分描画で超高速）
    socket.on('draw-step', (data) => {
      drawSegmentToWorld(data.x0, data.y0, data.x1, data.y1, data.color, data.size, data.isEraser);
      scheduleRender();
    });

    // 相手端末でのストローク破棄通知（ピンチ開始時等にリアルタイム線を即時消去）
    socket.on('cancel-stroke', () => {
      redrawAllStrokes(localHistory);
    });

    // ストローク確定通知（配列に追加するのみで、画面の再描画・クリアはしない）
    socket.on('draw-stroke', (stroke) => {
      if (!localHistory.some(s => s.id === stroke.id)) {
        localHistory.push(stroke);
        drawFullStrokeToWorld(stroke);
        scheduleRender();
        updateUndoButtonState();
      }
    });

    socket.on('undo-stroke', (data) => {
      localHistory = data.strokes || [];
      redrawAllStrokes(localHistory);
      updateUndoButtonState();
    });

    socket.on('clear-canvas', () => {
      localHistory = [];
      worldCtx.fillStyle = '#ffffff';
      worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
      scheduleRender();
      updateUndoButtonState();
    });

    socket.on('cursor-move', (data) => {
      handlePeerCursorMove(data.userId, data.x, data.y);
    });

    socket.on('cursor-remove', (data) => {
      removeCursor(data.userId);
    });

  } catch (e) {
    console.error('Failed to init Socket.io:', e);
  }
}

// Unified Event Sender (Always sends through Socket.io without drops)
function sendEvent(event, data) {
  if (socket) {
    socket.emit(event, data);
  }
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

  panX = cx - (cx - panX) * (targetScale / scale);
  panY = cy - (cy - panY) * (targetScale / scale);
  scale = targetScale;

  updateZoomBadge();
  renderViewport();
  updateAllPeerCursors();
  updateEraserPreview();
}

function fitCanvasToScreen() {
  const padding = 20;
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
  updateEraserPreview();
}

function resetZoom100() {
  scale = 1.0;
  panX = (canvas.width - WORLD_WIDTH) / 2;
  panY = (canvas.height - WORLD_HEIGHT) / 2;

  updateZoomBadge();
  renderViewport();
  updateAllPeerCursors();
  updateEraserPreview();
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

if (window.ResizeObserver && canvas.parentElement) {
  const resizeObserver = new ResizeObserver(() => {
    resizeCanvas();
  });
  resizeObserver.observe(canvas.parentElement);
}

setTimeout(resizeCanvas, 50);

function generateId() {
  return Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
}

// ワールドCanvas上にセグメントまたは点を描画する
function drawSegmentToWorld(x0, y0, x1, y1, color, size, isEraser) {
  worldCtx.save();
  worldCtx.beginPath();
  
  if (x0 === x1 && y0 === y1) {
    // タップや極小ストローク（点）の完全描画
    worldCtx.arc(x0, y0, Math.max(size / 2, 1), 0, Math.PI * 2);
    worldCtx.fillStyle = color;
    if (isEraser) {
      worldCtx.globalCompositeOperation = 'destination-out';
    } else {
      worldCtx.globalCompositeOperation = 'source-over';
    }
    worldCtx.fill();
  } else {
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
  }
  
  worldCtx.restore();
}

// ストローク全体をワールドCanvasに増分描画
function drawFullStrokeToWorld(stroke) {
  const points = stroke.points;
  if (!points || points.length === 0) return;

  if (points.length === 1) {
    drawSegmentToWorld(points[0].x, points[0].y, points[0].x, points[0].y, stroke.color, stroke.size, stroke.isEraser);
  } else {
    for (let i = 1; i < points.length; i++) {
      drawSegmentToWorld(points[i-1].x, points[i-1].y, points[i].x, points[i].y, stroke.color, stroke.size, stroke.isEraser);
    }
  }
}

// メインCanvas上に現在のViewport（pan/zoom）をレンダリングする
let isRenderScheduled = false;

function scheduleRender() {
  if (!isRenderScheduled) {
    isRenderScheduled = true;
    requestAnimationFrame(() => {
      renderViewport();
      isRenderScheduled = false;
    });
  }
}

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

// 全ストロークの再構築（Undoや初期ロード時のみ実行）
function redrawAllStrokes(strokes) {
  worldCtx.clearRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  worldCtx.fillStyle = '#ffffff';
  worldCtx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  
  if (strokes && strokes.length > 0) {
    strokes.forEach(stroke => {
      drawFullStrokeToWorld(stroke);
    });
  }

  scheduleRender();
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
  sendEvent('cancel-stroke');
}

function startDrawing(e) {
  const screenPos = getPointerScreenPos(e);
  activePointers.set(e.pointerId, { x: screenPos.x, y: screenPos.y });

  updateEraserPreview(screenPos.x, screenPos.y);

  // 2本以上の指が検出された場合はピンチ/パンジェスチャーへ移行（進行中ストロークは保存せず即座に完全破棄）
  if (activePointers.size >= 2) {
    if (isDrawing) {
      cancelDrawingStroke();
    }
    isMousePanning = false;
    if (activePointers.size === 2) {
      isTouchPinching = true;
      const pts = Array.from(activePointers.values());
      touchPinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      touchPinchStartScale = scale;
      touchPinchCenter = {
        x: (pts[0].x + pts[1].x) / 2,
        y: (pts[0].y + pts[1].y) / 2
      };
    }
    return;
  }

  // 単一ポインタの場合のみ、直前の未確定ストロークがあれば確定保存
  if (isDrawing) {
    stopDrawing();
  }

  // Spaceキー押下中、中ボタン/右ボタン押下、または手のひら（いどう）モード時はパン開始
  const isPanTrigger = isSpacePressed || 
                       currentTool === 'hand' || 
                       (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2));

  if (isPanTrigger) {
    isMousePanning = true;
    lastMouseScreenX = screenPos.x;
    lastMouseScreenY = screenPos.y;
    updateCanvasCursor();
    if (canvas.setPointerCapture) {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {}
    }
    return;
  }

  // マウスの右クリック等の場合は無視
  if (e.pointerType === 'mouse' && e.button !== 0) {
    return;
  }

  // 1本指またはマウス左クリックでの通常描画開始
  const wPos = screenToWorld(screenPos.x, screenPos.y);
  isDrawing = true;
  drawingPointerId = e.pointerId;
  lastWorldX = Math.round(wPos.x);
  lastWorldY = Math.round(wPos.y);
  
  if (canvas.setPointerCapture) {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {}
  }
  
  const effectiveSize = getEffectiveBrushSize();
  currentStrokePoints = [{ x: lastWorldX, y: lastWorldY }];
  drawSegmentToWorld(lastWorldX, lastWorldY, lastWorldX, lastWorldY, currentColor, effectiveSize, isEraserMode);
  scheduleRender();
}

function draw(e) {
  const screenPos = getPointerScreenPos(e);
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: screenPos.x, y: screenPos.y });
  }

  updateEraserPreview(screenPos.x, screenPos.y);

  // 1. 2本指タッチのピンチズーム & パン処理（最優先で実行）
  if (activePointers.size === 2) {
    if (isDrawing) cancelDrawingStroke();
    if (isMousePanning) isMousePanning = false;

    const pts = Array.from(activePointers.values());
    const currentDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const currentCenter = {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2
    };

    if (touchPinchStartDist > 0) {
      const zoomRatio = currentDist / touchPinchStartDist;
      const targetScale = Math.min(Math.max(touchPinchStartScale * zoomRatio, MIN_SCALE), MAX_SCALE);

      panX = touchPinchCenter.x - (touchPinchCenter.x - panX) * (targetScale / scale);
      panY = touchPinchCenter.y - (touchPinchCenter.y - panY) * (targetScale / scale);
      scale = targetScale;

      panX += (currentCenter.x - touchPinchCenter.x);
      panY += (currentCenter.y - touchPinchCenter.y);
      touchPinchCenter = currentCenter;

      updateZoomBadge();
      scheduleRender();
      updateAllPeerCursors();
      updateEraserPreview();
    }
    return;
  }

  if (activePointers.size > 2) {
    if (isDrawing) cancelDrawingStroke();
    if (isMousePanning) isMousePanning = false;
    return;
  }

  // 2. マウスパン または ハンドツールでの単一ポインタパン処理
  if (isMousePanning) {
    const dx = screenPos.x - lastMouseScreenX;
    const dy = screenPos.y - lastMouseScreenY;
    panX += dx;
    panY += dy;
    lastMouseScreenX = screenPos.x;
    lastMouseScreenY = screenPos.y;
    scheduleRender();
    updateAllPeerCursors();
    updateEraserPreview();
    return;
  }

  const wPos = screenToWorld(screenPos.x, screenPos.y);
  const wx = Math.round(wPos.x);
  const wy = Math.round(wPos.y);

  sendEvent('cursor-move', { x: wx, y: wy });

  // 単一ポインタでの通常描画
  if (!isDrawing || (drawingPointerId && e.pointerId !== drawingPointerId)) return;
  
  // 距離判定（微小な揺れを除去）
  const dist = Math.hypot(wx - lastWorldX, wy - lastWorldY);
  if (dist < 1) return;

  const effectiveSize = getEffectiveBrushSize();
  drawSegmentToWorld(lastWorldX, lastWorldY, wx, wy, currentColor, effectiveSize, isEraserMode);
  scheduleRender();
  
  sendEvent('draw-step', {
    x0: lastWorldX,
    y0: lastWorldY,
    x1: wx,
    y1: wy,
    color: currentColor,
    size: effectiveSize,
    isEraser: isEraserMode
  });
  
  currentStrokePoints.push({ x: wx, y: wy });
  lastWorldX = wx;
  lastWorldY = wy;
}

function stopDrawing(e) {
  if (e && e.pointerId) {
    activePointers.delete(e.pointerId);
    if (canvas.releasePointerCapture) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch (err) {}
    }
  }

  if (activePointers.size < 2) {
    isTouchPinching = false;
    touchPinchStartDist = 0;
    // 2本指から1本指に戻った際、ハンドモード中ならその指でパンを継続
    if (activePointers.size === 1 && (currentTool === 'hand' || isSpacePressed)) {
      const remainingPt = activePointers.values().next().value;
      if (remainingPt) {
        isMousePanning = true;
        lastMouseScreenX = remainingPt.x;
        lastMouseScreenY = remainingPt.y;
      }
    } else if (activePointers.size === 0) {
      isMousePanning = false;
      updateCanvasCursor();
    }
  }

  if (activePointers.size === 0 && e && e.pointerType === 'touch') {
    hideEraserPreview();
  }

  if (!isDrawing) return;

  isDrawing = false;
  drawingPointerId = null;
  
  if (currentStrokePoints.length > 0) {
    const effectiveSize = getEffectiveBrushSize();
    const newStroke = {
      id: generateId(),
      points: [...currentStrokePoints],
      color: currentColor,
      size: effectiveSize,
      isEraser: isEraserMode
    };
    
    localHistory.push(newStroke);
    sendEvent('draw-stroke', newStroke);
  }
  currentStrokePoints = [];

  updateUndoButtonState();
}

function handlePointerCancel(e) {
  // pointercancel が起きても描いた線を破棄せず安全に確定する
  stopDrawing(e);
}

// Mouse Wheel for Trackpad Panning & Zooming
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const screenPos = getPointerScreenPos(e);

  if (e.ctrlKey || e.metaKey) {
    // Zoom: Mac trackpad pinch-to-zoom or Ctrl/Cmd + Wheel
    const zoomFactor = Math.exp(-e.deltaY * 0.01);
    setZoom(scale * zoomFactor, screenPos.x, screenPos.y);
  } else {
    // Pan: Two-finger trackpad scroll or Shift+wheel / mouse wheel scroll
    let dx = e.deltaX;
    let dy = e.deltaY;

    if (e.deltaMode === 1) { // LINE mode (Firefox or Windows mice)
      dx *= 24;
      dy *= 24;
    } else if (e.deltaMode === 2) { // PAGE mode
      dx *= 300;
      dy *= 300;
    }

    // Shift + wheel without horizontal scroll delta -> scroll horizontally
    if (e.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }

    panX -= dx;
    panY -= dy;
    scheduleRender();
    updateAllPeerCursors();
    updateEraserPreview();
  }
}, { passive: false });

// Prevent context menu on canvas for right-click pan support
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

// Keyboard shortcuts for Space pan
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !isSpacePressed && e.target.tagName !== 'INPUT') {
    isSpacePressed = true;
    updateCanvasCursor();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    isSpacePressed = false;
    updateCanvasCursor();
  }
});

window.addEventListener('blur', () => {
  isSpacePressed = false;
  if (isMousePanning) {
    isMousePanning = false;
  }
  updateCanvasCursor();
});

canvas.addEventListener('pointerdown', startDrawing);
canvas.addEventListener('pointermove', draw);
canvas.addEventListener('pointerup', stopDrawing);
canvas.addEventListener('pointercancel', handlePointerCancel);
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse') {
    stopDrawing(e);
    sendEvent('cursor-move', { x: -9999, y: -9999 });
    hideEraserPreview();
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


// --- Peer Cursor Renderers (World 座標追従 & 自動クリーンアップ) ---

function handlePeerCursorMove(userId, worldX, worldY) {
  if (worldX < 0 || worldY < 0 || !userId) {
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
    peer = { el: cursorEl, wx: worldX, wy: worldY, timer: null };
    peerCursors[userId] = peer;
  }
  
  peer.wx = worldX;
  peer.wy = worldY;
  
  const screenPos = worldToScreen(worldX, worldY);
  peer.el.style.left = `${screenPos.x}px`;
  peer.el.style.top = `${screenPos.y}px`;

  if (peer.timer) {
    clearTimeout(peer.timer);
  }
  peer.timer = setTimeout(() => {
    removeCursor(userId);
  }, CURSOR_INACTIVE_TIMEOUT_MS);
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
    if (peerCursors[userId].timer) {
      clearTimeout(peerCursors[userId].timer);
    }
    if (peerCursors[userId].el) {
      peerCursors[userId].el.remove();
    }
    delete peerCursors[userId];
  }
}

window.addEventListener('beforeunload', () => {
  sendEvent('cursor-move', { x: -9999, y: -9999 });
  sendEvent('cursor-remove', { userId: clientId });
});
window.addEventListener('pagehide', () => {
  sendEvent('cursor-move', { x: -9999, y: -9999 });
  sendEvent('cursor-remove', { userId: clientId });
});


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

// 1. Color / Tool Selector (Pen, Eraser, Hand)
colorButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    colorButtons.forEach(b => b.classList.remove('active'));
    if (handToolBtn) handToolBtn.classList.remove('active');
    
    const isEraser = btn.getAttribute('data-eraser') === 'true';
    if (isEraser) {
      currentTool = 'eraser';
      isEraserMode = true;
      btn.classList.add('active');
    } else {
      currentTool = 'pen';
      isEraserMode = false;
      currentColor = btn.getAttribute('data-color');
      btn.classList.add('active');
    }
    updateCanvasCursor();
    vibrate(20);
  });
});

if (handToolBtn) {
  handToolBtn.addEventListener('click', () => {
    colorButtons.forEach(b => b.classList.remove('active'));
    handToolBtn.classList.add('active');
    currentTool = 'hand';
    updateCanvasCursor();
    vibrate(20);
  });
}

// 2. Brush Size Selector
sizeButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    sizeButtons.forEach(b => b.classList.remove('active'));
    currentSize = parseInt(btn.getAttribute('data-size'));
    btn.classList.add('active');
    updateEraserPreview();
    vibrate(20);
  });
});

// 3. Undo Stroke Action
undoBtn.addEventListener('click', () => {
  if (isDrawing) return;
  if (socket) {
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
  if (socket) {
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
